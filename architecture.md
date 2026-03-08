# System Architecture

The ADK (Agent Development Kit) system orchestrates high-level automation of digital workspaces, integrating external communication channels with local intelligence and task management. The local environment is containerized using Docker Compose for simple deployment and dependency management.

## Architecture Overview

```mermaid
graph TD
    subgraph "External Sources"
        G[Gmail / Google Calendar]
        T[Telegram / WhatsApp]
        J[Jira Workspaces]
    end

    subgraph "Google Cloud (API Only)"
        AI[Google AI Studio - Gemini 3.1 Pro/Flash]
    end

    subgraph "Mac mini M4 (Ubuntu Host)"
        subgraph "Docker Compose Environment"
            subgraph "Agent Orchestration (Node.js)"
                UIA[Unified Inbox Agent]
                LCO[Local Context Orchestrator]
            end

            subgraph "Local Intelligence & Storage"
                VDB[(Local Vector DB - Qdrant)]
                JDB[(Job Scraping Database)]
                LL[Local Logic / Python Services]
            end
        end
    end

    %% Data Flows
    G & T --> UIA
    J --> LCO
    
    UIA -->|Summarize & Categorize| AI
    AI -->|Structured JSON Response| UIA
    
    LCO -->|Query Context| VDB
    LCO -->|Update Memories| VDB
    LCO -->|Manage Tasks| JDB
    
    UIA -->|Transfer Actionable Tasks| LCO
```

## Core Components

### 1. External Sources
- **Communication**: Gmail, Telegram, and WhatsApp serve as primary input channels for the Unified Inbox Agent.
- **Project Management**: Jira integration allows for direct task monitoring and context extraction.

### 2. Docker Compose Environment (Mac Mini Host)
The entire local stack runs as isolated containers managed by Docker Compose, ensuring clean dependencies, easy orchestration, and secure internal networking.

#### Agent Orchestration (ADK)
- **Unified Inbox Agent (UIA)**: A Node.js container that handles multi-channel communication, using webhooks and API polling. It relies on LLMs to summarize and categorize incoming messages.
- **Local Context Orchestrator (LCO)**: A container logic that manages local memory, task execution, and coordination between local services.

#### Intelligence & Storage
- **Local Vector DB (Qdrant)**: A pre-built Docker container that stores semantic embeddings for long-term "memory" and context retrieval.
- **Job Scraping Database**: A dedicated database container (e.g., PostgreSQL) for storing specific automation workflows and scraped data.
- **Local Logic / Python Services**: A dedicated Python container handling specific scraping or data processing scripts, safely isolated from the Node.js environment.

### 3. Cloud Intelligence
- **Google AI Studio**: Provides the remote API reasoning engine (Gemini 3.1) for processing complex unstructured data.

## System Data Flow
1. **Ingestion**: UIA receives data from external sources via webhooks or API polling.
2. **Analysis**: UIA sends raw data to Gemini for intent extraction and summarization.
3. **Execution**: Actionable items are transferred from UIA to LCO within the internal Docker network.
4. **Persistence**: LCO securely updates the specialized Qdrant Vector DB or Task databases as required.