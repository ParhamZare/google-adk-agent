/**
 * postgres.test.ts — Phase 1 Tests for Postgres Connection
 *
 * Tests the Postgres pool connection and typed query helpers.
 *
 * NOTE: These are INTEGRATION tests. They require a running Postgres instance.
 * Run via: docker-compose up postgres -d && npx vitest run src/infrastructure/postgres.test.ts
 */

import { describe, it, expect, afterAll } from 'vitest';
import {
    pool,
    getBotBinding,
    getAgentConfig,
    disconnectPostgres,
} from './postgres.js';

describe('Postgres Infrastructure (Phase 1)', () => {
    afterAll(async () => {
        await disconnectPostgres();
    });

    it('Test 1.3a: should successfully connect to Postgres', async () => {
        const res = await pool.query('SELECT 1 AS healthy');
        expect(res.rows[0].healthy).toBe(1);
    });

    it('Test 1.3b: should confirm all required tables exist', async () => {
        const tables = ['bot_bindings', 'agent_configs', 'mcp_server_registry', 'token_budgets', 'conversation_history'];

        for (const table of tables) {
            const res = await pool.query(
                `SELECT to_regclass('public.${table}') AS exists`
            );
            expect(res.rows[0].exists, `Table ${table} should exist`).not.toBeNull();
        }
    });

    it('Test 1.3c: should return null for a non-existent bot_id', async () => {
        const binding = await getBotBinding('nonexistent_bot_xyz');
        expect(binding).toBeNull();
    });

    it('Test 1.3d: should return null for a non-existent agent_id', async () => {
        const config = await getAgentConfig('00000000-0000-0000-0000-000000000000');
        expect(config).toBeNull();
    });

    it('Test 1.3e: should find the seeded agent configs', async () => {
        const res = await pool.query('SELECT COUNT(*) FROM agent_configs WHERE is_active = TRUE');
        const count = parseInt(res.rows[0].count, 10);
        expect(count).toBeGreaterThan(0);
    });
});
