-- =====================================================
-- V3 Multi-Agent System Database Schema
-- Auto-runs on first docker-compose up via init script
-- =====================================================

-- Extension for UUIDs
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- -----------------------------------------------
-- Table: bot_bindings
-- Maps Telegram/WhatsApp bot IDs to agent IDs.
-- Tokens stored here instead of .env to support multi-bot.
-- -----------------------------------------------
CREATE TABLE IF NOT EXISTS bot_bindings (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    bot_id          TEXT NOT NULL UNIQUE,     -- e.g., 'sales_bot', 'research_bot'
    source          TEXT NOT NULL,            -- 'telegram', 'whatsapp', 'gmail'
    bot_token       TEXT NOT NULL,            -- Telegram API token, etc.
    webhook_secret  TEXT NOT NULL,            -- HMAC validation secret
    agent_id        UUID,                     -- NULL = use intent classifier to route
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- -----------------------------------------------
-- Table: agent_configs
-- Versioned, stateless agent definitions.
-- Each row is an immutable snapshot of an agents configuration.
-- -----------------------------------------------
CREATE TABLE IF NOT EXISTS agent_configs (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    agent_id        UUID NOT NULL,
    version         INT NOT NULL DEFAULT 1,
    name            TEXT NOT NULL,
    provider        TEXT NOT NULL DEFAULT 'google',    -- 'google', 'openai', 'anthropic'
    model           TEXT NOT NULL,                     -- e.g., 'models/gemini-2.5-pro'
    temperature     NUMERIC(3,2) NOT NULL DEFAULT 0.5,
    system_prompt   TEXT NOT NULL,
    tools           JSONB NOT NULL DEFAULT '[]',       -- Array of MCP tool IDs
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (agent_id, version)
);

-- -----------------------------------------------
-- Table: mcp_server_registry
-- Whitelisted MCP tool server endpoints.
-- Prevents SSRF by not allowing arbitrary URLs.
-- -----------------------------------------------
CREATE TABLE IF NOT EXISTS mcp_server_registry (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tool_id         TEXT NOT NULL UNIQUE,     -- e.g., 'weather_tool', 'browser_tool'
    name            TEXT NOT NULL,
    base_url        TEXT NOT NULL,            -- Whitelisted MCP server URL
    is_enabled      BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- -----------------------------------------------
-- Table: token_budgets
-- Per-agent token consumption logs for observability.
-- -----------------------------------------------
CREATE TABLE IF NOT EXISTS token_budgets (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    agent_id        UUID NOT NULL,
    task_id         TEXT NOT NULL,
    input_tokens    INT NOT NULL DEFAULT 0,
    output_tokens   INT NOT NULL DEFAULT 0,
    model           TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- -----------------------------------------------
-- Table: conversation_history
-- Raw chat turns. Summarized every 5 turns for context assembly.
-- -----------------------------------------------
CREATE TABLE IF NOT EXISTS conversation_history (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         TEXT NOT NULL,
    agent_id        UUID NOT NULL,
    role            TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content         TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_conv_history_user_agent
    ON conversation_history (user_id, agent_id, created_at DESC);

-- -----------------------------------------------
-- Seed Data: Example agent configs for testing
-- -----------------------------------------------
INSERT INTO agent_configs (agent_id, name, provider, model, temperature, system_prompt, tools)
VALUES
    (gen_random_uuid(), 'General Assistant', 'google', 'models/gemini-2.0-flash', 0.5, 'You are a helpful general assistant.', '[]'),
    (gen_random_uuid(), 'Research Agent', 'google', 'models/gemini-2.5-pro', 0.2, 'You are a precise research agent. Cite sources accurately.', '["web_search"]'),
    (gen_random_uuid(), 'Creative Writer', 'openai', 'gpt-4o', 0.8, 'You write engaging marketing copy and creative content.', '[]')
ON CONFLICT DO NOTHING;
