# Configuring Input Channels (Ingress Layer)

In the V3 architecture, adding input channels like Telegram, WhatsApp, Gmail, or Jira is handled entirely by **Layer 01 (The Ingress Layer)**. 

Because of the queue-based design, the core ADK agents *never* talk directly to Telegram APIs. This makes adding new channels very easy and safe.

Here is how configuration and implementation of input channels works:

## 1. The Gateway Server
We will spin up a single lightweight Node.js/Express server. This server's only job is to expose HTTP webhook endpoints to the internet.

```typescript
// /src/ingress/gateway.ts (Example Concept)
const app = express();

// Endpoints for different channels
app.post('/webhook/telegram', telegramAdapter);
app.post('/webhook/whatsapp', whatsappAdapter);
app.post('/webhook/jira', jiraAdapter);
```

## 2. Channel Configuration (Database Storage)

Because we are building a dynamic multi-bot architecture where different bots route to different agents, storing tokens in a static `.env` file does not scale.

Instead, all bot tokens and secrets are stored in the **Postgres `bot_bindings` table**. 

The main `.env` file for the application only stores infrastructure secrets (like the Postgres connection URL and root LLM API keys):
```env
# .env Configuration File (Infrastructure Only)
DATABASE_URL="postgres://user:pass@postgres:5432/adk"
REDIS_URL="redis://redis:6379"
GEMINI_API_KEY="..."
```

When a webhook arrives at `/webhook/telegram/:bot_id`, the Gateway dynamically looks up the `bot_id` in Postgres to find the exact token needed to validate the HMAC signature for *that specific bot*.

## 3. The "Source Adapters"
Every channel sends data in a completely different JSON format. Telegram sends `message.text`, Jira sends `issue.fields.summary`, etc.

Instead of writing messy `if/else` statements throughout your agent code to parse these different formats, we use **Source Adapters**. These are small, dumb functions attached to the webhook routes.

A Source Adapter does exactly three things:
1.  **Validates Security:** It checks the HMAC signature or API header to prove the request actually came from Telegram/Jira and isn't a hacker.
2.  **Extracts Data:** It pulls out the user ID, the timestamp, and the text.
3.  **Normalizes into `MessageEvent`:** It converts that data into one standard format and drops it into the `inbox.raw` Redis queue.

### Example: Telegram Normalization
```json
// What Telegram sends us:
{
  "update_id": 10000,
  "message": {
    "message_id": 1365,
    "from": {"id": 1234567, "username": "parhamzare"},
    "text": "Check my sales data"
  }
}

// What the Source Adapter turns it into BEFORE putting it in the queue:
{
  "source": "telegram",
  "user_id": "tg_1234567",
  "username": "parhamzare",
  "text": "Check my sales data",
  "timestamp": 1709923849
}
```

## 4. Why this matters for the ADK Agents
By the time the message gets through the queue to the Router Worker and the Agent Worker, the agents have no idea if the message came from Telegram, an email, or a web UI. They only see the standard `MessageEvent` format.

This means if you decide to add WhatsApp tomorrow, you don't need to touch a single line of your agent logic. You just add one new `/webhook/whatsapp` route that formats the data and drops it onto the same queue!

## 5. Dispatching the Reply
When the ADK Agent finishes generating a response, it pushes the reply text back onto the `task.results` queue along with the `source` and `user_id`.

A Dispatcher script running alongside the Gateway reads that queue:
* If `source === 'telegram'`, it looks up the original bot's token from Postgres and fires an API request to `api.telegram.org` to send the message back to the user via that specific bot.
* If `source === 'gmail'`, it looks up the specific Gmail token and uses Nodemailer to send an email reply.
