/**
 * index.ts — V3 System Entrypoint
 *
 * Starts all three workers together in a single Node.js process:
 *   1. Webhook Gateway (Express on port 8000)
 *   2. Router Worker (consumes inbox.raw → task.routed)
 *   3. Agent Worker (consumes task.routed → publishes task.results)
 *   4. Result Dispatcher (reads task.results → sends Telegram reply)
 */

import 'dotenv/config';
import { startGateway, startResultDispatcher } from './ingress/gateway.js';
import { startRouterWorker } from './workers/router.worker.js';
import { startAgentWorker } from './workers/agent.worker.js';
import { pool, disconnectPostgres } from './infrastructure/postgres.js';
import { disconnectRedis } from './infrastructure/redis.js';

async function main() {
    console.log('🚀 ADK V3 — Starting all workers...\n');

    // Verify DB connection is live before starting
    await pool.query('SELECT 1');
    console.log('✅ Postgres connected');

    // 1. Start the Express webhook gateway (port 8000)
    startGateway();

    // 2. Start the Router Worker (reads inbox.raw stream)
    startRouterWorker().catch(err => {
        console.error('[Router Worker] Fatal error:', err);
        process.exit(1);
    });

    // 3. Start the Agent Worker Pool (processes task.routed BullMQ jobs)
    startAgentWorker(5); // concurrency = 5

    // 4. Start the Result Dispatcher (reads task.results → sends Telegram replies)
    startResultDispatcher().catch(err => {
        console.error('[Dispatcher] Fatal error:', err);
        process.exit(1);
    });

    console.log('\n✅ All workers started. Waiting for messages...\n');
}

// Graceful shutdown
async function shutdown() {
    console.log('\n🛑 Shutting down gracefully...');
    await Promise.allSettled([
        disconnectPostgres(),
        disconnectRedis(),
    ]);
    process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

main().catch(err => {
    console.error('❌ Startup failed:', err);
    process.exit(1);
});
