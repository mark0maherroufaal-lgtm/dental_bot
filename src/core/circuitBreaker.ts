// src/core/circuitBreaker.ts
// Warm-instance per-provider circuit breaker to prevent cascading latency during AI outages / 429s

export interface CircuitBreakerState {
    open: boolean;
    failures: number;
    openUntil: number;
}

export class ProviderCircuitBreaker {
    private readonly failureThreshold: number;
    private readonly cooldownMs: number;
    private readonly states = new Map<string, CircuitBreakerState>();

    constructor(failureThreshold = 3, cooldownMs = 60_000) {
        this.failureThreshold = failureThreshold;
        this.cooldownMs = cooldownMs;
    }

    canAttempt(provider: string, nowMs = Date.now()): boolean {
        const state = this.states.get(provider);
        if (!state || !state.open) {
            return true;
        }
        // After cooldown elapses, allow a half-open probe attempt
        return nowMs >= state.openUntil;
    }

    recordSuccess(provider: string): void {
        this.states.delete(provider);
    }

    recordFailure(provider: string, nowMs = Date.now()): void {
        const prev = this.states.get(provider) || {
            open: false,
            failures: 0,
            openUntil: 0
        };
        const failures = prev.failures + 1;
        if (failures >= this.failureThreshold) {
            this.states.set(provider, {
                open: true,
                failures,
                openUntil: nowMs + this.cooldownMs
            });
        } else {
            this.states.set(provider, {
                open: false,
                failures,
                openUntil: 0
            });
        }
    }

    getState(provider: string): { open: boolean; failures: number; openUntil: number } {
        const state = this.states.get(provider);
        if (!state) {
            return { open: false, failures: 0, openUntil: 0 };
        }
        return {
            open: state.open,
            failures: state.failures,
            openUntil: state.openUntil
        };
    }

    reset(): void {
        this.states.clear();
    }
}

export const aiCircuitBreaker = new ProviderCircuitBreaker(3, 60_000);
