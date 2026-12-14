// src/core/quotaMesh.ts
// 5-Provider Infinite-Quota Free AI Mesh: Multi-Key Pools, Per-Key Cooldown Isolation & 3:2:2 Load Balancing

import { aiCircuitBreaker, ProviderCircuitBreaker } from "./circuitBreaker";
import { ModelCandidate, ModelProvider, ModelTaskType } from "./config";

export const ALL_PROVIDERS: readonly ModelProvider[] = [
    "gemini",
    "groq",
    "cerebras",
    "github",
    "openrouter"
] as const;

const RESERVE_SHIELD_PROVIDERS = new Set<ModelProvider>(["github", "openrouter"]);

// Weighted primary slot schedule: 3 Cerebras : 2 Gemini : 2 Groq (total cycle = 7)
const FAST_PRIMARY_WEIGHT_SCHEDULE: readonly ModelProvider[] = [
    "cerebras",
    "gemini",
    "groq",
    "cerebras",
    "gemini",
    "cerebras",
    "groq"
];

export interface AcquiredKey {
    apiKey: string;
    keyIndex: number;
}

export interface ProviderMeshStats {
    configuredKeys: number;
    healthyKeys: number;
    calls: number;
    successes: number;
    failures: number;
    rateLimits: number;
}

export interface MeshStatusSnapshot {
    totalAiCalls: number;
    localZeroTokenHits: number;
    cacheHits: number;
    providers: Record<ModelProvider, ProviderMeshStats>;
}

interface ProviderCounters {
    calls: number;
    successes: number;
    failures: number;
    rateLimits: number;
}

function emptyCounters(): ProviderCounters {
    return { calls: 0, successes: 0, failures: 0, rateLimits: 0 };
}

/**
 * Splits comma- and whitespace-delimited API keys, trims, drops empties, and deduplicates in order.
 */
export function parseApiKeyPool(...rawValues: Array<string | null | undefined>): string[] {
    const seen = new Set<string>();
    const result: string[] = [];

    for (const raw of rawValues) {
        if (!raw) continue;
        const parts = raw.split(/[\s,]+/);
        for (const part of parts) {
            const cleaned = part.trim();
            if (cleaned && !seen.has(cleaned)) {
                seen.add(cleaned);
                result.push(cleaned);
            }
        }
    }

    return result;
}

export class QuotaMesh {
    private readonly circuitBreaker: ProviderCircuitBreaker;
    private readonly keyCooldowns = new Map<ModelProvider, Map<number, number>>();
    private readonly keyCursors = new Map<ModelProvider, number>();
    private readonly providerStats = new Map<ModelProvider, ProviderCounters>();
    private fastLoadBalanceCursor = 0;
    private totalAiCalls = 0;
    private localZeroTokenHits = 0;
    private cacheHits = 0;

    constructor(circuitBreaker: ProviderCircuitBreaker = aiCircuitBreaker) {
        this.circuitBreaker = circuitBreaker;
        this.initState();
    }

    private initState(): void {
        this.keyCooldowns.clear();
        this.keyCursors.clear();
        this.providerStats.clear();
        for (const provider of ALL_PROVIDERS) {
            this.keyCooldowns.set(provider, new Map<number, number>());
            this.keyCursors.set(provider, 0);
            this.providerStats.set(provider, emptyCounters());
        }
        this.fastLoadBalanceCursor = 0;
        this.totalAiCalls = 0;
        this.localZeroTokenHits = 0;
        this.cacheHits = 0;
    }

    getKeyPool(provider: ModelProvider, useProKey = false): string[] {
        switch (provider) {
            case "gemini":
                return useProKey
                    ? parseApiKeyPool(
                          process.env.GEMINI_PRO_API_KEY,
                          process.env.GEMINI_API_KEY,
                          process.env.GEMINI_API_KEYS
                      )
                    : parseApiKeyPool(process.env.GEMINI_API_KEY, process.env.GEMINI_API_KEYS);
            case "groq":
                return parseApiKeyPool(process.env.GROQ_API_KEY, process.env.GROQ_API_KEYS);
            case "cerebras":
                return parseApiKeyPool(
                    process.env.CEREBRAS_API_KEY,
                    process.env.CEREBRAS_API_KEYS
                );
            case "github":
                return parseApiKeyPool(
                    process.env.GITHUB_MODELS_TOKEN,
                    process.env.GITHUB_MODELS_TOKENS
                );
            case "openrouter":
                return parseApiKeyPool(
                    process.env.OPENROUTER_API_KEY,
                    process.env.OPENROUTER_API_KEYS
                );
        }
    }

    hasProviderKey(provider: ModelProvider, useProKey = false): boolean {
        return this.getKeyPool(provider, useProKey).length > 0;
    }

    private isKeyHealthy(provider: ModelProvider, keyIndex: number, nowMs: number): boolean {
        const cooldownMap = this.keyCooldowns.get(provider);
        const until = cooldownMap?.get(keyIndex);
        if (until === undefined) return true;
        if (nowMs >= until) {
            cooldownMap?.delete(keyIndex);
            return true;
        }
        return false;
    }

    hasHealthyKey(provider: ModelProvider, nowMs = Date.now(), useProKey = false): boolean {
        const pool = this.getKeyPool(provider, useProKey);
        for (let i = 0; i < pool.length; i++) {
            if (this.isKeyHealthy(provider, i, nowMs)) {
                return true;
            }
        }
        return false;
    }

    acquireKey(
        provider: ModelProvider,
        nowMs = Date.now(),
        useProKey = false
    ): AcquiredKey | null {
        const pool = this.getKeyPool(provider, useProKey);
        if (pool.length === 0) return null;

        const startCursor = (this.keyCursors.get(provider) ?? 0) % pool.length;

        for (let offset = 0; offset < pool.length; offset++) {
            const idx = (startCursor + offset) % pool.length;
            if (this.isKeyHealthy(provider, idx, nowMs)) {
                this.keyCursors.set(provider, (idx + 1) % pool.length);
                return { apiKey: pool[idx], keyIndex: idx };
            }
        }

        return null;
    }

    markKeyRateLimited(
        provider: ModelProvider,
        keyIndex: number,
        retryAfterMs = 60_000,
        nowMs = Date.now()
    ): void {
        const cooldownMap = this.keyCooldowns.get(provider);
        if (cooldownMap) {
            cooldownMap.set(keyIndex, nowMs + Math.max(1_000, retryAfterMs));
        }
        const stats = this.providerStats.get(provider);
        if (stats) {
            stats.rateLimits++;
        }
    }

    orderCandidatesForLoadBalance(
        taskType: ModelTaskType,
        candidates: ModelCandidate[],
        nowMs = Date.now(),
        useProKey = false
    ): ModelCandidate[] {
        const configured = candidates.filter((c) => this.hasProviderKey(c.provider, useProKey));
        if (configured.length === 0) return [];

        const healthy = configured.filter(
            (c) =>
                this.circuitBreaker.canAttempt(c.provider, nowMs) &&
                this.hasHealthyKey(c.provider, nowMs, useProKey)
        );
        const activePool = healthy.length > 0 ? healthy : configured;

        // Strict priority order for deep analysis, vision, and voice transcription
        if (taskType !== "MAESTRO_FAST" && taskType !== "CHAT_EGYPTIAN") {
            return [...activePool];
        }

        const fastCandidates = activePool.filter(
            (c) => !RESERVE_SHIELD_PROVIDERS.has(c.provider)
        );
        const reserveCandidates = activePool.filter((c) =>
            RESERVE_SHIELD_PROVIDERS.has(c.provider)
        );

        if (fastCandidates.length <= 1) {
            return [...fastCandidates, ...reserveCandidates];
        }

        // Advance weighted schedule (3 cerebras : 2 gemini : 2 groq)
        const targetProvider =
            FAST_PRIMARY_WEIGHT_SCHEDULE[
                this.fastLoadBalanceCursor % FAST_PRIMARY_WEIGHT_SCHEDULE.length
            ];
        this.fastLoadBalanceCursor++;

        let primaryIdx = fastCandidates.findIndex((c) => c.provider === targetProvider);
        if (primaryIdx === -1) {
            // Target provider not in active fast pool; keep first available fast candidate
            primaryIdx = 0;
        }

        const primary = fastCandidates[primaryIdx];
        const remainingFast = fastCandidates.filter((_, idx) => idx !== primaryIdx);

        return [primary, ...remainingFast, ...reserveCandidates];
    }

    recordLocalZeroTokenHit(): void {
        this.localZeroTokenHits++;
    }

    recordCacheHit(): void {
        this.cacheHits++;
    }

    recordProviderSuccess(provider: ModelProvider): void {
        this.totalAiCalls++;
        const stats = this.providerStats.get(provider);
        if (stats) {
            stats.calls++;
            stats.successes++;
        }
    }

    recordProviderFailure(provider: ModelProvider): void {
        this.totalAiCalls++;
        const stats = this.providerStats.get(provider);
        if (stats) {
            stats.calls++;
            stats.failures++;
        }
    }

    getMeshStatusSnapshot(nowMs = Date.now()): MeshStatusSnapshot {
        const providers = {} as Record<ModelProvider, ProviderMeshStats>;

        for (const provider of ALL_PROVIDERS) {
            const pool = this.getKeyPool(provider);
            let healthyKeys = 0;
            for (let i = 0; i < pool.length; i++) {
                if (this.isKeyHealthy(provider, i, nowMs)) {
                    healthyKeys++;
                }
            }
            const counters = this.providerStats.get(provider) || emptyCounters();
            providers[provider] = {
                configuredKeys: pool.length,
                healthyKeys,
                calls: counters.calls,
                successes: counters.successes,
                failures: counters.failures,
                rateLimits: counters.rateLimits
            };
        }

        return {
            totalAiCalls: this.totalAiCalls,
            localZeroTokenHits: this.localZeroTokenHits,
            cacheHits: this.cacheHits,
            providers
        };
    }

    reset(): void {
        this.initState();
    }
}

export const aiQuotaMesh = new QuotaMesh(aiCircuitBreaker);
