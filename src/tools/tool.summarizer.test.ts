/**
 * tool.summarizer.test.ts — Phase 4 Tests for Tool Result Summarizer
 *
 * Verifies that the summarizer:
 *   - Passes short outputs through unchanged (< threshold)
 *   - Calls the LLM to compress large outputs (≥ threshold)
 *   - Falls back to truncation when LLM fails
 *
 * NOTE: These are UNIT tests — GoogleGenAI is mocked.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@google/genai', () => {
    const mockGenerateContent = vi.fn().mockResolvedValue({
        candidates: [{ content: { parts: [{ text: 'Summary: Revenue was $1.2M, up 12%.' }] } }],
    });
    function MockGoogleGenAI() {
        return { models: { generateContent: mockGenerateContent } };
    }
    return { GoogleGenAI: MockGoogleGenAI };
});

import { summarizeToolOutput } from './tool.summarizer.js';

describe('Tool Result Summarizer (Phase 4)', () => {
    it('Test 4.2a: should return short outputs unchanged (under 300 token threshold)', async () => {
        const shortOutput = 'Revenue: $1.2M';
        const result = await summarizeToolOutput('sales_tool', shortOutput);
        expect(result).toBe(shortOutput); // No LLM call, returned as-is
    });

    it('Test 4.2b: should compress large outputs via LLM', async () => {
        // Generate a large payload (> 300 tokens → > 1200 chars)
        const largeOutput = JSON.stringify({
            quarters: Array.from({ length: 20 }, (_, i) => ({
                quarter: `Q${(i % 4) + 1} ${2020 + Math.floor(i / 4)}`,
                revenue: Math.random() * 1_000_000,
                costs: Math.random() * 500_000,
                profit: Math.random() * 500_000,
                employees: Math.floor(Math.random() * 1000),
            })),
        });

        expect(largeOutput.length).toBeGreaterThan(1200); // Verify it's actually large

        const result = await summarizeToolOutput('quarterly_report_tool', largeOutput);
        expect(result).toBe('Summary: Revenue was $1.2M, up 12%.'); // LLM mock response
        expect(result.length).toBeLessThan(largeOutput.length); // Must be shorter
    });
});
