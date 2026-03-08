# V3 Architecture Use Cases

To understand how the V3 architecture actually processes data, let's walk through three distinct daily-life scenarios. These examples map exactly how a message moves from your smartphone, through the 7 layers, and back to you.

---

## Scenario 1: The Quick Weather Check (Simple Tool Call)

**The Situation:** You are walking to the subway and text your Telegram Bot: *"Do I need an umbrella in London today?"*

1.  **Ingress (Layer 01):** The Telegram webhook hits your server. The Gateway validates the HMAC signature to ensure it's you, rate limits it, and normalizes it to a `MessageEvent`.
2.  **Message Bus (Layer 02):** The normalized message is pushed to the `inbox.raw` Redis Stream.
3.  **Router Worker (Layer 03):** The Intent Classifier (using a very cheap LLM like Gemini Flash Lite) reads the message. It costs ~50 tokens. It classifies the intent as `General Assistant`. It looks up the associated `agent_id` for this intent and pushes a job to the `task.routed` BullMQ queue.
4.  **Agent Worker Pool (Layer 04):** An idle stateless worker picks up the job. It fetches the `General Assistant` config from Postgres. 
5.  **Memory Query (Layer 05):** The worker quickly queries Qdrant for "London" and "umbrella" in your private memory. No major hits.
6.  **MCP Execution (Layer 06):** The agent knows it has a weather tool. It sends an API request to the Python MCP Weather Server. 
    *   *Optimization Check:* The MCP server returns a 3,000-token JSON payload of hourly pressure, wind speed, and precipitation chance.
    *   *Tool Result Summarizer:* Instead of giving that 3,000-token blob to the main LLM, a cheap summarizer model squeezes it into: *"High chance of rain (80%) in London this afternoon."* (20 tokens).
7.  **Finalizing (Layer 04):** The main Agent Worker takes that 20-token summary, forms the final sentence *"Yes, it looks like an 80% chance of rain this afternoon, grab an umbrella!"*, and pushes it to `task.results`.
8.  **Dispatch (Layer 02/01):** The Gateway reads the `task.results` stream and fires the final text back to your Telegram app.

---

## Scenario 2: The Multi-Day Research Project (Tiered Memory)

**The Situation:** You are researching AI architectures. On Tuesday, you text: *"Start a new research project on Multi-Agent token optimization. Summarize the main ways to cut costs."* On Thursday, you follow up with: *"Based on Tuesday's notes, write an email to my boss pitching the best cost-saving method."*

**Tuesday (Initial Task):**
1.  **Routing (Layer 03):** The message flows via Telegram to the Router Worker. It sees the intent is `Deep Research`. It creates a new `task:{task_123}` namespace in Qdrant (Layer 05).
2.  **Execution (Layer 04/06):** The `Research Agent` worker picks up the job. It triggers a Web Search MCP tool to read articles about token optimization. 
3.  **Memory Writing (Layer 05):** The agent finds out that "Summarizing Tool Outputs" is the #1 way to save tokens. It writes this fact into Qdrant under the Global Namespace (`global:llm_optimization`) with a high confidence score of 0.95, and into the Task Namespace (`task:{task_123}`). It replies to you on Telegram.

**Thursday (Follow-up):**
1.  **Routing (Layer 03):** You text the follow-up. The Router Worker identifies the context belongs to `task:{task_123}` but classifies the new intent as `Copywriter`. It routes the job to the `Writing Agent`.
2.  **Memory Query (Layer 05):** The stateless `Writing Agent` knows nothing about what happened on Tuesday. However, it queries Qdrant combining:
    *   Private Memory: *"User prefers professional but punchy emails."*
    *   Task Memory (`task:{task_123}`): *"On Tuesday, the Research Agent found that 'Summarizing Tool Outputs' is the best token saving method."*
3.  **Execution (Layer 04):** Armed with this perfectly retrieved context, the `Writing Agent` drafts the email to your boss. 
    *   **The Magic:** Because of the Tiered Memory, the `Writing Agent` effortlessly collaborated with the `Research Agent` without them ever having to talk directly or share a massive continuous chat history.

---

## Scenario 3: The Broken Web Scraper (Circuit Breaker Resilience)

**The Situation:** You ask your agent to parse a LinkedIn job posting. However, LinkedIn just changed their website layout, and your Python MCP Scraping tool is currently crashing and timing out whenever it tries to scrape. 

*In a naive architecture (V1/V2), the Node.js agent would sit around waiting for the Python script to finish, taking up memory. If 10 people asked for a scrape, all 10 Node workers would hang, crashing your entire server.*

**How V3 Handles It:**
1.  **Routing (Layer 03):** The message successfully arrives and is routed to the `Job Scraper Agent`.
2.  **MCP Execution (Layer 06):** The Agent Worker attempts to call the Python MCP Scraping server. 
3.  **The Failure (Layer 06):** The Python server hangs. After 10 seconds, the agent request times out.
4.  **The Circuit Breaker (Layer 06):** The automated Health Monitor notices the Python server failed. It flips the Redis Circuit Breaker status from `CLOSED` to `OPEN`.
5.  **Graceful Degradation (Layer 04):** The next time you (or anyone else) asks the agent to scrape a job, the Agent Worker checks the Circuit Breaker *before* calling the tool. It sees it is `OPEN`. 
    *   Instead of hanging and wasting compute, the agent instantly fails-fast and replies to you on Telegram: *"I'm sorry, my web scraping tool is currently offline for maintenance. I cannot complete this task right now. I've logged the error for the administrator."*
    *   The system remains 100% healthy. Other agents (like the Weather Agent or Researcher Agent) continue working perfectly fine.
