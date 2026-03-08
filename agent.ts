import { FunctionTool, LlmAgent } from '@google/adk';
import { z } from 'zod';

/* mock tool implementation for weather lookup */
const weatherTool = new FunctionTool({
    name: 'lookup_weather',
    description: 'Looks up the mock weather for a given location.',
    parameters: z.object({
        location: z.string().describe("The location to look up the weather for."),
    }),
    execute: ({ location }) => {
        return {
            status: 'success',
            report: `Mock weather for ${location}: 72 degrees and sunny.`
        };
    },
});

/* mock tool implementation for custom calculator */
const calculatorTool = new FunctionTool({
    name: 'custom_calculator',
    description: 'Performs basic arithmetic operations.',
    parameters: z.object({
        operation: z.enum(['add', 'subtract', 'multiply', 'divide']).describe("The math operation to perform."),
        a: z.number().describe("The first number."),
        b: z.number().describe("The second number."),
    }),
    execute: ({ operation, a, b }) => {
        let result = 0;
        switch (operation) {
            case 'add': result = a + b; break;
            case 'subtract': result = a - b; break;
            case 'multiply': result = a * b; break;
            case 'divide': result = a / b; break;
        }
        return {
            status: 'success',
            result: result
        };
    },
});

/* Mock tool implementation for Context Retrieval */
const queryContext = new FunctionTool({
    name: 'query_context',
    description: 'Queries the local vector database to provide background context for user queries.',
    parameters: z.object({
        query: z.string().describe("The topic or keyword to search for in local memories."),
    }),
    execute: ({ query }) => {
        // In the future: replace this with actual Qdrant DB logic
        return {
            status: 'success',
            report: `Retrieved mock context for '${query}': You discussed dockerizing the application recently.`
        };
    },
});

/* The Main Orchestrator Agent */
export const rootAgent = new LlmAgent({
    name: 'Unified_Inbox_Agent',
    model: 'gemini-3-flash-preview', // Uses Google AI Studio Gemini
    description: 'Primary orchestrator for the Agent Development Kit (ADK) multi-tool operations.',
    instruction: `You are the Unified Inbox Agent. Your job is to process incoming messages from various channels (Gmail, Telegram, Jira) and determine what actions to take. 
    Use the 'query_context' tool if you need local background information regarding the user's request.
    Use the 'lookup_weather' tool to check the current weather in a given location.
    Use the 'custom_calculator' tool to perform simple math operations.`,
    tools: [queryContext, weatherTool, calculatorTool],
});
