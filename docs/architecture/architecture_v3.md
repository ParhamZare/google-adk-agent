# MULTI-AGENT SYSTEM: Final Architecture (v3.0)

This document outlines a production-grade multi-agent system architecture addressing the critical weaknesses common in naive agent designs: unbounded token consumption, shared mutable state, missing resilience patterns, and absent security boundaries.

## 1. Core Principles
*   **Message Bus Backbone**: All inter-layer communication flows through queues (Redis Streams / BullMQ) rather than direct function calls.
*   **Stateless Agents**: Agents maintain zero state per request. Configurations are fetched from Postgres/Redis on every task.
*   **Tiered Memory**: Memory is strictly isolated into Global (shared), Task (collaborative), and Private (agent-scoped) namespaces.
*   **Circuit Breakers**: All external MCP tool calls are protected by circuit breakers to prevent cascading failures.
*   **Token Optimization**: Raw MCP responses are summarized by a smaller LLM before entering the primary agent’s context window.

## 2. Architecture Layers

The system consists of 7 independent layers with single responsibilities:

### Layer 01 — INGRESS LAYER
First line of defense. Validates and normalizes all incoming requests before they touch internal systems.
*   **Webhook Gateway**: Validates HMAC signatures (Telegram, Gmail, Jira). Normalizes payloads to an internal `MessageEvent` schema.
*   **Rate Limiter**: Per-user token bucket algorithm (returns 429 Retry-After).
*   **Source Adapters**: Thin functions translating native channel payloads to the internal schema.

### Layer 02 — MESSAGE BUS
The spine of the entire system.
*   **`inbox.raw` (Redis Stream)**: Append-only log of validated messages. Processed by consumer groups.
*   **`task.routed` (BullMQ)**: Classified tasks waiting for agent execution (handles retries, backoff, dead-lettering).
*   **`task.results` (Redis Stream)**: Completed agent outputs waiting to be dispatched back to source channels.

### Layer 03 — ROUTER WORKER
Lightweight, cheap classification. Never touches tools or memory.
*   **Direct Bot Bypass**: Checks Postgres to see if the `channel_id` is permanently mapped to a specific agent. If so, skips LLM intent checking to save tokens and time.
*   **Intent Classifier**: For generic unified bots, uses a small LLM (e.g., Gemini Flash Lite) to classify intent among predefined categories (~500 tokens max).
*   **Agent Selector**: Redis lookup table mapping intent to `agent_id` (Zero LLM calls).
*   **Task Context Builder**: Initializes a `task:{task_id}` namespace in Qdrant with the user intent summary.

### Layer 04 — AGENT WORKER POOL
Stateless execution environment.
*   **Config Registry**: Fetches versioned Agent Configs from Postgres (cached in Redis).
*   **Context Assembler**: Builds bounded LLM prompts (hard cap: 4,000 tokens) using a rolling summary, recent turns, and top memory hits.
*   **Tool Executor**: Wraps MCP calls. Checks circuit breakers. Summarizes raw tool outputs before passing to the LLM.
*   **Memory Query Router**: Fans out queries to Global, Task, and Private memory tiers simultaneously.
*   **Memory Writer**: Extracts and persists facts to memory tiers post-task based on confidence scores.

### Layer 05 — THREE-TIER MEMORY (Qdrant)
Solves collaboration vs. isolation.
*   **Global `global:{topic}`**: Shared entities across all agents (Write requires > 0.75 confidence).
*   **Task `task:{task_id}`**: Collaborative scratchpad for agents working on the same task.
*   **Private `{user}:{agent}:{session}`**: Agent reasoning traces and user-specific behavioral patterns. Zero cross-agent reading.
*   **Conversation Store (Postgres)**: Raw history. Summarized every 5 turns into the agent context.

### Layer 06 — MCP TOOL SERVERS
Isolated Python/Node services for external capabilities.
*   **Health Monitor**: Polls servers every 15s. Maintains circuit breaker state (CLOSED/OPEN/HALF-OPEN) in Redis.
*   **MCP Server Registry**: Whitelisted endpoints stored in Postgres to prevent SSRF attacks.
*   **Tool Result Summarizer**: Squeezes 2,000-token API responses into 200-token summaries.

### Layer 07 — OBSERVABILITY
*   **OpenTelemetry**: Trace IDs flow through message headers tracing queue wait, tool calls, and LLM latency.
*   **Token Budget Tracker**: Logs input/output tokens per agent, indexed in Postgres.

## 3. Execution Flow

1.  **Ingress**: User messages a Telegram Bot. Gateway validates HMAC, checks rate limits, normalizes the payload.
2.  **Queue**: Message enters `inbox.raw` Redis Stream.
3.  **Routing**: Router Worker classifies intent. Maps intent to an Agent ID. Writes task to `task.routed` BullMQ.
4.  **Execution**: Agent Worker picks up task. Fetches agent config from Postgres. Assembles context from Qdrant. Executes MCP tools (summarizing responses). Generates final response.
5.  **Queue**: Agent writes completed output to `task.results` Redis Stream.
6.  **Dispatch**: Gateway reads `task.results` and fires the response back to the Telegram API.

## 4. Architecture Diagram

```mermaid
graph TD
    subgraph "External Channels"
        TG[Telegram]
        GM[Gmail]
    end

    subgraph "Layer 01: Ingress"
        GW[Webhook Gateway / Rate Limiter]
    end

    subgraph "Layer 02: Message Bus (Redis/BullMQ)"
        IR[(inbox.raw stream)]
        TR[(task.routed BullMQ)]
        RES[(task.results stream)]
    end

    subgraph "Layer 03: Router Worker"
        RC[Intent Classifier<br/>Small LLM]
        AS[Agent Selector]
    end

    subgraph "Layer 04: Agent Worker Pool (ADK)"
        AW[Stateless Agent Worker<br/>Max 4000 Token Context]
        TE[Tool Executor / Summarizer]
    end

    subgraph "Layer 05/06: Storage & Tools"
        PG[(Postgres:<br/>Agent Configs / Budgets)]
        QD[(Qdrant:<br/>Global/Task/Private Memory)]
        MCP[Python MCP Servers<br/>Behind Circuit Breakers]
    end

    %% Data Flow
    TG & GM --> GW
    GW --> IR
    
    IR --> RC
    RC --> AS
    AS --> TR
    
    TR --> AW
    AW <--> PG
    AW <--> QD
    AW <--> TE
    
    TE <--> MCP
    
    AW --> RES
    RES --> GW
    GW -.->|Webhook Reply| TG
```
