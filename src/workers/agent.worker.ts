/**
 * agent.worker.ts — Layer 04: Agent Worker Pool
 *
 * Responsibilities:
 *  - Consume `task.routed` jobs from BullMQ
 *  - Fetch agent config from Postgres per-request (stateless)
 *  - Assemble conversation context within a 4,000 token budget
 *  - Instantiate and run the correct ADK LlmAgent (multi-provider)
 *  - Publish the result to `task.results` Redis Stream
 *  - Log token usage to Postgres for observability
 */

import { Worker, type Job } from 'bullmq';
import { LlmAgent, Runner, InMemorySessionService, isFinalResponse, createEvent } from '@google/adk';
import { getAgentConfig, logTokenUsage } from '../infrastructure/postgres.js';
import { publishResult } from '../infrastructure/redis.js';
import { assembleContext, saveConversationTurn, estimateTokens } from '../agents/context.assembler.js';
import type { RoutedTask } from '../workers/router.worker.js';

const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
const parsedUrl = new URL(REDIS_URL);
const bullmqConnection = {
    host: parsedUrl.hostname,
    port: parseInt(parsedUrl.port || '6379', 10),
};

// -----------------------------------------------
// Provider → Model name resolver
// -----------------------------------------------

function resolveModelString(provider: string, model: string): string {
    switch (provider) {
        case 'openai':
            // ADK uses 'openai/' prefix for LiteLLM-based providers
            return model.startsWith('openai/') ? model : `openai/${model}`;
        case 'anthropic':
            return model.startsWith('anthropic/') ? model : `anthropic/${model}`;
        case 'google':
        default:
            return model; // ADK uses Gemini model names directly
    }
}

// -----------------------------------------------
// Core Job Processor
// -----------------------------------------------

async function processAgentTask(job: Job<RoutedTask>): Promise<void> {
    const { task_id, agent_id, user_id, channel_id, source, text, trace_id, username } = job.data;
    console.log(`[Agent Worker] Processing task ${task_id} for agent ${agent_id}`);

    // 1. Fetch agent config from Postgres (stateless — per request)
    const config = await getAgentConfig(agent_id);
    if (!config) {
        throw new Error(`[Agent Worker] No active config found for agent_id: ${agent_id}`);
    }

    // 2. Assemble context history within the 4,000 token budget
    //    Reserve tokens for the system prompt so it doesn't get eaten
    const systemPromptTokens = estimateTokens(config.system_prompt);
    const history = await assembleContext(user_id, config.agent_id, systemPromptTokens);

    // 3. Build the ADK LlmAgent dynamically from database config
    const modelString = resolveModelString(config.provider, config.model);
    const agent = new LlmAgent({
        name: config.name.replace(/\s+/g, '_'), // Fix: Identifier must not have spaces
        model: modelString,
        instruction: config.system_prompt,
    });

    // 4. Run ADK with the session
    const sessionService = new InMemorySessionService();
    const session = await sessionService.createSession({
        appName: 'adk-v3',
        userId: user_id,
    });

    const runner = new Runner({
        agent,
        appName: 'adk-v3',
        sessionService,
    });

    // Inject prior context turns into the session
    if (history.length > 0) {
        for (const turn of history) {
            await sessionService.appendEvent({
                session,
                event: createEvent({
                    author: turn.role === 'user' ? 'user' : agent.name,
                    content: { role: turn.role, parts: turn.parts },
                    invocationId: 'history-bootstrap',
                }),
            });
        }
    }

    // Run the agent on the current user message
    let responseText = '';
    let inputTokens = 0;
    let outputTokens = 0;

    try {
        for await (const event of runner.runAsync({
            userId: user_id,
            sessionId: session.id,
            newMessage: { role: 'user', parts: [{ text }] },
        })) {
            // Capture final text response
            if (isFinalResponse(event) && event.content?.parts?.[0]?.text) {
                responseText = event.content.parts[0].text;
            }
            // Capture token usage if available in the event
            if (event.usageMetadata) {
                inputTokens += event.usageMetadata.promptTokenCount || 0;
                outputTokens += event.usageMetadata.candidatesTokenCount || 0;
            }
        }
    } catch (err: any) {
        console.error(`[Agent Worker] Error running agent ${agent_id}:`, err);
        // Fallback message so the user isn't ghosted
        responseText = `⚠️ I encountered an internal error while processing your request: ${err.message || 'Unknown error'}. Please try again later or contact support.`;
    }

    if (!responseText) {
        throw new Error(`[Agent Worker] Empty response from agent ${agent_id}`);
    }

    // 5. Save both turns to conversation history
    await saveConversationTurn(user_id, config.agent_id, 'user', text);
    await saveConversationTurn(user_id, config.agent_id, 'assistant', responseText);

    // 6. Publish result to task.results for the Dispatcher to pick up
    await publishResult({
        task_id,
        source,
        channel_id,
        user_id,
        text: responseText,
        trace_id,
    });

    // 7. Log token usage for observability/billing
    if (inputTokens > 0 || outputTokens > 0) {
        await logTokenUsage(config.agent_id, task_id, config.model, inputTokens, outputTokens);
    }

    console.log(`[Agent Worker] Completed task ${task_id} | in:${inputTokens} out:${outputTokens} tokens`);
}

// -----------------------------------------------
// Worker Lifecycle
// -----------------------------------------------

export function startAgentWorker(concurrency = 5): Worker<RoutedTask> {
    const worker = new Worker<RoutedTask>(
        'task.routed',
        processAgentTask,
        {
            connection: bullmqConnection,
            concurrency, // Run up to 5 tasks simultaneously
        },
    );

    worker.on('completed', (job) => {
        console.log(`[Agent Worker] Job ${job.id} completed`);
    });

    worker.on('failed', (job, err) => {
        console.error(`[Agent Worker] Job ${job?.id} failed:`, err.message);
    });

    console.log(`[Agent Worker] Started with concurrency=${concurrency}`);
    return worker;
}
