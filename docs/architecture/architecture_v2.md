# Dynamic UI-Driven Agent System Architecture (v2)

This document outlines the architecture of a dynamic, UI-driven multi-agent system built upon the Agent Development Kit (ADK), Supabase (PostgreSQL), Qdrant, and the Model Context Protocol (MCP).

## 1. System Overview

Unlike a static architecture where agent logic and tools are hardcoded in TypeScript, this architecture relies on **configuration-driven instantiation**. Agent configurations (defining the model, instructions, and accessible tools/MCP servers) are stored in a database and modified via a web UI.

When external inputs (like a Telegram message) are received, the system routes the request to dynamically loaded agents who execute the tasks, leveraging scalable MCP servers for external capabilities.

## 2. Core Components

1.  **Agent Builder UI (Web Interface)**
    *   A frontend application designed to manage agent configurations.
    *   Users can create new agents, assign them names, prompts (instructions), choose the LLM model (e.g., `gemini-2.5-flash`), and attach MCP tool endpoints.
2.  **Storage Layer (PostgreSQL / Supabase)**
    *   **Agent Config Database:** Stores the structural configurations of the agents as JSON blocks compatible with ADK's configuration loader schema.
3.  **Agent Orchestrator (Node.js & ADK)**
    *   **Unified Inbox Agent (Root Context):** The primary router. It accepts incoming webhooks from external channels (Telegram, Gmail). Based on the message intent, it dynamically delegates tasks to active Sub-Agents.
    *   **Dynamic Sub-Agents:** In-memory ADK `LlmAgent` instances instantiated on-the-fly (or fetched at startup) by reading configurations from the database.
4.  **Local Intelligence & Memory**
    *   **Qdrant (Vector DB):** Retains semantic memory and conversational context, accessible to the agents via a designated tool.
5.  **Tooling Ecosystem (MCP Servers)**
    *   Instead of writing hardcoded tools in the Node.js layer, complex logic (like job scraping, interacting with Jira, executing Python scripts) is encapsulated in separate FastMCP servers.
    *   Dynamic agents consume these MCP endpoints over HTTP/STDIO based on their database configurations.

## 3. Architecture Diagram

```mermaid
graph TD
    subgraph "External Systems"
        T[Telegram]
        J[Jira]
        G[Gmail]
    end

    subgraph "Agent Builder"
        UI[Web UI Dashboard]
    end

    subgraph "Data Persistence"
        DB[(Agent DB: Postgres/Supabase)]
        Q[(Vector DB: Qdrant Memory)]
    end

    subgraph "Orchestration Layer (Docker: Node.js/ADK)"
        UIA[Unified Inbox Router]
        
        subgraph "Dynamically Instantiated Agents"
            SA1[Agent A: Recruiter<br/>Loaded from DB]
            SA2[Agent B: Coder<br/>Loaded from DB]
            SA3[Agent C: Researcher<br/>Loaded from DB]
        end
    end

    subgraph "Model Context Protocol (MCP) Backend"
        P1[Python App 1: Job Scraper API]
        P2[Python App 2: Search API]
    end

    %% Flow: Configuration Building
    UI -->|Create/Edit Agent Config| DB
    
    %% Flow: Agent Instantiation
    DB -.->|Loads Configs Active Webhooks/Startup| UIA
    DB -.->|Loads| SA1
    DB -.->|Loads| SA2
    DB -.->|Loads| SA3

    %% Flow: Request Handling
    T & J & G -->|Messaging| UIA
    
    UIA -->|Delegates Context| SA1
    UIA -->|Delegates Context| SA2
    
    %% Flow: Knowledge & Action
    UIA & SA1 & SA2 <-->|RAG / Memory Retrieval| Q
    
    SA1 <-->|Executes Tools over MCP| P1
    SA2 <-->|Executes Tools over MCP| P2
```

## 4. Execution Flow

1.  **Configuration Phase:** A user logs into the UI and configures a new "Research Agent". They specify `gemini-2.0-flash`, provide a custom prompt, and link the URL to a Python MCP server that can perform web searches.
2.  **Storage:** The UI saves this configuration JSON to Supabase.
3.  **Instantiation Phase:** The Node.js application (running ADK) polls the database (or receives a webhook update) and instantiates the new "Research Agent" directly into memory using the ADK unmarshaller tools. It sets this agent as an available sub-agent to the `Unified_Inbox_Agent`.
4.  **Trigger Phase:** A user sends a message on Telegram saying: "Research the latest advancements in LLM reasoning."
5.  **Execution Phase:** 
    *   The `Unified_Inbox_Agent` receives the message.
    *   It determines (via LLM routing) that the "Research Agent" is the best fit.
    *   It delegates the query.
    *   The "Research Agent" calls out to the Python MCP server to execute the search capability.
    *   It queries Qdrant to see if the user asked similar questions recently to refine context.
    *   The compiled answer bubbles back up and is sent out to the user via Telegram.
