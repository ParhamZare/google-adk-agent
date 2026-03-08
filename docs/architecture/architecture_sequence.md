# V3 Architecture Sequence Diagram

This sequence diagram illustrates the step-by-step flow of a successful request traveling from the user, through the Ingress layer, into the Router, executing via the Agent Worker and MCP Tools, and returning to the user.

```mermaid
sequenceDiagram
    autonumber
    
    actor User as User (Telegram)
    participant GW as Webhook Gateway (Ingress)
    participant IR as inbox.raw (Redis)
    participant RW as Router Worker
    participant TR as task.routed (BullMQ)
    participant AW as Agent Worker (ADK)
    participant DB as Postgres (Configs)
    participant Q as Qdrant (Memory)
    participant MCP as Python MCP Tool
    participant RES as task.results (Redis)

    %% INGRESS STREAM
    User->>GW: "Check my sales data"
    activate GW
    GW->>GW: Validate HMAC & Rate Limit
    GW->>IR: Push MessageEvent
    GW-->>User: 200 OK (Ack)
    deactivate GW

    %% ROUTING
    IR->>RW: Consume MessageEvent
    activate RW
    RW->>RW: Intent Classifier (Small LLM)
    Note over RW: Intent: 'Data Analysis' <br/> Agent: 'AnalystBot'
    RW->>Q: Create task:{task_id} namespace
    RW->>TR: Publish Task (Agent: AnalystBot)
    deactivate RW

    %% AGENT EXECUTION
    TR->>AW: Consume Task
    activate AW
    AW->>DB: Fetch Configs for 'AnalystBot'
    DB-->>AW: Returns ADK AgentConfig JSON
    AW->>Q: Query Memory (Global + Task + Private)
    Q-->>AW: Returns retrieved context
    AW->>AW: Assemble Bounded Prompt (Max 4k tokens)

    %% TOOL EXECUTION WITH CIRCUIT BREAKER & SUMMARIZATION
    AW->>MCP: Call Tool: fetch_sales()
    activate MCP
    Note over MCP: Circuit Breaker checks<br/>Health Status: CLOSED
    MCP-->>AW: Returns massive JSON dataset
    deactivate MCP
    
    AW->>AW: Tool Result Summarizer (Small LLM)
    Note over AW: Compresses 3k tokens of JSON<br/> down to 200 token text summary

    %% LLM GENERATION & MEMORY WRITING
    AW->>AW: Main Agent LLM Generation
    AW->>Q: Extract Facts & Write to Global/Task Memory
    AW->>RES: Push final response string
    deactivate AW

    %% DISPATCH
    RES->>GW: Read completed task
    activate GW
    GW->>User: "Your sales data looks great. Revenue is up 12%."
    deactivate GW
```
