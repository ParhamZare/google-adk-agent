/**
 * circuit.breaker.ts — Layer 06: MCP Tool Circuit Breaker
 *
 * Prevents cascading failures when external MCP tool servers hang or crash.
 * Three states:
 *   CLOSED   → Normal operation, all calls go through
 *   OPEN     → Calls blocked immediately, returns fallback error
 *   HALF_OPEN → Trial call allowed; success → CLOSED, failure → OPEN
 *
 * Configuration (per tool):
 *   - failureThreshold: failures before opening (default: 3)
 *   - timeout:          max ms per call before counting as failure (default: 5000)
 *   - resetTimeout:     ms before trying HALF_OPEN again (default: 30000)
 */

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitBreakerOptions {
    failureThreshold?: number;   // How many failures before opening
    timeout?: number;            // Max ms per call
    resetTimeout?: number;       // Ms before retrying after OPEN
}

export interface CircuitStats {
    state: CircuitState;
    failures: number;
    lastFailureAt: number | null;
    totalCalls: number;
    successCalls: number;
}

export class CircuitBreaker {
    private state: CircuitState = 'CLOSED';
    private failures = 0;
    private lastFailureAt: number | null = null;
    private totalCalls = 0;
    private successCalls = 0;

    private readonly failureThreshold: number;
    private readonly timeout: number;
    private readonly resetTimeout: number;
    private readonly toolId: string;

    constructor(toolId: string, options: CircuitBreakerOptions = {}) {
        this.toolId = toolId;
        this.failureThreshold = options.failureThreshold ?? 3;
        this.timeout = options.timeout ?? 5000;
        this.resetTimeout = options.resetTimeout ?? 30_000;
    }

    get stats(): CircuitStats {
        return {
            state: this.state,
            failures: this.failures,
            lastFailureAt: this.lastFailureAt,
            totalCalls: this.totalCalls,
            successCalls: this.successCalls,
        };
    }

    /**
     * Execute a function through the circuit breaker with timeout protection.
     * @throws CircuitOpenError if the circuit is OPEN
     * @throws TimeoutError if the call exceeds the timeout
     */
    async call<T>(fn: () => Promise<T>): Promise<T> {
        this.totalCalls++;

        // Check if circuit should transition from OPEN → HALF_OPEN
        if (this.state === 'OPEN') {
            const elapsed = Date.now() - (this.lastFailureAt || 0);
            if (elapsed >= this.resetTimeout) {
                console.log(`[CircuitBreaker:${this.toolId}] Transitioning OPEN → HALF_OPEN`);
                this.state = 'HALF_OPEN';
            } else {
                throw new CircuitOpenError(this.toolId, this.resetTimeout - elapsed);
            }
        }

        try {
            // Race the call against the timeout
            const result = await Promise.race([
                fn(),
                new Promise<never>((_, reject) =>
                    setTimeout(() => reject(new TimeoutError(this.toolId, this.timeout)), this.timeout),
                ),
            ]);

            // Success — reset failure count
            this.onSuccess();
            return result;
        } catch (err) {
            this.onFailure(err);
            throw err;
        }
    }

    private onSuccess(): void {
        this.successCalls++;
        if (this.state === 'HALF_OPEN') {
            console.log(`[CircuitBreaker:${this.toolId}] Recovery succeeded → CLOSED`);
        }
        this.state = 'CLOSED';
        this.failures = 0;
        this.lastFailureAt = null;
    }

    private onFailure(err: unknown): void {
        this.failures++;
        this.lastFailureAt = Date.now();
        console.warn(`[CircuitBreaker:${this.toolId}] Failure ${this.failures}/${this.failureThreshold}: ${(err as Error).message}`);

        if (this.failures >= this.failureThreshold || this.state === 'HALF_OPEN') {
            this.state = 'OPEN';
            console.error(`[CircuitBreaker:${this.toolId}] Circuit OPENED after ${this.failures} failures`);
        }
    }

    /** Force reset for testing purposes */
    reset(): void {
        this.state = 'CLOSED';
        this.failures = 0;
        this.lastFailureAt = null;
        this.totalCalls = 0;
        this.successCalls = 0;
    }
}

export class CircuitOpenError extends Error {
    constructor(toolId: string, retryAfterMs: number) {
        super(`[${toolId}] Circuit is OPEN — retry in ${Math.ceil(retryAfterMs / 1000)}s`);
        this.name = 'CircuitOpenError';
    }
}

export class TimeoutError extends Error {
    constructor(toolId: string, timeoutMs: number) {
        super(`[${toolId}] MCP call timed out after ${timeoutMs}ms`);
        this.name = 'TimeoutError';
    }
}

// -----------------------------------------------
// Global registry of Circuit Breakers (one per MCP tool)
// -----------------------------------------------

const registry = new Map<string, CircuitBreaker>();

export function getCircuitBreaker(toolId: string, options?: CircuitBreakerOptions): CircuitBreaker {
    if (!registry.has(toolId)) {
        registry.set(toolId, new CircuitBreaker(toolId, options));
    }
    return registry.get(toolId)!;
}
