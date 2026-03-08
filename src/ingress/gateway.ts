/**
 * gateway.ts — Layer 01: Webhook Gateway (Ingress)
 *
 * Responsibilities:
 *  - Expose /webhook/:source/:bot_id for multi-bot support
 *  - Validate incoming HMAC signatures per bot (from DB)
 *  - Normalize payloads into a standard MessageEvent
 *  - Publish to inbox.raw Redis Stream
 *  - Read from task.results and dispatch replies back to channels
 */

import express, { type Request, type Response } from 'express';
import crypto from 'crypto';
import { getBotBinding } from '../infrastructure/postgres.js';
import { publishToInbox, redisClient, TASK_RESULTS_STREAM, type MessageEvent, type TaskResult } from '../infrastructure/redis.js';

const app = express();
app.use(express.json());

const PORT = process.env.PORT ? parseInt(process.env.PORT) : 8000;

// -----------------------------------------------
// Source Adapters: Normalize channel payloads
// -----------------------------------------------

function normalizeTelegram(body: any, botId: string): Omit<MessageEvent, 'trace_id'> | null {
    const msg = body?.message || body?.edited_message;
    if (!msg?.text) return null;

    return {
        source: 'telegram',
        channel_id: botId,
        user_id: `tg_${msg.from.id}`,
        username: msg.from.username || msg.from.first_name || 'unknown',
        text: msg.text,
        timestamp: msg.date,
    };
}

// -----------------------------------------------
// HMAC Validation (per-bot — fetched from DB)
// -----------------------------------------------

function validateTelegramHmac(secret: string, token: string | undefined): boolean {
    if (!token) return false;
    const secretBuf = Buffer.from(secret);
    const tokenBuf = Buffer.from(token);
    // timingSafeEqual requires equal-length buffers — return false if lengths differ
    if (secretBuf.length !== tokenBuf.length) return false;
    return crypto.timingSafeEqual(secretBuf, tokenBuf);
}

// -----------------------------------------------
// Webhook Routes
// -----------------------------------------------

app.post('/webhook/telegram/:bot_id', async (req: Request, res: Response) => {
    const raw_bot_id = req.params.bot_id;
    const bot_id = Array.isArray(raw_bot_id) ? raw_bot_id[0] : raw_bot_id;
    console.log(`[Gateway] RECV: bot_id=${bot_id} | IP=${req.ip}`);

    // 1. Look up bot binding from DB
    const binding = await getBotBinding(bot_id);
    if (!binding) {
        res.status(404).json({ error: 'Bot not registered' });
        return;
    }

    // 2. Validate the webhook secret header
    const rawHeader = req.headers['x-telegram-bot-api-secret-token'];
    const secretHeader = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
    if (!validateTelegramHmac(binding.webhook_secret, secretHeader)) {
        res.status(403).json({ error: 'Invalid webhook secret' });
        return;
    }

    // 3. Normalize payload
    const normalized = normalizeTelegram(req.body, bot_id);
    if (!normalized) {
        res.status(200).json({ ok: true, note: 'Non-text message, ignored' });
        return;
    }

    // 4. Publish to inbox.raw with a trace ID
    const trace_id = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    await publishToInbox({ ...normalized, trace_id });

    // 5. Immediately ACK to Telegram (must respond in <5s)
    res.status(200).json({ ok: true });
});

// Health check for Docker
app.get('/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', service: 'adk-gateway' });
});

// -----------------------------------------------
// Dispatcher: Read task.results and send replies
// -----------------------------------------------

export async function startResultDispatcher(): Promise<void> {
    let lastId = '0'; // Process backlogged messages first
    console.log('[Dispatcher] Listening for completed task results...');

    while (true) {
        try {
            const results = await redisClient.xread(
                'BLOCK', 5000, // Block for 5s
                'STREAMS', TASK_RESULTS_STREAM, lastId,
            ) as [string, [string, string[]][]][] | null;

            if (!results) continue;

            for (const [, messages] of results) {
                for (const [id, fields] of messages) {
                    lastId = id;
                    const result: TaskResult = JSON.parse(fields[1]);
                    await dispatchReply(result);
                }
            }
        } catch (err) {
            console.error('[Dispatcher] Error reading task.results:', err);
            await new Promise(r => setTimeout(r, 1000));
        }
    }
}

async function dispatchReply(result: TaskResult): Promise<void> {
    console.log(`[Dispatcher] Routing reply for task: ${result.task_id} to ${result.channel_id}`);
    const binding = await getBotBinding(result.channel_id);
    if (!binding) {
        console.warn(`[Dispatcher] No binding for channel_id: ${result.channel_id}`);
        return;
    }

    if (binding.source === 'telegram') {
        await sendTelegramMessage(binding.bot_token, result.user_id.replace('tg_', ''), result.text);
    } else {
        console.warn(`[Dispatcher] Unsupported source: ${binding.source}`);
    }
}

async function sendTelegramMessage(botToken: string, chatId: string, text: string): Promise<void> {
    const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
    const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text }),
    });

    if (!res.ok) {
        console.error(`[Dispatcher] Telegram send failed: ${res.statusText}`);
    } else {
        console.log(`[Dispatcher] Telegram message sent successfully to chatId: ${chatId}`);
    }
}

export function startGateway(): void {
    app.listen(PORT, () => {
        console.log(`[Gateway] Webhook server running on port ${PORT}`);
    });
}

export { app }; // Export for testing
