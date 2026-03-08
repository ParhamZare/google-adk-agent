/**
 * postgres.ts — Layer 01 + 04: Config Registry & Bot Binding Store
 *
 * Provides a typed connection pool to Postgres.
 * All agent configs and bot_bindings lookups go through here.
 */

import { Pool, PoolClient } from 'pg';

const DATABASE_URL = process.env.DATABASE_URL || 'postgres://adk_user:adk_pass@localhost:5432/adk_db';

export const pool = new Pool({
    connectionString: DATABASE_URL,
    max: 10,         // Max pool size
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 2_000,
});

pool.on('error', (err) => {
    console.error('[Postgres] Unexpected client error', err);
});

// -----------------------------------------------
// Types matching SQL schema
// -----------------------------------------------

export interface BotBinding {
    id: string;
    bot_id: string;
    source: string;
    bot_token: string;
    webhook_secret: string;
    agent_id: string | null;
}

export interface AgentConfig {
    id: string;
    agent_id: string;
    version: number;
    name: string;
    provider: 'google' | 'openai' | 'anthropic';
    model: string;
    temperature: number;
    system_prompt: string;
    tools: string[];
    is_active: boolean;
}

// -----------------------------------------------
// Query helpers
// -----------------------------------------------

/**
 * Looks up the bot binding for the given bot_id.
 * Returns null if the bot is not registered.
 */
export async function getBotBinding(botId: string): Promise<BotBinding | null> {
    const res = await pool.query<BotBinding>(
        'SELECT * FROM bot_bindings WHERE bot_id = $1 LIMIT 1',
        [botId],
    );
    return res.rows[0] ?? null;
}

/**
 * Fetches the latest active config for the given agent_id UUID.
 */
export async function getAgentConfig(agentId: string): Promise<AgentConfig | null> {
    const res = await pool.query<AgentConfig>(
        `SELECT * FROM agent_configs
     WHERE agent_id = $1 AND is_active = TRUE
     ORDER BY version DESC
     LIMIT 1`,
        [agentId],
    );
    return res.rows[0] ?? null;
}

/**
 * Logs token usage for observability.
 */
export async function logTokenUsage(
    agentId: string,
    taskId: string,
    model: string,
    inputTokens: number,
    outputTokens: number,
): Promise<void> {
    await pool.query(
        `INSERT INTO token_budgets (agent_id, task_id, model, input_tokens, output_tokens)
     VALUES ($1, $2, $3, $4, $5)`,
        [agentId, taskId, model, inputTokens, outputTokens],
    );
}

export async function disconnectPostgres(): Promise<void> {
    await pool.end();
}
