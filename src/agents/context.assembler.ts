/**
 * context.assembler.ts — Layer 04: Context Assembler
 *
 * Responsibilities:
 *  - Fetch the last N conversation turns from Postgres
 *  - Enforce a strict 4,000 token context window by truncating history
 *  - Return a clean array of ADK-compatible Content objects
 *
 * Token estimation uses a simple character-based heuristic of ~4 chars/token,
 * which is accurate enough for budget enforcement without a full tokenizer.
 */

import { pool } from '../infrastructure/postgres.js';

export interface ContentPart {
    role: 'user' | 'model';
    parts: [{ text: string }];
}

// Budget constants
const MAX_CONTEXT_TOKENS = 4000;
const CHARS_PER_TOKEN = 4;          // Conservative estimate
const MAX_CONTEXT_CHARS = MAX_CONTEXT_TOKENS * CHARS_PER_TOKEN;
const MAX_TURNS_TO_FETCH = 20;       // Start with up to 20 turns, then truncate

/**
 * Estimate token count from a string using a character ratio heuristic.
 * No dependency on a specific tokenizer, safe for all models.
 */
export function estimateTokens(text: string): number {
    return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/**
 * Fetch and assemble a context window from conversation history.
 * Enforces the 4,000 token cap — older turns are dropped if over budget.
 *
 * @returns An array of Content turns ordered oldest → newest
 */
export async function assembleContext(
    userId: string,
    agentId: string,
    systemPromptTokens: number = 0,
): Promise<ContentPart[]> {
    // Fetch recent history from Postgres (newest first, then reverse)
    const res = await pool.query<{ role: string; content: string }>(
        `SELECT role, content FROM conversation_history
     WHERE user_id = $1 AND agent_id = $2
     ORDER BY created_at DESC
     LIMIT $3`,
        [userId, agentId, MAX_TURNS_TO_FETCH],
    );

    // Reverse to get chronological order (oldest first)
    const turns = res.rows.reverse();

    // Enforce token budget — trim oldest turns until we fit
    let totalChars = systemPromptTokens * CHARS_PER_TOKEN;
    const fittingTurns: ContentPart[] = [];

    // Walk from newest to oldest, collecting turns that fit
    for (let i = turns.length - 1; i >= 0; i--) {
        const turn = turns[i];
        const turnChars = turn.content.length;

        if (totalChars + turnChars > MAX_CONTEXT_CHARS) {
            break; // Oldest remaining turns won't fit — stop here
        }

        totalChars += turnChars;
        fittingTurns.unshift({
            role: turn.role === 'user' ? 'user' : 'model',
            parts: [{ text: turn.content }],
        });
    }

    return fittingTurns;
}

/**
 * Save a completed conversation turn to history.
 */
export async function saveConversationTurn(
    userId: string,
    agentId: string,
    role: 'user' | 'assistant',
    content: string,
): Promise<void> {
    await pool.query(
        `INSERT INTO conversation_history (user_id, agent_id, role, content)
     VALUES ($1, $2, $3, $4)`,
        [userId, agentId, role, content],
    );
}
