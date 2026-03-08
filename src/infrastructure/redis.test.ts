/**
 * redis.test.ts — Phase 1 Tests for Layer 02 (Message Bus)
 *
 * Tests the Redis Stream publisher and BullMQ queue configuration.
 *
 * NOTE: These are INTEGRATION tests. They require a running Redis instance.
 * Run via: docker-compose up redis -d && npx vitest run src/infrastructure/redis.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
    redisClient,
    taskRoutedQueue,
    publishToInbox,
    publishResult,
    disconnectRedis,
    INBOX_RAW_STREAM,
    TASK_RESULTS_STREAM,
    type MessageEvent,
    type TaskResult,
} from './redis.js';

describe('Redis Infrastructure (Phase 1)', () => {
    beforeAll(async () => {
        // Clean up test keys before running
        await redisClient.del(INBOX_RAW_STREAM);
        await redisClient.del(TASK_RESULTS_STREAM);
    });

    afterAll(async () => {
        await disconnectRedis();
    });

    it('Test 1.1a: should successfully connect to Redis', async () => {
        const ping = await redisClient.ping();
        expect(ping).toBe('PONG');
    });

    it('Test 1.1b: should publish a MessageEvent to inbox.raw Stream', async () => {
        const event: MessageEvent = {
            source: 'telegram',
            channel_id: 'sales_bot',
            user_id: 'tg_1234567',
            username: 'test_user',
            text: 'Check my sales data',
            timestamp: Date.now(),
            trace_id: 'test-trace-001',
        };

        const id = await publishToInbox(event);

        // Should return a valid Redis Stream ID (timestamp-sequence format)
        expect(id).toMatch(/^\d+-\d+$/);

        // Verify it landed in the stream
        const messages = await redisClient.xrange(INBOX_RAW_STREAM, '-', '+');
        expect(messages.length).toBeGreaterThan(0);

        const [, fields] = messages[0];
        const parsed = JSON.parse(fields[1]);
        expect(parsed.channel_id).toBe('sales_bot');
        expect(parsed.text).toBe('Check my sales data');
    });

    it('Test 1.1c: should publish a TaskResult to task.results Stream', async () => {
        const result: TaskResult = {
            task_id: 'task-abc-123',
            source: 'telegram',
            channel_id: 'sales_bot',
            user_id: 'tg_1234567',
            text: 'Revenue is up 12% this quarter.',
            trace_id: 'test-trace-001',
        };

        const id = await publishResult(result);
        expect(id).toMatch(/^\d+-\d+$/);
    });

    it('Test 1.2: should add a job to the task.routed BullMQ queue', async () => {
        const job = await taskRoutedQueue.add('test-task', {
            agent_id: 'test-agent-001',
            user_id: 'tg_1234567',
            text: 'Hello world',
            task_id: 'test-task-001',
            trace_id: 'test-trace-001',
        });

        expect(job.id).toBeDefined();
        expect(job.name).toBe('test-task');

        // Clean up
        await job.remove();
    });

    it('Test 1.1d: should handle 100 concurrent stream publishes without data loss', async () => {
        const promises = Array.from({ length: 100 }, (_, i) =>
            publishToInbox({
                source: 'telegram',
                channel_id: 'load_test_bot',
                user_id: `tg_user_${i}`,
                username: `user_${i}`,
                text: `Message number ${i}`,
                timestamp: Date.now(),
                trace_id: `trace-${i}`,
            }),
        );

        const ids = await Promise.all(promises);
        expect(ids).toHaveLength(100);
        expect(ids.every(id => id !== null)).toBe(true);
    });
});
