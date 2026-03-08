/**
 * memory.service.ts — Layer 05: 3-Tier Qdrant Memory
 *
 * Three namespaced collections for knowledge isolation:
 *
 *  - global:  Shared knowledge accessible to ALL agents (confidence > 0.75 to write)
 *  - task:    Scoped to a single task_id — enables agent-to-agent collaboration
 *  - private: Scoped to a specific agent_id — never shared
 *
 * Queries are run in parallel across all three tiers and results are merged.
 */

import { QdrantClient } from '@qdrant/js-client-rest';
import { GoogleGenAI } from '@google/genai';

const QDRANT_URL = process.env.QDRANT_URL || 'http://localhost:6333';
const EMBEDDING_MODEL = 'text-embedding-004'; // Google's embedding model
const EMBEDDING_DIMENSION = 768;
const GLOBAL_MIN_CONFIDENCE = 0.75; // Minimum score to write to global namespace

const qdrant = new QdrantClient({ url: QDRANT_URL });
const genai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });

// -----------------------------------------------
// Collection Names (Namespaces)
// -----------------------------------------------

export const COLLECTIONS = {
    global: 'memory_global',
    task: 'memory_task',
    private: 'memory_private',
} as const;

// -----------------------------------------------
// Bootstrap: ensure collections exist
// -----------------------------------------------

export async function ensureCollections(): Promise<void> {
    const existing = await qdrant.getCollections();
    const existingNames = existing.collections.map(c => c.name);

    for (const name of Object.values(COLLECTIONS)) {
        if (!existingNames.includes(name)) {
            await qdrant.createCollection(name, {
                vectors: { size: EMBEDDING_DIMENSION, distance: 'Cosine' },
            });
            console.log(`[Memory] Created collection: ${name}`);
        }
    }
}

// -----------------------------------------------
// Embed text using Google's embedding model
// -----------------------------------------------

async function embed(text: string): Promise<number[]> {
    const result = await genai.models.embedContent({
        model: EMBEDDING_MODEL,
        content: text,
    });
    return result.embedding?.values || [];
}

// -----------------------------------------------
// Memory Read: Parallel query across all 3 tiers
// -----------------------------------------------

export interface MemoryResult {
    id: string;
    score: number;
    text: string;
    tier: 'global' | 'task' | 'private';
    metadata: Record<string, unknown>;
}

export async function queryMemory(
    queryText: string,
    taskId: string,
    agentId: string,
    topK = 5,
): Promise<MemoryResult[]> {
    const vector = await embed(queryText);

    // Run all 3 tier queries in parallel
    const [globalResults, taskResults, privateResults] = await Promise.all([
        qdrant.search(COLLECTIONS.global, {
            vector,
            limit: topK,
            score_threshold: 0.6,
            with_payload: true,
        }),
        qdrant.search(COLLECTIONS.task, {
            vector,
            limit: topK,
            score_threshold: 0.5,
            with_payload: true,
            filter: { must: [{ key: 'task_id', match: { value: taskId } }] },
        }),
        qdrant.search(COLLECTIONS.private, {
            vector,
            limit: topK,
            score_threshold: 0.5,
            with_payload: true,
            filter: { must: [{ key: 'agent_id', match: { value: agentId } }] },
        }),
    ]);

    // Merge and label by tier
    const merged: MemoryResult[] = [
        ...globalResults.map(r => ({ id: String(r.id), score: r.score, text: (r.payload?.text as string) || '', tier: 'global' as const, metadata: r.payload || {} })),
        ...taskResults.map(r => ({ id: String(r.id), score: r.score, text: (r.payload?.text as string) || '', tier: 'task' as const, metadata: r.payload || {} })),
        ...privateResults.map(r => ({ id: String(r.id), score: r.score, text: (r.payload?.text as string) || '', tier: 'private' as const, metadata: r.payload || {} })),
    ];

    // Sort by relevance score descending
    return merged.sort((a, b) => b.score - a.score).slice(0, topK * 2);
}

// -----------------------------------------------
// Memory Write: Tier-specific write logic
// -----------------------------------------------

export async function writeToTask(taskId: string, agentId: string, text: string): Promise<void> {
    const vector = await embed(text);
    await qdrant.upsert(COLLECTIONS.task, {
        points: [{
            id: `${taskId}_${Date.now()}`,
            vector,
            payload: { task_id: taskId, agent_id: agentId, text, timestamp: Date.now() },
        }],
    });
}

export async function writeToPrivate(agentId: string, text: string): Promise<void> {
    const vector = await embed(text);
    await qdrant.upsert(COLLECTIONS.private, {
        points: [{
            id: `${agentId}_${Date.now()}`,
            vector,
            payload: { agent_id: agentId, text, timestamp: Date.now() },
        }],
    });
}

/**
 * Write to global memory only if the agent is highly confident (score >= 0.75).
 * This prevents polluting shared knowledge with uncertain observations.
 */
export async function writeToGlobal(text: string, confidence: number): Promise<boolean> {
    if (confidence < GLOBAL_MIN_CONFIDENCE) {
        console.log(`[Memory] Skipping global write — confidence ${confidence} < ${GLOBAL_MIN_CONFIDENCE}`);
        return false;
    }

    const vector = await embed(text);
    await qdrant.upsert(COLLECTIONS.global, {
        points: [{
            id: `global_${Date.now()}`,
            vector,
            payload: { text, confidence, timestamp: Date.now() },
        }],
    });
    return true;
}
