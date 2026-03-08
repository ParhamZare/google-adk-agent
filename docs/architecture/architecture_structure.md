# V3 Architecture Project Structure

To implement the V3 architecture cleanly, we need to separate the ingress (webhooks/routing) from the execution (the ADK agents) and the backend tooling (MCP Python tools). We will structure the Node.js application modularly.

Here is the proposed file and folder structure to support the new multi-agent, queue-driven pipeline:

```text
/Volumes/DISK SSD/Projects/ADK/
├── docker-compose.yml           # Runs Node, Postgres, Redis, and Qdrant
├── package.json                 # Node dependencies (BullMQ, Redis, pg, @google/adk)
├── tsconfig.json                # TypeScript config
│
├── .env                         # Connection strings (Redis, Postgres, Qdrant, GEMINI_API_KEY)
│
├── /src/
│   ├── index.ts                 # Main application entry point (Starts all workers)
│   │
│   ├── /infrastructure/         # Core connections (Layer 02 & 05)
│   │   ├── redis.ts             # Redis Stream connection / BullMQ queue initialization
│   │   ├── postgres.ts          # Database connection pool
│   │   └── qdrant.ts            # Vector database connection and 3-tier indexing logic
│   │
│   ├── /ingress/                # Ingress & Receivers (Layer 01)
│   │   ├── gateway.ts           # Express server. Exposes /webhook/telegram
│   │   └── dispatcher.ts        # Reads from `task.results` stream and replies to Telegram
│   │
│   ├── /workers/                # The actual background processors (Layer 03 & 04)
│   │   ├── router.worker.ts     # Consumes `inbox.raw`. Runs cheap LLM Intent Classifier.
│   │   └── agent.worker.ts      # Consumes `task.routed`. The main ADK execution engine.
│   │
│   ├── /agents/                 # ADK Logic & Config Loaders
│   │   ├── config.loader.ts     # Fetches Agent Config JSON from Postgres Database
│   │   ├── context.builder.ts   # Logic for truncation, rolling summaries, and max 4000 tokens
│   │   └── base.agent.ts        # Helper to instantiate ADK `LlmAgent` dynamically
│   │
│   └── /tools/                  # MCP Execution & Tool specific logic
│       ├── mcp.client.ts        # Core client to fetch whitelisted MCP Server URLs
│       └── summarizer.tool.ts   # Runs cheap LLM to squish heavy MCP JSON responses (Layer 06 optimization)
│
└── /mcp-servers/                # Separate folder for external Python/Node Tools (Layer 06)
    ├── /weather-tool/
    │   ├── server.py            # FastMCP Server providing weather lookups
    │   └── requirements.txt
    │
    └── /browser-tool/
        ├── package.json
        └── index.ts             # Playwright/Puppeteer MCP implementation
```

## How we will implement it step-by-step:

Our implementation will align with the generated `task.md` checklist:

1.  **Phase 1 (Infrastructure Level):** We will first update your `docker-compose.yml` file to add the `redis` and `postgres` containers. Then we will write `/src/infrastructure/redis.ts` and set up the queues. If we do this first, all the following layers fall into place easily.
2.  **Phase 2 (Routing Level):** We will build `/src/ingress/gateway.ts` (so you can talk to the bot) and `/src/workers/router.worker.ts` so the system knows what to do with the message.
3.  **Phase 3 (Agent Execution Level):** We will rewrite your current `agent.ts` into `/src/workers/agent.worker.ts`. Instead of a hardcoded agent, this script will fetch config from the database and run the ADK `LlmAgent`.
4.  **Phase 4 (Tooling Level):** Finally, we will build a sample tool in the `/mcp-servers/` directory and configure the agent worker to use the tools with the Summarizer optimization.
