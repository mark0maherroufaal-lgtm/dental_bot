import test, { before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";

import {
    callOpenAICompatChat,
    OpenAICompatRequest,
    RateLimitProviderError
} from "../src/core/openaiCompatProvider";
import { PromptCache, aiPromptCache } from "../src/core/promptCache";
import {
    parseApiKeyPool,
    QuotaMesh,
    aiQuotaMesh
} from "../src/core/quotaMesh";
import { ProviderCircuitBreaker, aiCircuitBreaker } from "../src/core/circuitBreaker";
import {
    config,
    MODEL_REGISTRY,
    ModelCandidate,
    ModelProvider
} from "../src/core/config";

type GeminiModule = typeof import("../src/gemini");
let geminiMod: GeminiModule;

const ENV_KEYS_TO_SAVE = [
    "GEMINI_API_KEY",
    "GEMINI_API_KEYS",
    "GEMINI_PRO_API_KEY",
    "GROQ_API_KEY",
    "GROQ_API_KEYS",
    "CEREBRAS_API_KEY",
    "CEREBRAS_API_KEYS",
    "GITHUB_MODELS_TOKEN",
    "GITHUB_MODELS_TOKENS",
    "OPENROUTER_API_KEY",
    "OPENROUTER_API_KEYS",
    "SUPABASE_URL",
    "SUPABASE_SERVICE_ROLE_KEY"
] as const;

const ORIGINAL_ENV: Record<string, string | undefined> = {};

function clearMeshEnv(): void {
    delete process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEYS;
    delete process.env.GEMINI_PRO_API_KEY;
    delete process.env.GROQ_API_KEY;
    delete process.env.GROQ_API_KEYS;
    delete process.env.CEREBRAS_API_KEY;
    delete process.env.CEREBRAS_API_KEYS;
    delete process.env.GITHUB_MODELS_TOKEN;
    delete process.env.GITHUB_MODELS_TOKENS;
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.OPENROUTER_API_KEYS;
}

before(async () => {
    for (const k of ENV_KEYS_TO_SAVE) {
        ORIGINAL_ENV[k] = process.env[k];
    }
    process.env.SUPABASE_URL = process.env.SUPABASE_URL || "https://offline-test.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY =
        process.env.SUPABASE_SERVICE_ROLE_KEY || "offline-test-service-role-key";
    geminiMod = await import("../src/gemini");
});

beforeEach(() => {
    clearMeshEnv();
    aiQuotaMesh.reset();
    aiPromptCache.clear();
    aiCircuitBreaker.reset();
});

after(() => {
    for (const k of ENV_KEYS_TO_SAVE) {
        if (ORIGINAL_ENV[k] === undefined) {
            delete process.env[k];
        } else {
            process.env[k] = ORIGINAL_ENV[k];
        }
    }
});

// ==========================================
// 1. parseApiKeyPool Tests
// ==========================================

test("parseApiKeyPool splits comma and whitespace keys, trims, strips empties, and deduplicates", () => {
    const pool = parseApiKeyPool(
        "  key-alpha , key-beta,\nkey-alpha ,  , key-gamma  ",
        "key-beta, key-delta"
    );
    assert.deepEqual(pool, ["key-alpha", "key-beta", "key-gamma", "key-delta"]);
});

test("parseApiKeyPool returns empty array for null, undefined, or blank inputs", () => {
    assert.deepEqual(parseApiKeyPool(undefined, null), []);
    assert.deepEqual(parseApiKeyPool("   ,  \n ", ""), []);
});

// ==========================================
// 2. QuotaMesh Multi-Key Rotation & Key Isolation Tests
// ==========================================

test("QuotaMesh resolves all 5 provider key pools dynamically from process.env and config getters", () => {
    const mesh = new QuotaMesh();
    assert.equal(mesh.hasProviderKey("gemini"), false);
    assert.equal(mesh.hasProviderKey("groq"), false);
    assert.equal(mesh.hasProviderKey("cerebras"), false);
    assert.equal(mesh.hasProviderKey("github"), false);
    assert.equal(mesh.hasProviderKey("openrouter"), false);

    process.env.GEMINI_API_KEYS = "gem-1,gem-2";
    process.env.GROQ_API_KEY = "groq-1";
    process.env.CEREBRAS_API_KEY = "cer-1";
    process.env.GITHUB_MODELS_TOKEN = "gh-1";
    process.env.OPENROUTER_API_KEY = "or-1";

    assert.equal(config.CEREBRAS_API_KEY, "cer-1");
    assert.equal(config.GITHUB_MODELS_TOKEN, "gh-1");
    assert.equal(config.OPENROUTER_API_KEY, "or-1");

    assert.equal(mesh.hasProviderKey("gemini"), true);
    assert.equal(mesh.hasProviderKey("groq"), true);
    assert.equal(mesh.hasProviderKey("cerebras"), true);
    assert.equal(mesh.hasProviderKey("github"), true);
    assert.equal(mesh.hasProviderKey("openrouter"), true);

    const snap = mesh.getMeshStatusSnapshot();
    assert.equal(snap.providers.gemini.configuredKeys, 2);
    assert.equal(snap.providers.cerebras.configuredKeys, 1);
    assert.equal(snap.providers.github.configuredKeys, 1);
    assert.equal(snap.providers.openrouter.configuredKeys, 1);
});

test("QuotaMesh rotates keys round-robin and isolates a single rate-limited key while keeping sibling keys active", () => {
    process.env.CEREBRAS_API_KEYS = "cer-k0, cer-k1, cer-k2";
    process.env.GROQ_API_KEY = "groq-k0";

    const mesh = new QuotaMesh();
    const t0 = 1_000_000;

    // Round-robin across all 3 healthy keys
    assert.deepEqual(mesh.acquireKey("cerebras", t0), { apiKey: "cer-k0", keyIndex: 0 });
    assert.deepEqual(mesh.acquireKey("cerebras", t0), { apiKey: "cer-k1", keyIndex: 1 });
    assert.deepEqual(mesh.acquireKey("cerebras", t0), { apiKey: "cer-k2", keyIndex: 2 });
    assert.deepEqual(mesh.acquireKey("cerebras", t0), { apiKey: "cer-k0", keyIndex: 0 });

    // Rate-limit ONLY keyIndex 1 for 45 seconds
    mesh.markKeyRateLimited("cerebras", 1, 45_000, t0);

    const midSnap = mesh.getMeshStatusSnapshot(t0 + 1_000);
    assert.equal(midSnap.providers.cerebras.configuredKeys, 3);
    assert.equal(midSnap.providers.cerebras.healthyKeys, 2);
    assert.equal(midSnap.providers.cerebras.rateLimits, 1);
    // Sibling provider untouched
    assert.equal(midSnap.providers.groq.healthyKeys, 1);

    // Next acquisitions skip keyIndex 1 and rotate only between keyIndex 2 and keyIndex 0
    const acquiredDuringCooldown = [
        mesh.acquireKey("cerebras", t0 + 1_000),
        mesh.acquireKey("cerebras", t0 + 1_000),
        mesh.acquireKey("cerebras", t0 + 1_000),
        mesh.acquireKey("cerebras", t0 + 1_000)
    ];
    assert.equal(
        acquiredDuringCooldown.some((k) => k?.keyIndex === 1),
        false,
        "Rate-limited keyIndex 1 must not be acquired during cooldown"
    );
    assert.deepEqual(
        acquiredDuringCooldown.map((k) => k?.apiKey),
        ["cer-k2", "cer-k0", "cer-k2", "cer-k0"]
    );

    // If remaining keys also hit rate limits, acquireKey returns null while cooling down
    mesh.markKeyRateLimited("cerebras", 0, 45_000, t0 + 2_000);
    mesh.markKeyRateLimited("cerebras", 2, 45_000, t0 + 2_000);
    assert.equal(mesh.acquireKey("cerebras", t0 + 3_000), null);

    // Other provider still acquires normally
    assert.deepEqual(mesh.acquireKey("groq", t0 + 3_000), { apiKey: "groq-k0", keyIndex: 0 });

    // After keyIndex 1 cooldown expires at t0 + 45_000, keyIndex 1 recovers immediately
    assert.deepEqual(mesh.acquireKey("cerebras", t0 + 45_000), {
        apiKey: "cer-k1",
        keyIndex: 1
    });
});

test("QuotaMesh tracks telemetry snapshot counters and resets cleanly", () => {
    process.env.GEMINI_API_KEY = "gem-1";
    const mesh = new QuotaMesh();

    mesh.recordLocalZeroTokenHit();
    mesh.recordLocalZeroTokenHit();
    mesh.recordCacheHit();
    mesh.recordProviderSuccess("gemini");
    mesh.recordProviderFailure("gemini");

    const snap = mesh.getMeshStatusSnapshot();
    assert.equal(snap.localZeroTokenHits, 2);
    assert.equal(snap.cacheHits, 1);
    assert.equal(snap.totalAiCalls, 2);
    assert.equal(snap.providers.gemini.calls, 2);
    assert.equal(snap.providers.gemini.successes, 1);
    assert.equal(snap.providers.gemini.failures, 1);

    mesh.reset();
    const afterReset = mesh.getMeshStatusSnapshot();
    assert.equal(afterReset.totalAiCalls, 0);
    assert.equal(afterReset.localZeroTokenHits, 0);
    assert.equal(afterReset.cacheHits, 0);
    assert.equal(afterReset.providers.gemini.calls, 0);
});

// ==========================================
// 3. QuotaMesh.orderCandidatesForLoadBalance Tests
// ==========================================

test("QuotaMesh.orderCandidatesForLoadBalance distributes MAESTRO_FAST primary slot with 3:2:2 weights and keeps github/openrouter as reserve shields", () => {
    process.env.GEMINI_API_KEY = "gem-1";
    process.env.CEREBRAS_API_KEY = "cer-1";
    process.env.GROQ_API_KEY = "groq-1";
    process.env.GITHUB_MODELS_TOKEN = "gh-1";
    process.env.OPENROUTER_API_KEY = "or-1";

    const breaker = new ProviderCircuitBreaker(3, 60_000);
    const mesh = new QuotaMesh(breaker);
    const t0 = 2_000_000;

    const primaryCounts: Record<string, number> = {
        cerebras: 0,
        gemini: 0,
        groq: 0,
        github: 0,
        openrouter: 0
    };

    for (let i = 0; i < 7; i++) {
        const ordered = mesh.orderCandidatesForLoadBalance(
            "MAESTRO_FAST",
            MODEL_REGISTRY.MAESTRO_FAST,
            t0
        );
        assert.equal(ordered.length, MODEL_REGISTRY.MAESTRO_FAST.length);
        primaryCounts[ordered[0].provider]++;

        // Reserve shields (github, openrouter) stay at the tail behind fast primary & secondary models
        const tailProviders = ordered.slice(-2).map((c) => c.provider);
        assert.deepEqual(tailProviders, ["github", "openrouter"]);
    }

    assert.equal(primaryCounts.cerebras, 3);
    assert.equal(primaryCounts.gemini, 2);
    assert.equal(primaryCounts.groq, 2);
    assert.equal(primaryCounts.github, 0);
    assert.equal(primaryCounts.openrouter, 0);
});

test("QuotaMesh.orderCandidatesForLoadBalance skips unconfigured and cooled-down providers, and preserves strict order for DEEP_ANALYSIS", () => {
    // Only gemini, groq, and github configured (cerebras & openrouter unconfigured)
    process.env.GEMINI_API_KEY = "gem-1";
    process.env.GROQ_API_KEY = "groq-1";
    process.env.GITHUB_MODELS_TOKEN = "gh-1";

    const breaker = new ProviderCircuitBreaker(3, 60_000);
    const mesh = new QuotaMesh(breaker);
    const t0 = 3_000_000;

    const deepInitial = mesh.orderCandidatesForLoadBalance(
        "DEEP_ANALYSIS",
        MODEL_REGISTRY.DEEP_ANALYSIS,
        t0
    );
    assert.deepEqual(
        deepInitial.map((c) => `${c.provider}:${c.model}`),
        [
            `gemini:${process.env.GEMINI_PRO_MODEL || "gemini-4-argon"}`,
            "gemini:gemini-4-hydrogen",
            `groq:${process.env.GROQ_CHAT_MODEL || "llama-3.3-70b-versatile"}`,
            `github:${process.env.GITHUB_MODEL || "gpt-4o-mini"}`
        ]
    );

    // Rate-limit the sole gemini key -> gemini candidates are skipped while groq & github remain in priority order
    mesh.markKeyRateLimited("gemini", 0, 60_000, t0);
    const deepDuringGeminiCooldown = mesh.orderCandidatesForLoadBalance(
        "DEEP_ANALYSIS",
        MODEL_REGISTRY.DEEP_ANALYSIS,
        t0 + 500
    );
    assert.deepEqual(
        deepDuringGeminiCooldown.map((c) => c.provider),
        ["groq", "github"]
    );

    // If ALL configured providers are cooling down, falls back to configured candidates
    mesh.markKeyRateLimited("groq", 0, 60_000, t0);
    mesh.markKeyRateLimited("github", 0, 60_000, t0);
    const deepAllCooling = mesh.orderCandidatesForLoadBalance(
        "DEEP_ANALYSIS",
        MODEL_REGISTRY.DEEP_ANALYSIS,
        t0 + 500
    );
    assert.equal(deepAllCooling.length, 4);
});

// ==========================================
// 4. PromptCache TTL, LRU & Hit/Miss Accounting Tests
// ==========================================

test("PromptCache generates SHA-256 keys, enforces TTL expiry, and tracks hits and misses", () => {
    const cache = new PromptCache(10, 5_000);
    const k1 = cache.makeKey("MAESTRO_FAST", "فكرني أذاكر أوبراتيف", "SYS_A");
    const k2 = cache.makeKey("MAESTRO_FAST", "فكرني أذاكر أوبراتيف", "SYS_B");

    assert.match(k1, /^[a-f0-9]{64}$/);
    assert.notEqual(k1, k2);

    const t0 = 50_000;
    assert.equal(cache.get(k1, t0), null); // miss 1

    cache.set(k1, '{"intent":"CREATE_REMINDER"}', 5_000, t0);
    assert.equal(cache.get(k1, t0 + 4_999), '{"intent":"CREATE_REMINDER"}'); // hit 1
    assert.equal(cache.get(k1, t0 + 5_000), null); // expired -> miss 2

    assert.deepEqual(cache.getStats(), {
        size: 0,
        hits: 1,
        misses: 2
    });
});

test("PromptCache evicts least-recently-used entry when maxEntries is reached", () => {
    const cache = new PromptCache(2, 60_000);
    const t0 = 100_000;

    cache.set("k1", "v1", 60_000, t0);
    cache.set("k2", "v2", 60_000, t0 + 10);

    // Touch k1 so k2 becomes the least-recently-used key
    assert.equal(cache.get("k1", t0 + 20), "v1");

    // Inserting k3 should evict k2 and preserve k1
    cache.set("k3", "v3", 60_000, t0 + 30);

    assert.equal(cache.getStats().size, 2);
    assert.equal(cache.get("k2", t0 + 40), null);
    assert.equal(cache.get("k1", t0 + 40), "v1");
    assert.equal(cache.get("k3", t0 + 40), "v3");
});

// ==========================================
// 5. callOpenAICompatChat Offline Mock Tests
// ==========================================

test("callOpenAICompatChat calls Cerebras, GitHub, and OpenRouter endpoints with proper headers and JSON mode handling", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];

    const mockFetch: typeof fetch = async (input: any, init?: any) => {
        calls.push({ url: String(input), init: init || {} });
        return new Response(
            JSON.stringify({
                choices: [
                    {
                        message: {
                            content: '<think>reasoning</think>{"intent":"EXPENSE"}'
                        }
                    }
                ]
            }),
            { status: 200, headers: { "content-type": "application/json" } }
        );
    };

    // 1. Cerebras with jsonMode: true
    const cerRes = await callOpenAICompatChat({
        provider: "cerebras",
        apiKey: "cer-secret",
        model: "llama-3.3-70b",
        systemInstruction: "Return JSON only.",
        history: [{ role: "user", content: "hi" }, { role: "model", content: "hello" }],
        prompt: "صرفت 100 جنيه مواصلات",
        jsonMode: true,
        maxTokens: 200,
        fetchImpl: mockFetch
    });
    assert.equal(cerRes, '{"intent":"EXPENSE"}');
    assert.equal(calls[0].url, "https://api.cerebras.ai/v1/chat/completions");
    const cerHeaders = calls[0].init.headers as Record<string, string>;
    assert.equal(cerHeaders["Authorization"], "Bearer cer-secret");
    const cerBody = JSON.parse(String(calls[0].init.body));
    assert.equal(cerBody.model, "llama-3.3-70b");
    assert.equal(cerBody.max_tokens, 200);
    assert.deepEqual(cerBody.response_format, { type: "json_object" });
    assert.deepEqual(cerBody.messages, [
        { role: "system", content: "Return JSON only." },
        { role: "user", content: "hi" },
        { role: "assistant", content: "hello" },
        { role: "user", content: "صرفت 100 جنيه مواصلات" }
    ]);

    // 2. GitHub Models
    const ghRes = await callOpenAICompatChat({
        provider: "github",
        apiKey: "ghp-token",
        model: "gpt-4o-mini",
        prompt: "ping",
        fetchImpl: mockFetch
    });
    assert.equal(ghRes, '{"intent":"EXPENSE"}');
    assert.equal(calls[1].url, "https://models.inference.ai.azure.com/chat/completions");

    // 3. OpenRouter with openrouter/free omits response_format gracefully & attaches attribution headers
    await callOpenAICompatChat({
        provider: "openrouter",
        apiKey: "or-token",
        model: "openrouter/free",
        prompt: "classify",
        jsonMode: true,
        fetchImpl: mockFetch
    });
    assert.equal(calls[2].url, "https://openrouter.ai/api/v1/chat/completions");
    const orHeaders = calls[2].init.headers as Record<string, string>;
    assert.equal(orHeaders["HTTP-Referer"], "https://dental-bot-drab.vercel.app");
    assert.equal(orHeaders["X-Title"], "Dr Marko Dental OS");
    const orBody = JSON.parse(String(calls[2].init.body));
    assert.equal("response_format" in orBody, false);
});

test("callOpenAICompatChat throws RateLimitProviderError with parsed Retry-After on HTTP 429 and 503", async () => {
    const mock429Fetch: typeof fetch = async () =>
        new Response(JSON.stringify({ error: "Too Many Requests" }), {
            status: 429,
            headers: { "Retry-After": "37" }
        });

    await assert.rejects(
        () =>
            callOpenAICompatChat({
                provider: "cerebras",
                apiKey: "cer-key",
                model: "llama-3.3-70b",
                prompt: "test",
                fetchImpl: mock429Fetch
            }),
        (err: unknown) => {
            assert.ok(err instanceof RateLimitProviderError);
            assert.equal(err.status, 429);
            assert.equal(err.retryAfterMs, 37_000);
            return true;
        }
    );

    const mock503ResetHeaderFetch: typeof fetch = async () =>
        new Response("Service Unavailable", {
            status: 503,
            headers: { "x-ratelimit-reset-requests": "25s" }
        });

    await assert.rejects(
        () =>
            callOpenAICompatChat({
                provider: "openrouter",
                apiKey: "or-key",
                model: "openrouter/free",
                prompt: "test",
                fetchImpl: mock503ResetHeaderFetch
            }),
        (err: unknown) => {
            assert.ok(err instanceof RateLimitProviderError);
            assert.equal(err.status, 503);
            assert.equal(err.retryAfterMs, 25_000);
            return true;
        }
    );
});

test("callOpenAICompatChat throws descriptive Error on non-2xx, empty choices, or AbortController timeout", async () => {
    const mock401Fetch: typeof fetch = async () =>
        new Response("Unauthorized token", { status: 401 });

    await assert.rejects(
        () =>
            callOpenAICompatChat({
                provider: "github",
                apiKey: "bad-key",
                model: "gpt-4o-mini",
                prompt: "hello",
                fetchImpl: mock401Fetch
            }),
        /401/
    );

    const mockEmptyFetch: typeof fetch = async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: "   " } }] }), {
            status: 200
        });

    await assert.rejects(
        () =>
            callOpenAICompatChat({
                provider: "cerebras",
                apiKey: "cer-key",
                model: "llama-3.3-70b",
                prompt: "hello",
                fetchImpl: mockEmptyFetch
            }),
        /Empty response/i
    );

    const mockHangingFetch: typeof fetch = async (_url: any, init?: any) =>
        new Promise<Response>((_resolve, reject) => {
            const signal: AbortSignal | undefined = init?.signal;
            if (signal) {
                signal.addEventListener("abort", () => {
                    reject(signal.reason || new Error("Aborted"));
                });
            }
        });

    await assert.rejects(
        () =>
            callOpenAICompatChat({
                provider: "cerebras",
                apiKey: "cer-key",
                model: "llama-3.3-70b",
                prompt: "hello",
                timeoutMs: 40,
                fetchImpl: mockHangingFetch
            }),
        /Timeout|Abort/i
    );
});

// ==========================================
// 6. executeTextModelWithFallback Mesh + Cache Integration Test
// ==========================================

test("executeTextModelWithFallback serves stateless jsonMode hits from aiPromptCache and isolates rate-limited keys across OpenAI-compat providers", async () => {
    process.env.CEREBRAS_API_KEYS = "cer-bad, cer-good";

    const originalFetch = globalThis.fetch;
    const seenAuthHeaders: string[] = [];

    globalThis.fetch = (async (_url: any, init?: any) => {
        const auth = (init?.headers as Record<string, string>)?.["Authorization"] || "";
        seenAuthHeaders.push(auth);
        if (auth === "Bearer cer-bad") {
            return new Response("Rate limit exceeded", {
                status: 429,
                headers: { "Retry-After": "90" }
            });
        }
        return new Response(
            JSON.stringify({
                choices: [{ message: { content: '{"intent":"STATISTICS"}' } }]
            }),
            { status: 200, headers: { "content-type": "application/json" } }
        );
    }) as typeof fetch;

    try {
        // Call 1: cer-bad returns 429 -> key 0 cooled down -> retries or next call uses cer-good!
        // Note: MAESTRO_FAST only has cerebras configured, and there is 1 cerebras candidate in MAESTRO_FAST,
        // or if executeTextModelWithFallback retries sibling keys in same provider pool OR falls back:
        // Let's also configure GITHUB_MODELS_TOKEN as fallback shield to test automatic failover + subsequent key rotation!
        process.env.GITHUB_MODELS_TOKEN = "gh-shield";

        const firstResult = await geminiMod.executeTextModelWithFallback(
            "MAESTRO_FAST",
            'Classify: "وريني مهامي النهارده"',
            {
                systemInstruction: "Return JSON only.",
                jsonMode: true
            }
        );
        assert.equal(firstResult, '{"intent":"STATISTICS"}');
        assert.equal(seenAuthHeaders.length >= 2, true);
        assert.equal(seenAuthHeaders[0], "Bearer cer-bad");

        // Call 2 with identical stateless jsonMode prompt -> served from aiPromptCache (ZERO new network calls!)
        const callCountAfterFirst = seenAuthHeaders.length;
        const cachedResult = await geminiMod.executeTextModelWithFallback(
            "MAESTRO_FAST",
            'Classify: "وريني مهامي النهارده"',
            {
                systemInstruction: "Return JSON only.",
                jsonMode: true
            }
        );
        assert.equal(cachedResult, '{"intent":"STATISTICS"}');
        assert.equal(seenAuthHeaders.length, callCountAfterFirst);
        assert.equal(aiQuotaMesh.getMeshStatusSnapshot().cacheHits, 1);

        // Call 3 with a DIFFERENT stateless jsonMode prompt -> cer-bad is cooled down, so cerebras uses cer-good directly!
        const thirdResult = await geminiMod.executeTextModelWithFallback(
            "MAESTRO_FAST",
            'Classify: "جدولي إيه النهارده"',
            {
                systemInstruction: "Return JSON only.",
                jsonMode: true
            }
        );
        assert.equal(thirdResult, '{"intent":"STATISTICS"}');
        assert.equal(seenAuthHeaders[seenAuthHeaders.length - 1], "Bearer cer-good");
    } finally {
        globalThis.fetch = originalFetch;
    }
});
