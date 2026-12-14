// src/core/promptCache.ts
// Warm-instance SHA-256 TTL + LRU cache for deterministic stateless JSON AI prompts

import crypto from "node:crypto";

interface CacheEntry {
    value: string;
    expiresAt: number;
}

export interface PromptCacheStats {
    size: number;
    hits: number;
    misses: number;
}

export class PromptCache {
    private readonly maxEntries: number;
    private readonly defaultTtlMs: number;
    private readonly entries = new Map<string, CacheEntry>();
    private hits = 0;
    private misses = 0;

    constructor(maxEntries = 200, defaultTtlMs = 5 * 60_000) {
        this.maxEntries = maxEntries;
        this.defaultTtlMs = defaultTtlMs;
    }

    makeKey(taskType: string, prompt: string, systemInstruction = ""): string {
        return crypto
            .createHash("sha256")
            .update(`${taskType}\0${systemInstruction}\0${prompt}`)
            .digest("hex");
    }

    get(key: string, nowMs = Date.now()): string | null {
        const entry = this.entries.get(key);
        if (!entry) {
            this.misses++;
            return null;
        }

        if (nowMs >= entry.expiresAt) {
            this.entries.delete(key);
            this.misses++;
            return null;
        }

        // Refresh LRU position (move to MRU end)
        this.entries.delete(key);
        this.entries.set(key, entry);
        this.hits++;
        return entry.value;
    }

    set(
        key: string,
        value: string,
        ttlMs = this.defaultTtlMs,
        nowMs = Date.now()
    ): void {
        if (this.maxEntries <= 0) return;

        if (this.entries.has(key)) {
            this.entries.delete(key);
        } else if (this.entries.size >= this.maxEntries) {
            const oldestKey = this.entries.keys().next().value;
            if (oldestKey !== undefined) {
                this.entries.delete(oldestKey);
            }
        }

        this.entries.set(key, {
            value,
            expiresAt: nowMs + ttlMs
        });
    }

    getStats(): PromptCacheStats {
        return {
            size: this.entries.size,
            hits: this.hits,
            misses: this.misses
        };
    }

    clear(): void {
        this.entries.clear();
        this.hits = 0;
        this.misses = 0;
    }
}

export const aiPromptCache = new PromptCache(200, 5 * 60_000);
