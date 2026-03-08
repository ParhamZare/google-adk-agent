# ADK V3 Multi-Agent Architecture

A production-ready, highly parallelized multi-agent system built on top of the [Google Agent Development Kit (ADK)](https://github.com/google/agent-development-kit).

This V3 architecture moves away from simple synchronous function calls to a robust, asynchronous message bus design. It separates intent routing from execution, implements strict context token optimization, and adds resilience to external tool execution.

## 🏗️ Architecture Overview

The system is built on a distributed, asynchronous microservice architecture using Node.js, Redis, and PostgreSQL.

### Core Components
1. **Webhook Gateway (Ingress)**: An Express server that securely receives messages from Telegram (customizable per bot). It validates HMAC signatures and normalizes incoming payloads.
2. **Message Bus (Redis Streams & BullMQ)**: Decouples receiving messages from processing them.
   - `inbox.raw` (Redis Stream): Captures all incoming webhooks instantly.
   - `task.routed` (BullMQ): A reliable task queue for agent execution.
   - `task.results` (Redis Stream): A queue for completed AI responses waiting to be sent back to the user.
3. **Router Worker**: Consumes raw messages. It bypasses LLM overhead by checking if a bot token maps directly to an Agent ID. If unknown, it uses a fast, cheap LLM (`gemini-2.5-flash`) to accurately classify intent and route the job.
4. **Agent Worker Pool**: The heavy lifters. These workers consume tasks, fetch agent personas statelessly from Postgres, assemble token-capped chat history, and execute the ADK models concurrently.
5. **State & Memory**:
   - **PostgreSQL**: Stores immutable snapshots of Agent definitions, API tokens, global MCP tool registries, and per-task token usage.
   - **Qdrant (Vector DB)**: Manages short and long-term memory across isolated namespaces (`global`, `task`, `private`), protected by a strict confidence gate.

## ✨ Key Features
- **Multi-Bot Support**: Run dozens of different Telegram bots from a single backend. The DB handles token mapping dynamically.
- **Fail-Safe Execution**: Every prompt execution is wrapped in try/catch logic. If an API key is missing or a model crashes, the system gracefully recovers and delivers an error message instead of ghosting the user.
- **Token Budget Enforcement**: Automatically truncates conversational history to strictly fit within a 4,000 token limit prior to LLM execution.
- **Circuit Breakers**: External MCP tool fetching is guarded by standard Circuit Breaker logic (Closed, Open, Half-Open) to prevent the Node.js event loop from hanging on dead endpoints.
- **Tool Result Summarizer**: Automatically intercepts massive JSON payloads from external functions (like web searching) and compresses them with a cheap LLM before inserting them into the expensive primary Agent context.

## 🚀 Quick Start

### 1. Prerequisites
- Docker and Docker Compose
- Node.js 20+
- A Google Gemini API Key

### 2. Configure Environment
Create a `.env` file in the root directory:
```env
# Infrastructure URLs
DATABASE_URL=postgresql://adk_user:adk_pass@localhost:5432/adk_db
REDIS_URL=redis://localhost:6379
QDRANT_URL=http://localhost:6333

# API Keys
GEMINI_API_KEY=your_gemini_api_key_here

# For local development routing
PORT=8001
```

### 3. Start the Infrastructure
Spin up the backing services:
```bash
docker-compose up -d --wait
```
*Note: This will automatically seed the PostgreSQL database with three sample Agents (General Assistant, Research Agent, and Creative Writer).*

### 4. Run the Engine
Start the V3 application:
```bash
npm install
npm run start
```
*Alternatively, use `npm run dev` for local hot-reloading.*

### 5. Running Tests
The V3 architecture is built with Test-Driven Development (TDD) principles.
```bash
npm run test
```

## 🔄 How to add a Telegram Bot
The database schema (`bot_bindings` table) manages routing. Do not hardcode Telegram tokens into your `.env`.

To connect a new bot:
1. Insert the bot into the database:
   ```sql
   INSERT INTO bot_bindings (bot_id, source, bot_token, webhook_secret)
   VALUES ('my_new_bot', 'telegram', '12345:YOUR_TOKEN', 'your_secure_random_secret');
   ```
2. Manually register the webhook with Telegram (pointing to your public domain or ngrok tunnel):
   `https://api.telegram.org/bot<YOUR_TOKEN>/setWebhook?url=https://<YOUR_DOMAIN>/webhook/telegram/my_new_bot&secret_token=your_secure_random_secret`
