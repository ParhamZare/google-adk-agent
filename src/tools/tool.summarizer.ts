/**
 * tool.summarizer.ts — Layer 06: MCP Tool Result Summarizer
 *
 * Problem: MCP tools often return large raw JSON payloads (e.g., stock history,
 * search results, database dumps) that would consume thousands of tokens
 * if inserted directly into the agent's context.
 *
 * Solution: After every MCP tool call, pass the raw output through a cheap,
 * small LLM that compresses it into a concise natural-language summary.
 * The agent receives the summary (150-200 tokens) instead of the raw data.
 *
 * This reduces token usage by up to 95% for data-heavy tools.
 */

import { GoogleGenAI } from '@google/genai';
import { estimateTokens } from '../agents/context.assembler.js';

const genai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });

// Threshold: only summarize if output exceeds this token count
const SUMMARIZE_THRESHOLD_TOKENS = 300;
const SUMMARIZER_MODEL = 'gemini-2.0-flash-lite'; // Cheapest model for compression

/**
 * Summarize a raw MCP tool result into a compact natural-language description.
 * If the output is already short enough, it is returned as-is.
 *
 * @param toolId    The name of the tool (used for context in the prompt)
 * @param rawOutput The raw string/JSON output from the MCP tool
 * @returns         A concise summary or the original text if short
 */
export async function summarizeToolOutput(toolId: string, rawOutput: string): Promise<string> {
    const tokenCount = estimateTokens(rawOutput);

    // Skip summarization if already within budget
    if (tokenCount <= SUMMARIZE_THRESHOLD_TOKENS) {
        return rawOutput;
    }

    console.log(`[Summarizer] Compressing ${tokenCount} token output from ${toolId}...`);

    const prompt = `You are a data summarizer. The following is raw output from a tool called "${toolId}".
Summarize the most important information in 2-4 concise sentences or a short bullet list.
Preserve all key numbers, names, dates, and conclusions. Discard boilerplate and redundant data.

Raw Output:
${rawOutput.slice(0, 12000)}`; // Cap input to ~3000 tokens to protect this call too

    const response = await genai.models.generateContent({
        model: SUMMARIZER_MODEL,
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
    });

    const summary = response.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    if (!summary) {
        console.warn(`[Summarizer] Failed to summarize output from ${toolId}, using raw (truncated)`);
        return rawOutput.slice(0, 1200); // Emergency truncation fallback
    }

    const savedTokens = tokenCount - estimateTokens(summary);
    console.log(`[Summarizer] Compressed ${toolId}: ${tokenCount} → ${estimateTokens(summary)} tokens (saved ${savedTokens})`);
    return summary;
}
