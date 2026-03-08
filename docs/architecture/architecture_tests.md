# V3 Architecture Validation Tests

As we begin building the architecture, we will test and validate each layer independently to ensure they work correctly in isolation before combining them into the full pipeline.

---

## Phase 1: Infrastructure & Message Bus
*The goal here is to ensure the database can store data and the queues can hold jobs without breaking.*

### Test Case 1.1: Redis Stream Integrity
*   **Action:** Publish 10,000 dummy JSON events to the `inbox.raw` Redis Stream using a quick test script.
*   **Validation:** Use `redis-cli` to verify all 10,000 messages exist in the stream. Verify that a simple Node.js read script can consume them in order exactly once.

### Test Case 1.2: BullMQ Job Retry Logic
*   **Action:** Push a test job to `task.routed` with a deliberate processing error (e.g., `throw new Error()`).
*   **Validation:** Verify via BullMQ dashboard / logs that the job fails, waits a specified backoff period (e.g., 5 seconds), and retries. Verify it enters the "dead-letter" state after 3 failed retries.

### Test Case 1.3: Postgres Schema Write
*   **Action:** Insert a mock `agent_config` JSON row into the Postgres database.
*   **Validation:** Query the database using `psql` to verify the JSON data was stored and structured correctly.

---

## Phase 2: Ingress & Routing
*The goal here is to ensure we can accept external webhook data and route it properly without running the heavy agents yet.*

### Test Case 2.1: Webhook HMAC Security
*   **Action:** Send a dummy Telegram payload via `curl` to `/webhook/telegram` with an INVALID validation token.
*   **Validation:** Assert the server returns a 403 Forbidden.
*   **Action:** Send the payload with a VALID token.
*   **Validation:** Assert the server returns a 200 OK and pushes the `MessageEvent` object to `inbox.raw`.

### Test Case 2.2: Multi-Bot Bypass Routing
*   **Action:** Push a `MessageEvent` from `channel_id: sales_bot` into `inbox.raw`.
*   **Validation:** Assert the Router Worker reads the message, detects the channel ID in the `bot_bindings` table, skips the LLM call entirely, and writes the task to `task.routed` assigned to the exact Sales Agent ID.

### Test Case 2.3: Generic Intent Classification
*   **Action:** Push "What is the weather in Tokyo?" from `channel_id: unified_bot` into `inbox.raw`.
*   **Validation:** Assert the Router Worker makes a fast LLM call (using Gemini Flash Lite), successfully classifies the text as `Intent: web_search`, and drops the job onto `task.routed`.

---

## Phase 3: The Agent Worker Pool
*The goal here is to ensure the core ADK engine can spin up statelessly, execute, and spit out an answer back to the queue.*

### Test Case 3.1: Stateless Config Booting
*   **Action:** A task arrives in `task.routed` for `agent_id: test-bot-1`. 
*   **Validation:** Assert the Agent Worker grabs the job, successfully queries Postgres for the `test-bot-1` JSON config, and initializes the ADK `LlmAgent` into memory. 

### Test Case 3.2: 4,000 Token Cap (Context Assembler)
*   **Action:** Simulate a database history of 50 long messages (e.g., 10,000 tokens of chat history).
*   **Validation:** Assert the Context Assembler script successfully truncates the raw history down to the hard 4,000 token limit before handing the prompt to ADK.

### Test Case 3.3: Task Output Forwarding
*   **Action:** The ADK agent generates a final string answer "The weather is sunny".
*   **Validation:** Assert the script successfully pushes the final string into the `task.results` Redis queue, tagging the user who originally asked the question.

---

## Phase 4: Tiered Memory & Tool Resiliency
*The goal here is to ensure our optimizations prevent crashes and manage memory safely.*

### Test Case 4.1: Circuit Breaker Failure
*   **Action:** Create a mock Python MCP tool that contains a `sleep(60)` to simulate a hanging/crashed external server. Assign the agent to call it.
*   **Validation:** Assert that after 5 seconds, the Agent Worker throws a Circuit Breaker exception, immediately cancels the tool call, and degrades gracefully by telling the user "I'm sorry, the weather tool is currently down" instead of locking up the Node.js event pool.

### Test Case 4.2: Tool Summarization Optimization
*   **Action:** Have a mock MCP tool return 5,000 tokens of raw financial JSON data representing Apple's stock history.
*   **Validation:** Assert the Agent Worker intercepts the JSON, passes it to the Tool Summarizer LLM, and successfully replaces the 5,000-token JSON array with a 150-token Markdown summary table in the main agent's conversational context.

### Test Case 4.3: Qdrant Task Collaboration
*   **Action:** Push two sequential jobs assigned to two DIFFERENT agents, but with the identical `task_id` (e.g., job 1: "Analyze logs", job 2: "Write summary of logs").
*   **Validation:** Assert Agent B correctly queries the `task:123` namespace in Qdrant and retrieves Agent A's observations without those observations contaminating the `global` namespace.
