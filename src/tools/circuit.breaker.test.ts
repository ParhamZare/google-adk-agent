/**
 * circuit.breaker.test.ts — Phase 4 Tests for MCP Tool Resilience
 *
 * Tests the Circuit Breaker's state machine:
 *   - CLOSED → OPEN after failure threshold
 *   - OPEN → immediately rejects calls
 *   - OPEN → HALF_OPEN after reset timeout
 *   - HALF_OPEN → CLOSED on success, back to OPEN on failure
 *   - Timeout enforcement with Promise.race
 *
 * NOTE: These are pure UNIT tests — no external dependencies needed.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    CircuitBreaker,
    CircuitOpenError,
    TimeoutError,
    getCircuitBreaker,
} from './circuit.breaker.js';

describe('Circuit Breaker (Phase 4)', () => {
    let cb: CircuitBreaker;

    beforeEach(() => {
        cb = new CircuitBreaker('test_tool', {
            failureThreshold: 3,
            timeout: 100, // 100ms timeout for fast tests
            resetTimeout: 200, // 200ms reset window for fast tests
        });
    });

    it('Test 4.1a: should start in CLOSED state', () => {
        expect(cb.stats.state).toBe('CLOSED');
        expect(cb.stats.failures).toBe(0);
    });

    it('Test 4.1b: should pass through calls successfully in CLOSED state', async () => {
        const result = await cb.call(async () => 'success!');
        expect(result).toBe('success!');
        expect(cb.stats.state).toBe('CLOSED');
        expect(cb.stats.successCalls).toBe(1);
    });

    it('Test 4.1c: should open the circuit after hitting the failure threshold', async () => {
        const failingFn = async () => { throw new Error('Service down'); };

        // 3 failures = threshold → circuit opens
        await expect(cb.call(failingFn)).rejects.toThrow('Service down');
        await expect(cb.call(failingFn)).rejects.toThrow('Service down');
        await expect(cb.call(failingFn)).rejects.toThrow('Service down');

        expect(cb.stats.state).toBe('OPEN');
        expect(cb.stats.failures).toBe(3);
    });

    it('Test 4.1d: should throw CircuitOpenError immediately when OPEN (no call made)', async () => {
        const failingFn = vi.fn(async () => { throw new Error('Fail'); });

        // Trip the circuit
        for (let i = 0; i < 3; i++) {
            await expect(cb.call(failingFn)).rejects.toThrow();
        }
        expect(cb.stats.state).toBe('OPEN');
        const callsBeforeOpen = failingFn.mock.calls.length;

        // Next call should fail fast with CircuitOpenError, NOT call the actual fn
        await expect(cb.call(failingFn)).rejects.toThrow(CircuitOpenError);
        expect(failingFn.mock.calls.length).toBe(callsBeforeOpen); // Function was NOT called
    });

    it('Test 4.1e: should transition to HALF_OPEN after reset timeout', async () => {
        const failingFn = async () => { throw new Error('Fail'); };

        // Trip the circuit
        for (let i = 0; i < 3; i++) {
            await expect(cb.call(failingFn)).rejects.toThrow();
        }
        expect(cb.stats.state).toBe('OPEN');

        // Wait for resetTimeout (200ms in our test config)
        await new Promise(r => setTimeout(r, 250));

        // Next call should be allowed through (HALF_OPEN trial)
        const result = cb.call(async () => 'recovered!');
        await expect(result).resolves.toBe('recovered!');
        expect(cb.stats.state).toBe('CLOSED'); // Success → back to CLOSED
    });

    it('Test 4.1f: should throw TimeoutError when call exceeds timeout limit', async () => {
        // This function takes 500ms but timeout is 100ms → should time out
        const slowFn = async () => {
            await new Promise(r => setTimeout(r, 500));
            return 'too slow';
        };

        await expect(cb.call(slowFn)).rejects.toThrow(TimeoutError);
        expect(cb.stats.failures).toBe(1);
    });

    it('Test 4.1g: should reset all stats when reset() is called', async () => {
        const failingFn = async () => { throw new Error('Fail'); };
        for (let i = 0; i < 3; i++) {
            await expect(cb.call(failingFn)).rejects.toThrow();
        }

        cb.reset();
        expect(cb.stats.state).toBe('CLOSED');
        expect(cb.stats.failures).toBe(0);
        expect(cb.stats.totalCalls).toBe(0);
    });

    it('Test 4.1h: global registry returns the same instance for the same toolId', () => {
        const cb1 = getCircuitBreaker('my_tool');
        const cb2 = getCircuitBreaker('my_tool');
        expect(cb1).toBe(cb2); // Same reference
    });
});
