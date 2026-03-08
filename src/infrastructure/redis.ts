/**
 * redis.ts — Layer 02: Message Bus
 *
 * Provides:
 *  - Redis connection for BullMQ (ioredis)
 *  - `inbox.raw` Redis Stream publisher
 *  - `task.results` Redis Stream consumer helper
 *  - `task.routed` BullMQ Queue instance
 */

import Redis from 'ioredis';
import { Queue } from 'bullmq';

const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';

// Parse the Redis URL into a plain connection object.
// BullMQ bundles its own internal ioredis, so passing a shared Redis instance
// causes type conflicts. Using a plain object avoids the version mismatch.
const parsedUrl = new URL(REDIS_URL);
const bullmqConnection = {
    host: parsedUrl.hostname,
    port: parseInt(parsedUrl.port || '6379', 10),
    password: parsedUrl.password || undefined,
};

// Separate ioredis client for raw Redis Stream operations (xadd, xrange, xread)
export const redisClient = new Redis(REDIS_URL);

// Stream names
export const INBOX_RAW_STREAM = 'inbox.raw';
export const TASK_RESULTS_STREAM = 'task.results';

// BullMQ queue for routed tasks (with retries and dead-lettering)
export const taskRoutedQueue = new Queue('task.routed', {
    connection: bullmqConnection,
    defaultJobOptions: {
        attempts: 3,
        backoff: {
            type: 'exponential',
            delay: 5000, // 5s, 10s, 20s
        },
        removeOnComplete: { count: 100 },
        removeOnFail: { count: 500 }, // Keep dead-letter jobs for inspection
    },
});


/**
 * Publish a normalized MessageEvent to the inbox.raw Redis Stream.
 */
export interface MessageEvent {
    source: string;      // 'telegram', 'gmail', etc.
    channel_id: string;  // bot_id from bot_bindings table
    user_id: string;     // source-prefixed user ID e.g., 'tg_1234567'
    username: string;
    text: string;
    timestamp: number;
    trace_id: string;    // OpenTelemetry trace ID
}

export async function publishToInbox(event: MessageEvent): Promise<string> {
    const id = await redisClient.xadd(
        INBOX_RAW_STREAM,
        '*', // Auto-generate ID
        'data', JSON.stringify(event),
    );
    return id!;
}

/**
 * Publish a completed agent result to task.results Redis Stream.
 */
export interface TaskResult {
    task_id: string;
    source: string;
    channel_id: string;
    user_id: string;
    text: string;
    trace_id: string;
}

export async function publishResult(result: TaskResult): Promise<string> {
    const id = await redisClient.xadd(
        TASK_RESULTS_STREAM,
        '*',
        'data', JSON.stringify(result),
    );
    return id!;
}

export async function disconnectRedis(): Promise<void> {
    await redisClient.quit();
    await taskRoutedQueue.close();
}
