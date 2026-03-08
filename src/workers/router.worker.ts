/**
 * router.worker.ts — Layer 03: Router Worker
 *
 * Responsibilities:
 *  - Consume MessageEvents from `inbox.raw` Redis Stream
 *  - Check Postgres bot_bindings for direct agent assignment (bypass LLM)
 *  - If no direct assignment, use a cheap LLM to classify intent
 *  - Push classified task to `task.routed` BullMQ queue
 */

import { Worker, type Job } from 'bullmq';
import { GoogleGenAI } from '@google/genai';
import { getBotBinding, getAgentConfig, pool } from '../infrastructure/postgres.js';
import { redisClient, taskRoutedQueue, INBOX_RAW_STREAM, type MessageEvent } from '../infrastructure/redis.js';

const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
const parsedUrl = new URL(REDIS_URL);
const bullmqConnection = {
    host: parsedUrl.hostname,
    port: parseInt(parsedUrl.port || '6379', 10),
};

// Small cheap model for intent classification only
const genai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });
const CLASSIFIER_MODEL = 'gemini-2.5-flash'; // Updated from lite to fix 404

// Known intent categories → agent name mappings
// These map from classified intent to the `name` field in agent_configs table
const INTENT_TO_AGENT: Record<string, string> = {
    'weather': 'General Assistant',
    'web_search': 'Research Agent',
    'writing': 'Creative Writer',
    'data_analysis': 'General Assistant',
    'general': 'General Assistant',
};

// -----------------------------------------------
// Intent Classifier (Cheap LLM call)
// -----------------------------------------------

async function classifyIntent(text: string): Promise<string> {
    const prompt = `Classify the following user message into exactly ONE of these categories:
weather, web_search, writing, data_analysis, general.

Respond with ONLY the category word, nothing else.

Message: "${text}"`;

    const response = await genai.models.generateContent({
        model: CLASSIFIER_MODEL,
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
    });

    const raw = response.candidates?.[0]?.content?.parts?.[0]?.text?.trim().toLowerCase() || 'general';
    // Validate we got a known intent
    return INTENT_TO_AGENT[raw] ? raw : 'general';
}

// -----------------------------------------------
// Core Routing Logic
// -----------------------------------------------

export interface RoutedTask {
    task_id: string;
    agent_id: string;
    source: string;
    channel_id: string;
    user_id: string;
    username: string;
    text: string;
    trace_id: string;
}

export async function routeMessage(event: MessageEvent): Promise<void> {
    const task_id = `task_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    // STRATEGY 1: Direct bot binding → bypass LLM entirely
    const binding = await getBotBinding(event.channel_id);
    if (binding?.agent_id) {
        console.log(`[Router] Direct bypass: channel=${event.channel_id} → agent=${binding.agent_id}`);
        await enqueueTask({ task_id, agent_id: binding.agent_id, ...event });
        return;
    }

    // STRATEGY 2: Generic bot → classify intent with cheap LLM
    console.log(`[Router] Intent classification for: "${event.text.slice(0, 50)}"`);
    const intent = await classifyIntent(event.text);
    const agentName = INTENT_TO_AGENT[intent] || 'General Assistant';

    // Look up the agent_id by name from DB
    const res = await pool.query<{ agent_id: string }>(
        `SELECT agent_id FROM agent_configs WHERE name = $1 AND is_active = TRUE ORDER BY version DESC LIMIT 1`,
        [agentName],
    );

    const agent_id = res.rows[0]?.agent_id;
    if (!agent_id) {
        console.error(`[Router] No agent found for intent "${intent}" (name: "${agentName}")`);
        return;
    }

    console.log(`[Router] Intent "${intent}" → agent "${agentName}" (${agent_id})`);
    await enqueueTask({ task_id, agent_id, ...event });
}

async function enqueueTask(task: RoutedTask): Promise<void> {
    await taskRoutedQueue.add('agent-task', task, {
        jobId: task.task_id, // Idempotent: prevents duplicate processing
    });
    console.log(`[Router] Queued task ${task.task_id} for agent ${task.agent_id}`);
}

// -----------------------------------------------
// Redis Stream Consumer Loop
// -----------------------------------------------

export async function startRouterWorker(): Promise<void> {
    // Create the consumer group if it doesn't exist
    try {
        await redisClient.xgroup('CREATE', INBOX_RAW_STREAM, 'router-group', '$', 'MKSTREAM');
    } catch (err: any) {
        if (!err.message.includes('BUSYGROUP')) throw err; // Already exists, that's fine
    }

    console.log('[Router Worker] Starting. Consuming from inbox.raw...');

    while (true) {
        try {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const results = await (redisClient as any).xreadgroup(
                'GROUP', 'router-group', 'router-consumer-1',
                'BLOCK', 5000,
                'COUNT', 10,
                'STREAMS', INBOX_RAW_STREAM, '>',
            ) as [string, [string, string[]][]][] | null;

            if (!results) continue;

            for (const [, messages] of results) {
                for (const [msgId, fields] of messages) {
                    try {
                        const event: MessageEvent = JSON.parse(fields[1]);
                        await routeMessage(event);
                        // ACK the message so it's not re-delivered
                        await redisClient.xack(INBOX_RAW_STREAM, 'router-group', msgId);
                    } catch (err) {
                        console.error(`[Router Worker] Failed to process message ${msgId}:`, err);
                        // Message remains pending — will be reclaimed after timeout
                    }
                }
            }
        } catch (err) {
            console.error('[Router Worker] Stream error:', err);
            await new Promise(r => setTimeout(r, 1000));
        }
    }
}
