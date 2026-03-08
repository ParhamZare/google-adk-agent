/**
 * context.assembler.test.ts — Phase 3 Tests for Token Cap Enforcement
 *
 * Validates that the Context Assembler correctly truncates conversation history
 * to stay within the strict 4,000 token (16,000 char) budget.
 *
 * NOTE: These are UNIT tests — Postgres is mocked.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../infrastructure/postgres.js', () => ({
    pool: {
        query: vi.fn(),
    },
}));

import { assembleContext, estimateTokens, saveConversationTurn } from './context.assembler.js';
import { pool } from '../infrastructure/postgres.js';

const mockPool = vi.mocked(pool);

describe('Context Assembler (Phase 3)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('Test 3.1a: estimateTokens should correctly estimate token count', () => {
        // 4 chars/token heuristic
        expect(estimateTokens('hello')).toBe(2); // ceil(5/4) = 2
        expect(estimateTokens('a'.repeat(400))).toBe(100); // 400/4 = 100
        expect(estimateTokens('a'.repeat(16000))).toBe(4000); // 16000/4 = 4000
    });

    it('Test 3.1b: should return empty array when there is no history', async () => {
        mockPool.query.mockResolvedValueOnce({ rows: [] } as any);

        const context = await assembleContext('user_1', 'agent_1');
        expect(context).toHaveLength(0);
    });

    it('Test 3.1c: should return full history when it fits within 4,000 tokens', async () => {
        // 5 short turns, each ~100 chars = ~25 tokens each = ~125 total
        const shortTurns = Array.from({ length: 5 }, (_, i) => ({
            role: i % 2 === 0 ? 'user' : 'assistant',
            content: 'Hello, this is a short test message.',
        }));
        mockPool.query.mockResolvedValueOnce({ rows: shortTurns } as any);

        const context = await assembleContext('user_1', 'agent_1');
        expect(context).toHaveLength(5);
    });

    it('Test 3.1d: should TRUNCATE history to fit within 4,000 token budget', async () => {
        // 10 turns each with 2000 chars (~500 tokens each) = 5000 tokens total > 4000 cap
        const longTurns = Array.from({ length: 10 }, (_, i) => ({
            role: i % 2 === 0 ? 'user' : 'assistant',
            content: 'x'.repeat(2000), // 2000 chars = ~500 tokens per turn
        }));
        mockPool.query.mockResolvedValueOnce({ rows: longTurns } as any);

        const context = await assembleContext('user_1', 'agent_1');

        // 10 turns * 500 tokens = 5000 tokens; should be truncated to fit within 4000
        // Each turn is 500 tokens, so max 8 turns (8 * 500 = 4000)
        expect(context.length).toBeLessThan(10);

        // Total chars should not exceed budget
        const totalChars = context.reduce((sum, turn) => sum + turn.parts[0].text.length, 0);
        expect(totalChars).toBeLessThanOrEqual(16000); // 4000 tokens * 4 chars
    });

    it('Test 3.1e: should account for system prompt tokens in the budget', async () => {
        // System prompt uses 2000 tokens, leaving only 2000 for history
        const systemPromptTokens = 2000;

        // 10 turns each with 2000 chars (~500 tokens each)
        const longTurns = Array.from({ length: 10 }, (_, i) => ({
            role: i % 2 === 0 ? 'user' : 'assistant',
            content: 'x'.repeat(2000),
        }));
        mockPool.query.mockResolvedValueOnce({ rows: longTurns } as any);

        const context = await assembleContext('user_1', 'agent_1', systemPromptTokens);

        // With system prompt taking 2000 tokens, only 2000 left:
        // 2000 tokens = 8000 chars → max 4 turns of 2000 chars each
        expect(context.length).toBeLessThanOrEqual(4);
    });

    it('Test 3.1f: should correctly map assistant role to model role', async () => {
        // DB returns DESC order: newest (assistant reply) is index 0, oldest (user msg) is index 1
        mockPool.query.mockResolvedValueOnce({
            rows: [
                { role: 'assistant', content: 'Hi there!' }, // newest from DB
                { role: 'user', content: 'Hello' },           // oldest from DB
            ],
        } as any);

        // assembleContext reverses to chronological: user first, assistant second
        const context = await assembleContext('user_1', 'agent_1');
        expect(context[0].role).toBe('user');
        expect(context[1].role).toBe('model'); // ADK uses 'model', not 'assistant'
    });
});
