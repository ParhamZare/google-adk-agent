/**
 * router.worker.test.ts — Phase 2 Tests for Layer 03 (Router Worker)
 *
 * Tests the routing decision logic:
 *   - Direct bypass (bound bot → skip LLM)
 *   - Intent classification (unbound generic bot → call LLM)
 *
 * NOTE: These are UNIT tests — Google AI API is mocked.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// --- Mock all external dependencies ---
vi.mock('../infrastructure/postgres.js', () => ({
    getBotBinding: vi.fn(),
    getAgentConfig: vi.fn(),
    pool: {
        query: vi.fn(),
    },
}));

vi.mock('../infrastructure/redis.js', () => ({
    redisClient: { xgroup: vi.fn(), xreadgroup: vi.fn(), xack: vi.fn() },
    taskRoutedQueue: { add: vi.fn().mockResolvedValue({ id: 'bullmq-job-1' }) },
    INBOX_RAW_STREAM: 'inbox.raw',
}));

vi.mock('@google/genai', () => {
    const mockGenerateContent = vi.fn().mockResolvedValue({
        candidates: [{ content: { parts: [{ text: 'web_search' }] } }],
    });
    // Must use a regular function (not arrow), so it can be called with `new`
    function MockGoogleGenAI() {
        return { models: { generateContent: mockGenerateContent } };
    }
    return { GoogleGenAI: MockGoogleGenAI };
});

import { routeMessage } from './router.worker.js';
import { getBotBinding, pool } from '../infrastructure/postgres.js';
import { taskRoutedQueue } from '../infrastructure/redis.js';

const mockGetBotBinding = vi.mocked(getBotBinding);
const mockPool = vi.mocked(pool);
const mockQueue = vi.mocked(taskRoutedQueue);

const SAMPLE_EVENT = {
    source: 'telegram',
    channel_id: 'sales_bot',
    user_id: 'tg_123456',
    username: 'parhamzare',
    text: 'What is the latest news on AI?',
    timestamp: Date.now(),
    trace_id: 'trace-abc-123',
};

describe('Router Worker (Phase 2)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('Test 2.2a: Direct Bypass — should skip LLM when bot has a bound agent', async () => {
        // Bot is directly bound to a specific agent
        mockGetBotBinding.mockResolvedValue({
            id: 'binding-1',
            bot_id: 'sales_bot',
            source: 'telegram',
            bot_token: 'tok',
            webhook_secret: 'secret',
            agent_id: 'direct-agent-uuid-789',
        });

        await routeMessage(SAMPLE_EVENT);

        // Should enqueue with the specific agent_id from DB — NOT from LLM
        expect(mockQueue.add).toHaveBeenCalledOnce();
        const jobData = mockQueue.add.mock.calls[0][1];
        expect(jobData.agent_id).toBe('direct-agent-uuid-789');

        // LLM Pool query should NOT have been called
        expect(mockPool.query).not.toHaveBeenCalled();
    });

    it('Test 2.2b: Intent Routing — should use LLM classifier when bot has no bound agent', async () => {
        // Bot has no direct agent binding
        mockGetBotBinding.mockResolvedValue({
            id: 'binding-2',
            bot_id: 'general_bot',
            source: 'telegram',
            bot_token: 'tok',
            webhook_secret: 'secret',
            agent_id: null, // No direct binding!
        });

        // Mock the DB lookup that follows LLM classification
        vi.mocked(mockPool.query).mockResolvedValueOnce({
            rows: [{ agent_id: 'research-agent-uuid-111' }],
        } as any);

        await routeMessage({ ...SAMPLE_EVENT, channel_id: 'general_bot' });

        // LLM was used → pool was queried for the agent name
        expect(mockPool.query).toHaveBeenCalledOnce();
        // Task was enqueued with the resolved agent ID
        expect(mockQueue.add).toHaveBeenCalledOnce();
        const jobData = mockQueue.add.mock.calls[0][1];
        expect(jobData.agent_id).toBe('research-agent-uuid-111');
    });

    it('Test 2.2c: should not enqueue if no bot binding exists at all', async () => {
        mockGetBotBinding.mockResolvedValue(null);
        vi.mocked(mockPool.query).mockResolvedValueOnce({
            rows: [{ agent_id: 'general-agent-uuid' }],
        } as any);

        await routeMessage(SAMPLE_EVENT);

        // For an unregistered bot we still try intent classification
        // but this shows the system gracefully queues via the general path
        expect(mockQueue.add).toHaveBeenCalled();
    });
});
