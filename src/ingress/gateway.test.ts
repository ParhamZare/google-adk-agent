/**
 * gateway.test.ts — Phase 2 Tests for Layer 01 (Webhook Gateway)
 *
 * Tests HMAC validation and message normalization WITHOUT making real DB calls.
 * Uses vi.mock to isolate the gateway from external dependencies.
 *
 * NOTE: These are UNIT tests - no containers required.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

// --- Mock dependencies before importing the module ---
vi.mock('../infrastructure/postgres.js', () => ({
    getBotBinding: vi.fn(),
}));

vi.mock('../infrastructure/redis.js', () => ({
    publishToInbox: vi.fn().mockResolvedValue('stream-id-123'),
    redisClient: { xread: vi.fn() },
    TASK_RESULTS_STREAM: 'task.results',
}));

import { app } from './gateway.js';
import { getBotBinding } from '../infrastructure/postgres.js';
import { publishToInbox } from '../infrastructure/redis.js';

const mockGetBotBinding = vi.mocked(getBotBinding);
const mockPublishToInbox = vi.mocked(publishToInbox);

// A mock binding with a known webhook secret
const MOCK_SECRET = 'my_test_secret';
const MOCK_BINDING = {
    id: 'uuid-1',
    bot_id: 'sales_bot',
    source: 'telegram',
    bot_token: 'tg_token_123',
    webhook_secret: MOCK_SECRET,
    agent_id: 'agent-uuid-456',
};

const TELEGRAM_PAYLOAD = {
    update_id: 10000,
    message: {
        message_id: 1,
        from: { id: 123456, username: 'test_user', first_name: 'Test' },
        date: 1709923849,
        text: 'Check my sales data',
    },
};

describe('Webhook Gateway (Phase 2)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('Test 2.1a: should return 404 when bot_id is not registered', async () => {
        mockGetBotBinding.mockResolvedValue(null);

        const res = await request(app)
            .post('/webhook/telegram/unknown_bot')
            .set('x-telegram-bot-api-secret-token', 'any_secret')
            .send(TELEGRAM_PAYLOAD);

        expect(res.status).toBe(404);
        expect(res.body.error).toBe('Bot not registered');
        expect(mockPublishToInbox).not.toHaveBeenCalled();
    });

    it('Test 2.1b: should return 403 when HMAC secret does not match', async () => {
        mockGetBotBinding.mockResolvedValue(MOCK_BINDING);

        const res = await request(app)
            .post('/webhook/telegram/sales_bot')
            .set('x-telegram-bot-api-secret-token', 'WRONG_SECRET')
            .send(TELEGRAM_PAYLOAD);

        expect(res.status).toBe(403);
        expect(res.body.error).toBe('Invalid webhook secret');
        expect(mockPublishToInbox).not.toHaveBeenCalled();
    });

    it('Test 2.1c: should accept and publish a valid request', async () => {
        mockGetBotBinding.mockResolvedValue(MOCK_BINDING);

        const res = await request(app)
            .post('/webhook/telegram/sales_bot')
            .set('x-telegram-bot-api-secret-token', MOCK_SECRET)
            .send(TELEGRAM_PAYLOAD);

        expect(res.status).toBe(200);
        expect(res.body.ok).toBe(true);
        expect(mockPublishToInbox).toHaveBeenCalledOnce();

        const published = mockPublishToInbox.mock.calls[0][0];
        expect(published.source).toBe('telegram');
        expect(published.channel_id).toBe('sales_bot');
        expect(published.user_id).toBe('tg_123456');
        expect(published.text).toBe('Check my sales data');
        expect(published.trace_id).toBeDefined();
    });

    it('Test 2.1d: should return 200 and ignore non-text messages', async () => {
        mockGetBotBinding.mockResolvedValue(MOCK_BINDING);

        const res = await request(app)
            .post('/webhook/telegram/sales_bot')
            .set('x-telegram-bot-api-secret-token', MOCK_SECRET)
            .send({ update_id: 10001, message: { from: { id: 1 }, date: 1, photo: [] } });

        expect(res.status).toBe(200);
        expect(res.body.note).toContain('ignored');
        expect(mockPublishToInbox).not.toHaveBeenCalled();
    });
});
