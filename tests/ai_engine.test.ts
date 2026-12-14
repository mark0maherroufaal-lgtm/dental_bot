import test, { before } from "node:test";
import assert from "node:assert/strict";

import {
    ProviderCircuitBreaker,
    aiCircuitBreaker
} from "../src/core/circuitBreaker";
import { MODEL_REGISTRY, ModelCandidate } from "../src/core/config";

type GeminiModule = typeof import("../src/gemini");
let geminiMod: GeminiModule;

before(async () => {
    // src/supabase.ts initializes its client at module load time; provide offline test placeholders
    process.env.SUPABASE_URL = process.env.SUPABASE_URL || "https://offline-test.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY =
        process.env.SUPABASE_SERVICE_ROLE_KEY || "offline-test-service-role-key";
    geminiMod = await import("../src/gemini");
});

// ==========================================
// 1. ProviderCircuitBreaker Tests
// ==========================================

test("ProviderCircuitBreaker allows attempts for unseen providers", () => {
    const breaker = new ProviderCircuitBreaker(3, 60_000);
    assert.equal(breaker.canAttempt("gemini", 1_000_000), true);
    assert.deepEqual(breaker.getState("gemini"), {
        open: false,
        failures: 0,
        openUntil: 0
    });
});

test("ProviderCircuitBreaker stays closed under threshold and opens on 3rd consecutive failure", () => {
    const breaker = new ProviderCircuitBreaker(3, 60_000);
    const t0 = 1_000_000;

    breaker.recordFailure("gemini", t0);
    assert.equal(breaker.canAttempt("gemini", t0 + 100), true);
    assert.equal(breaker.getState("gemini").open, false);
    assert.equal(breaker.getState("gemini").failures, 1);

    breaker.recordFailure("gemini", t0 + 200);
    assert.equal(breaker.canAttempt("gemini", t0 + 300), true);
    assert.equal(breaker.getState("gemini").open, false);
    assert.equal(breaker.getState("gemini").failures, 2);

    breaker.recordFailure("gemini", t0 + 400);
    assert.equal(breaker.canAttempt("gemini", t0 + 500), false);
    assert.equal(breaker.canAttempt("gemini", t0 + 60_399), false);
    assert.deepEqual(breaker.getState("gemini"), {
        open: true,
        failures: 3,
        openUntil: t0 + 400 + 60_000
    });
});

test("ProviderCircuitBreaker isolates failure tracking per provider", () => {
    const breaker = new ProviderCircuitBreaker(3, 60_000);
    const t0 = 2_000_000;

    breaker.recordFailure("gemini", t0);
    breaker.recordFailure("gemini", t0 + 10);
    breaker.recordFailure("gemini", t0 + 20);

    assert.equal(breaker.canAttempt("gemini", t0 + 1_000), false);
    assert.equal(breaker.canAttempt("groq", t0 + 1_000), true);
});

test("ProviderCircuitBreaker half-opens after 60s cooldown and resets on success", () => {
    const breaker = new ProviderCircuitBreaker(3, 60_000);
    const t0 = 3_000_000;

    breaker.recordFailure("gemini", t0);
    breaker.recordFailure("gemini", t0);
    breaker.recordFailure("gemini", t0);

    assert.equal(breaker.canAttempt("gemini", t0 + 59_999), false);
    assert.equal(breaker.canAttempt("gemini", t0 + 60_000), true);

    breaker.recordSuccess("gemini");
    assert.deepEqual(breaker.getState("gemini"), {
        open: false,
        failures: 0,
        openUntil: 0
    });
    assert.equal(breaker.canAttempt("gemini", t0 + 60_001), true);
});

test("ProviderCircuitBreaker re-opens cooldown if half-open probe fails", () => {
    const breaker = new ProviderCircuitBreaker(3, 60_000);
    const t0 = 4_000_000;

    breaker.recordFailure("groq", t0);
    breaker.recordFailure("groq", t0);
    breaker.recordFailure("groq", t0);

    // Cooldown elapses -> half-open attempt allowed
    const probeTime = t0 + 60_000;
    assert.equal(breaker.canAttempt("groq", probeTime), true);

    // Probe fails -> re-opens for another 60s
    breaker.recordFailure("groq", probeTime);
    assert.equal(breaker.canAttempt("groq", probeTime + 1_000), false);
    assert.equal(breaker.getState("groq").open, true);
    assert.equal(breaker.getState("groq").openUntil, probeTime + 60_000);
});

test("ProviderCircuitBreaker reset clears all provider states and singleton is exported", () => {
    const breaker = new ProviderCircuitBreaker(3, 60_000);
    const t0 = 5_000_000;

    breaker.recordFailure("gemini", t0);
    breaker.recordFailure("gemini", t0);
    breaker.recordFailure("gemini", t0);
    assert.equal(breaker.getState("gemini").open, true);

    breaker.reset();
    assert.deepEqual(breaker.getState("gemini"), {
        open: false,
        failures: 0,
        openUntil: 0
    });
    assert.ok(aiCircuitBreaker instanceof ProviderCircuitBreaker);
});

// ==========================================
// 2. MODEL_REGISTRY Deprecation & Modernization Tests
// ==========================================

test("MODEL_REGISTRY contains zero deprecated gemini-2.5, 2.0, or 1.5 models", () => {
    const deprecatedPattern = /gemini-(?:2\.5|2\.0|1\.5)/i;

    for (const [taskType, candidates] of Object.entries(MODEL_REGISTRY)) {
        assert.ok(
            Array.isArray(candidates) && candidates.length > 0,
            `${taskType} should have at least one candidate`
        );
        for (const candidate of candidates) {
            assert.equal(
                deprecatedPattern.test(candidate.model),
                false,
                `Deprecated model "${candidate.model}" found in MODEL_REGISTRY.${taskType}`
            );
        }
    }
});

test("MODEL_REGISTRY wires modern 5-provider Gemini 4, Gemini 3.5, Cerebras, Groq, GitHub, and OpenRouter fallback chains", () => {
    assert.deepEqual(
        MODEL_REGISTRY.MAESTRO_FAST.map((c) => `${c.provider}:${c.model}`),
        [
            `cerebras:${process.env.CEREBRAS_MODEL || "llama-3.3-70b"}`,
            `gemini:${process.env.GEMINI_FAST_MODEL || "gemini-3.5-flash-lite"}`,
            `groq:${process.env.GROQ_CHAT_MODEL || "llama-3.3-70b-versatile"}`,
            "gemini:gemini-4-hydrogen",
            `github:${process.env.GITHUB_MODEL || "gpt-4o-mini"}`,
            `openrouter:${process.env.OPENROUTER_MODEL || "openrouter/free"}`
        ]
    );

    assert.deepEqual(
        MODEL_REGISTRY.CHAT_EGYPTIAN.map((c) => `${c.provider}:${c.model}`),
        [
            `cerebras:${process.env.CEREBRAS_MODEL || "llama-3.3-70b"}`,
            `gemini:${process.env.GEMINI_FAST_MODEL || "gemini-3.5-flash-lite"}`,
            `groq:${process.env.GROQ_CHAT_MODEL || "llama-3.3-70b-versatile"}`,
            "gemini:gemini-4-hydrogen",
            "groq:openai/gpt-oss-120b",
            `github:${process.env.GITHUB_MODEL || "gpt-4o-mini"}`,
            `openrouter:${process.env.OPENROUTER_MODEL || "openrouter/free"}`
        ]
    );

    assert.deepEqual(
        MODEL_REGISTRY.VISION_AND_SCHEDULE.map((c) => `${c.provider}:${c.model}`),
        [
            `gemini:${process.env.GEMINI_VISION_MODEL || "gemini-4-hydrogen"}`,
            "gemini:gemini-3.5-flash-lite"
        ]
    );

    assert.deepEqual(
        MODEL_REGISTRY.DEEP_ANALYSIS.map((c) => `${c.provider}:${c.model}`),
        [
            `gemini:${process.env.GEMINI_PRO_MODEL || "gemini-4-argon"}`,
            "gemini:gemini-4-hydrogen",
            `groq:${process.env.GROQ_CHAT_MODEL || "llama-3.3-70b-versatile"}`,
            `cerebras:${process.env.CEREBRAS_MODEL || "llama-3.3-70b"}`,
            `github:${process.env.GITHUB_MODEL || "gpt-4o-mini"}`,
            `openrouter:${process.env.OPENROUTER_MODEL || "openrouter/free"}`
        ]
    );

    assert.deepEqual(
        MODEL_REGISTRY.VOICE_TRANSCRIBE.map((c) => `${c.provider}:${c.model}`),
        [
            `groq:${process.env.GROQ_AUDIO_MODEL || "whisper-large-v3-turbo"}`,
            "gemini:gemini-3.5-transcribe",
            "gemini:gemini-4-hydrogen"
        ]
    );
});

// ==========================================
// 3. buildGeminiInteractionPayload Tests
// ==========================================

test("buildGeminiInteractionPayload omits deprecated sampling params and small max_output_tokens on gemini-4-hydrogen", () => {
    const candidate: ModelCandidate = { provider: "gemini", model: "gemini-4-hydrogen" };
    const payload = geminiMod.buildGeminiInteractionPayload(candidate, "ازيك يا دكتور", {
        systemInstruction: "You are Dr. Marko's assistant.",
        temperature: 0.5,
        maxTokens: 600
    });

    assert.equal(payload.model, "gemini-4-hydrogen");
    assert.equal(payload.input, "ازيك يا دكتور");
    assert.equal(payload.store, false);
    assert.equal(payload.system_instruction, "You are Dr. Marko's assistant.");

    // Must NEVER contain deprecated or unsupported Gemini 4 parameters
    assert.equal("temperature" in payload, false);
    assert.equal("top_p" in payload, false);
    assert.equal("top_k" in payload, false);
    assert.equal("thinking_budget" in payload, false);
    assert.equal("response_mime_type" in payload, false);

    assert.ok(payload.generation_config);
    assert.equal("temperature" in payload.generation_config, false);
    assert.equal("top_p" in payload.generation_config, false);
    assert.equal("top_k" in payload.generation_config, false);
    assert.equal("thinking_budget" in payload.generation_config, false);
    assert.equal("max_output_tokens" in payload.generation_config, false);
    assert.equal(payload.generation_config.thinking_level, "low");
});

test("buildGeminiInteractionPayload sets top-level response_format for JSON mode and blocks thinking_level minimal on Gemini 4", () => {
    const candidate: ModelCandidate = { provider: "gemini", model: "gemini-4-argon" };
    const payload = geminiMod.buildGeminiInteractionPayload(candidate, "Classify this message", {
        systemInstruction: "Return JSON only.",
        jsonMode: true,
        thinkingLevel: "minimal",
        temperature: 0.0
    });

    assert.deepEqual(payload.response_format, {
        type: "text",
        mime_type: "application/json"
    });
    assert.equal(payload.system_instruction, "Return JSON only.");
    assert.equal(payload.store, false);
    assert.notEqual(payload.generation_config?.thinking_level, "minimal");
    assert.equal(payload.generation_config?.thinking_level, "low");
    assert.equal("temperature" in (payload.generation_config || {}), false);
});

test("buildGeminiInteractionPayload preserves explicit thinking_level and store option", () => {
    const candidate: ModelCandidate = { provider: "gemini", model: "gemini-4-argon" };
    const payload = geminiMod.buildGeminiInteractionPayload(candidate, "Deep clinical analysis", {
        thinkingLevel: "medium",
        store: true
    });

    assert.equal(payload.store, true);
    assert.equal(payload.generation_config?.thinking_level, "medium");
    assert.equal("system_instruction" in payload, false);
    assert.equal("response_format" in payload, false);
});

test("buildGeminiInteractionPayload supports multimodal content array inputs without deprecated params", () => {
    const candidate: ModelCandidate = { provider: "gemini", model: "gemini-3.5-flash-lite" };
    const multimodalInput = [
        { type: "text", text: "Read this dental lab receipt" },
        { type: "image", data: "BASE64DATA", mime_type: "image/jpeg" }
    ];
    const payload = geminiMod.buildGeminiInteractionPayload(candidate, multimodalInput, {
        temperature: 0.2
    });

    assert.equal(payload.model, "gemini-3.5-flash-lite");
    assert.deepEqual(payload.input, multimodalInput);
    assert.equal(payload.store, false);
    assert.equal("temperature" in payload, false);
    assert.equal("temperature" in (payload.generation_config || {}), false);
});

// ==========================================
// 4. extractInteractionText Tests
// ==========================================

test("extractInteractionText returns output_text and strips think tags", () => {
    const result = geminiMod.extractInteractionText({
        output_text: "<think>hidden reasoning</think>تمام يا دكتور، سجلت المهمة!"
    });
    assert.equal(result, "تمام يا دكتور، سجلت المهمة!");
});

test("extractInteractionText falls back to steps model_output text parts and ignores thought steps", () => {
    const interaction = {
        output_text: null,
        steps: [
            {
                type: "thought",
                summary: [{ type: "text", text: "internal reasoning should not leak" }]
            },
            {
                type: "model_output",
                content: [
                    { type: "text", text: "<think>draft</think>أهلاً " },
                    { type: "text", text: "يا دكتور ماركو!" }
                ]
            }
        ]
    };
    assert.equal(geminiMod.extractInteractionText(interaction), "أهلاً يا دكتور ماركو!");
});

test("extractInteractionText falls back to legacy outputs array when output_text and steps are absent", () => {
    const interaction = {
        outputs: [
            { type: "text", text: "صرفت 250 جنيه" }
        ]
    };
    assert.equal(geminiMod.extractInteractionText(interaction), "صرفت 250 جنيه");
});

test("extractInteractionText safely handles null, undefined, and empty objects", () => {
    assert.equal(geminiMod.extractInteractionText(null), "");
    assert.equal(geminiMod.extractInteractionText(undefined), "");
    assert.equal(geminiMod.extractInteractionText({}), "");
    assert.equal(geminiMod.extractInteractionText({ output_text: "   ", steps: [] }), "");
});

// ==========================================
// 5. cleanJsonString & stripThinkingTags Tests
// ==========================================

test("cleanJsonString extracts clean JSON from fenced markdown and think blocks", () => {
    const raw = `<think>Need to classify as EXPENSE</think>
Here is the JSON result:
\`\`\`json
{
  "intent": "EXPENSE",
  "amount": 250
}
\`\`\`
Done!`;

    const cleaned = geminiMod.cleanJsonString(raw);
    assert.deepEqual(JSON.parse(cleaned), {
        intent: "EXPENSE",
        amount: 250
    });
});

test("stripThinkingTags removes nested think tags cleanly", () => {
    assert.equal(
        geminiMod.stripThinkingTags("<think>step 1\nstep 2</think> جاهز يا دكتور"),
        "جاهز يا دكتور"
    );
});
