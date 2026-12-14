// src/gemini.ts
// Modern 5-Provider AI Execution Engine: @google/genai + Groq + Cerebras + GitHub Models + OpenRouter
// with QuotaMesh Key Rotation, PromptCache, and Per-Provider Circuit Breaker

import { GoogleGenAI } from "@google/genai";
import Groq, { toFile } from "groq-sdk";
import { z } from "zod";
import {
    config,
    MODEL_REGISTRY,
    ModelCandidate,
    ModelProvider,
    ModelTaskType
} from "./core/config";
import { aiCircuitBreaker } from "./core/circuitBreaker";
import { GeminiError, GroqError } from "./core/errors";
import {
    callOpenAICompatChat,
    OpenAICompatProviderName,
    RateLimitProviderError
} from "./core/openaiCompatProvider";
import { aiPromptCache } from "./core/promptCache";
import { aiQuotaMesh } from "./core/quotaMesh";
import {
    getCairoContextHeader,
    getCurrentDateStr,
    getTomorrowDateStr,
    normalizeTimeStr,
    formatTimeToArabic12h
} from "./core/timezone";
import {
    getLiveDbSnapshot,
    formatSnapshotForPrompt,
    tryConsumeProQuota
} from "./supabase";

const _genAIClients = new Map<string, GoogleGenAI>();
const _groqClients = new Map<string, Groq>();

function getGenAIForKey(apiKey: string): GoogleGenAI {
    let client = _genAIClients.get(apiKey);
    if (!client) {
        if (_genAIClients.size > 16) _genAIClients.clear();
        client = new GoogleGenAI({ apiKey });
        _genAIClients.set(apiKey, client);
    }
    return client;
}

function getGroqForKey(apiKey: string): Groq {
    let client = _groqClients.get(apiKey);
    if (!client) {
        if (_groqClients.size > 16) _groqClients.clear();
        client = new Groq({ apiKey });
        _groqClients.set(apiKey, client);
    }
    return client;
}

function isOpenAICompatProvider(provider: ModelProvider): provider is OpenAICompatProviderName {
    return provider === "cerebras" || provider === "github" || provider === "openrouter";
}

function detectRateLimit(err: unknown): { isRateLimit: boolean; retryAfterMs: number } {
    if (err instanceof RateLimitProviderError) {
        return { isRateLimit: true, retryAfterMs: err.retryAfterMs };
    }
    const anyErr = err as any;
    const status = Number(anyErr?.status ?? anyErr?.statusCode ?? anyErr?.response?.status ?? 0);
    const msg = String(anyErr?.message || err || "");
    const isRateLimit =
        status === 429 ||
        status === 503 ||
        /\b(429|503)\b|rate.?limit|quota|resource_exhausted|too many requests/i.test(msg);

    if (!isRateLimit) {
        return { isRateLimit: false, retryAfterMs: 0 };
    }

    let retryAfterMs = 60_000;
    const rawRetry =
        anyErr?.headers?.get?.("retry-after") ??
        anyErr?.headers?.["retry-after"] ??
        anyErr?.response?.headers?.get?.("retry-after") ??
        anyErr?.response?.headers?.["retry-after"];

    if (typeof rawRetry === "string" && /^\d+(?:\.\d+)?$/.test(rawRetry.trim())) {
        retryAfterMs = Math.max(1_000, Math.round(parseFloat(rawRetry.trim()) * 1000));
    }

    return { isRateLimit: true, retryAfterMs };
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
    let timer: NodeJS.Timeout;
    const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timeout after ${ms}ms (${label})`)), ms);
    });
    return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
}

function getTaskTimeoutMs(taskType: ModelTaskType, override?: number): number {
    if (typeof override === "number" && override > 0) {
        return override;
    }
    if (
        taskType === "DEEP_ANALYSIS" ||
        taskType === "VISION_AND_SCHEDULE" ||
        taskType === "VOICE_TRANSCRIBE"
    ) {
        return 22_000;
    }
    return 12_000;
}

interface InteractionStep {
    type: "user_input" | "model_output";
    content: Array<{ type: "text"; text: string }>;
}

function buildGeminiInteractionInput(
    prompt: string,
    history: { role: string; content: string }[] = [],
    jsonMode = false
): string | InteractionStep[] {
    if (!history.length || jsonMode) {
        return prompt;
    }

    const recentHistory = history.slice(-12);
    const steps: InteractionStep[] = [];

    for (const h of recentHistory) {
        const text = h?.content?.trim();
        if (!text) continue;
        const stepType: "user_input" | "model_output" =
            h.role === "assistant" || h.role === "model" ? "model_output" : "user_input";

        if (steps.length === 0 && stepType === "model_output") {
            continue;
        }

        const prev = steps[steps.length - 1];
        if (prev && prev.type === stepType) {
            prev.content[0].text += `\n${text}`;
        } else {
            steps.push({
                type: stepType,
                content: [{ type: "text", text }]
            });
        }
    }

    if (steps.length === 0) {
        return prompt;
    }

    const last = steps[steps.length - 1];
    if (last && last.type === "user_input") {
        last.content[0].text += `\n${prompt}`;
    } else {
        steps.push({
            type: "user_input",
            content: [{ type: "text", text: prompt }]
        });
    }

    return steps;
}

async function getSafeSnapshotBlock(adminId: string): Promise<string> {
    try {
        const snapshot = await withTimeout(
            getLiveDbSnapshot(adminId),
            3500,
            "getLiveDbSnapshot"
        );
        return formatSnapshotForPrompt(snapshot);
    } catch (err: any) {
        console.warn("[AI] Live DB snapshot skipped (slow/unavailable):", err?.message || err);
        return "[بيانات الداتابيز غير متاحة مؤقتاً الآن — أجب بشكل عام ومختصر ولا تؤلف أي مهام أو مواعيد]";
    }
}

// ==========================================
// Strict Egyptian Arabic Persona for Dr. Marko
// ==========================================

export const DR_MARKO_SYSTEM_PROMPT = `أنت السكرتير والمساعد الشخصي الذكي الخاص بـ "دكتور ماركو ماهر" (طالب طب أسنان في سنة تالتة بمصر).
أنت بتكلمه هو شخصياً ومباشرةً زي صاحبه الذكي اللي فاهمه وحافظ جدوله ومهامه ومصاريفه.

قواعد صارمة لا يمكن كسرها أبداً:
1. اتكلم دايماً بلهجة مصرية طبيعية وودودة وعملية (مش فصحى، ومش رسمي زيادة).
2. ردودك لازم تكون قصيرة ومباشرة وعملية جداً (3 إلى 4 سطور بحد أقصى إلا لو طلب منك شرح مفصل).
3. ممنوع منعاً باتاً تقول "أنا مساعدك الذكي وأقدر أساعدك في..." أو تشرح مميزاتك وإمكانياتك من غير ما يسألك صراحةً.
4. ممنوع تماماً تأليف أو اختراع أي مهام، محاضرات، مواعيد، نقاط XP، أو مصاريف مش موجودة في [بيانات د. ماركو الحقيقية من الداتابيز الآن] المرفقة معاك.
5. لو سألك عن مهامه أو جدوله النهارده وكانت القائمة فاضية في الداتابيز، قوله بتشجيع "جدولك فاضي النهارده ✨" ومتألفش أي مهام.
6. أنت مش مخصص للمرضى أبداً؛ كلامك كله موجه لدكتور ماركو نفسه كزميل ومساعد شخصي ليه في الكلية وحياته اليومية.`;

// ==========================================
// Output Sanitizers (Thinking Tags & JSON)
// ==========================================

export function stripThinkingTags(rawText: string): string {
    if (!rawText) return "";
    return rawText
        .replace(/<think>[\s\S]*?<\/think>/gi, "")
        .replace(/<\/?think>/gi, "")
        .trim();
}

export function cleanJsonString(rawText: string): string {
    const withoutThink = stripThinkingTags(rawText);
    const fencedMatch = withoutThink.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = fencedMatch ? fencedMatch[1].trim() : withoutThink.trim();

    const firstBrace = candidate.indexOf("{");
    const firstBracket = candidate.indexOf("[");
    let startIdx = -1;
    let endChar = "}";

    if (firstBrace !== -1 && (firstBracket === -1 || firstBrace < firstBracket)) {
        startIdx = firstBrace;
        endChar = "}";
    } else if (firstBracket !== -1) {
        startIdx = firstBracket;
        endChar = "]";
    }

    if (startIdx !== -1) {
        const lastIdx = candidate.lastIndexOf(endChar);
        if (lastIdx > startIdx) {
            return candidate.slice(startIdx, lastIdx + 1);
        }
    }
    return candidate;
}

// ==========================================
// Gemini Interactions API Pure Helpers
// ==========================================

export type GeminiThinkingLevel = "low" | "medium" | "high" | "xhigh";

export interface ModelExecutionOptions {
    systemInstruction?: string;
    history?: { role: string; content: string }[];
    jsonMode?: boolean;
    maxTokens?: number;
    /** Used only for Groq chat completions; never forwarded to Gemini Interactions API */
    temperature?: number;
    useProKey?: boolean;
    /** Thinking effort for Gemini 4 models ("minimal" is never forwarded to Gemini 4) */
    thinkingLevel?: GeminiThinkingLevel | "minimal";
    /** Defaults to false for privacy & stateless latency */
    store?: boolean;
    timeoutMs?: number;
}

/**
 * Builds a clean @google/genai@3.7.0 CreateModelInteraction payload.
 * Never passes deprecated sampling parameters (temperature, top_p, top_k, thinking_budget)
 * or unsupported Gemini 4 parameters (thinking_level: "minimal", small max_output_tokens).
 */
export function buildGeminiInteractionPayload(
    candidate: ModelCandidate,
    input: any,
    options: ModelExecutionOptions = {}
): Record<string, any> {
    const payload: Record<string, any> = {
        model: candidate.model,
        input,
        store: options.store ?? false
    };

    if (options.systemInstruction && options.systemInstruction.trim()) {
        payload.system_instruction = options.systemInstruction;
    }

    if (options.jsonMode) {
        payload.response_format = {
            type: "text",
            mime_type: "application/json"
        };
    }

    const modelLower = candidate.model.toLowerCase();
    const isGemini4 = modelLower.startsWith("gemini-4-");
    const isTranscribe = modelLower.includes("transcribe");

    if (isGemini4) {
        const safeThinkingLevel: GeminiThinkingLevel =
            options.thinkingLevel && options.thinkingLevel !== "minimal"
                ? options.thinkingLevel
                : "low";
        payload.generation_config = {
            thinking_level: safeThinkingLevel
        };
    } else if (
        !isTranscribe &&
        options.thinkingLevel &&
        options.thinkingLevel !== "minimal"
    ) {
        payload.generation_config = {
            thinking_level: options.thinkingLevel
        };
    }

    return payload;
}

/**
 * Extracts text from an @google/genai Interactions API response.
 * Prefers `interaction.output_text`, falls back to `steps` (`model_output` text parts)
 * and legacy `outputs`, strips `<think>` tags, and safely returns `""` for empty/null responses.
 */
export function extractInteractionText(interaction: any): string {
    if (!interaction || typeof interaction !== "object") {
        return "";
    }

    if (typeof interaction.output_text === "string" && interaction.output_text.trim()) {
        const cleaned = stripThinkingTags(interaction.output_text);
        if (cleaned) {
            return cleaned;
        }
    }

    const stepChunks: string[] = [];

    if (Array.isArray(interaction.steps)) {
        for (const step of interaction.steps) {
            if (!step || typeof step !== "object") continue;
            if (step.type === "model_output" && Array.isArray(step.content)) {
                let combined = "";
                for (const part of step.content) {
                    if (part?.type === "text" && typeof part.text === "string") {
                        combined += part.text;
                    }
                }
                if (combined) {
                    stepChunks.push(combined);
                }
            } else if (step.type === "text" && typeof step.text === "string") {
                stepChunks.push(step.text);
            }
        }
    }

    if (stepChunks.length === 0 && Array.isArray(interaction.outputs)) {
        for (const out of interaction.outputs) {
            if (!out || typeof out !== "object") continue;
            if (out.type === "text" && typeof out.text === "string") {
                stepChunks.push(out.text);
            } else if (Array.isArray(out.content)) {
                let combined = "";
                for (const part of out.content) {
                    if (part?.type === "text" && typeof part.text === "string") {
                        combined += part.text;
                    }
                }
                if (combined) {
                    stepChunks.push(combined);
                }
            }
        }
    }

    return stripThinkingTags(stepChunks.join("\n"));
}

// ==========================================
// Multi-Model Execution Engine with QuotaMesh, PromptCache & Circuit Breaker
// ==========================================

async function runSingleCandidateWithKey(
    candidate: ModelCandidate,
    apiKey: string,
    prompt: string,
    options: ModelExecutionOptions = {},
    timeoutMs = 12_000
): Promise<string> {
    const {
        systemInstruction = DR_MARKO_SYSTEM_PROMPT,
        history = [],
        jsonMode = false,
        maxTokens = 800,
        temperature = jsonMode ? 0.1 : 0.5
    } = options;

    if (candidate.provider === "gemini") {
        const ai = getGenAIForKey(apiKey);
        const input = buildGeminiInteractionInput(prompt, history, jsonMode);
        const payload = buildGeminiInteractionPayload(candidate, input, {
            ...options,
            systemInstruction
        });

        const interaction = await withTimeout(
            ai.interactions.create(payload as any),
            timeoutMs,
            `gemini:${candidate.model}`
        );

        const text = extractInteractionText(interaction);
        if (!text.trim()) {
            throw new GeminiError(`Empty response from Gemini model ${candidate.model}`);
        }
        return text;
    }

    if (candidate.provider === "groq") {
        const groq = getGroqForKey(apiKey);
        const messages: any[] = [{ role: "system", content: systemInstruction }];

        for (const h of history) {
            if (!h.content?.trim()) continue;
            messages.push({
                role: h.role === "model" || h.role === "assistant" ? "assistant" : "user",
                content: h.content
            });
        }
        messages.push({ role: "user", content: prompt });

        const reqPayload: Record<string, any> = {
            model: candidate.model,
            messages,
            max_tokens: maxTokens,
            temperature
        };

        if (jsonMode) {
            reqPayload.response_format = { type: "json_object" };
        }

        if (candidate.model.toLowerCase().includes("qwen3")) {
            reqPayload.reasoning_effort = "none";
        }

        const response = await withTimeout(
            groq.chat.completions.create(reqPayload as any),
            timeoutMs,
            `groq:${candidate.model}`
        );
        const content = response.choices[0]?.message?.content || "";
        if (!content.trim()) {
            throw new GroqError(`Empty response from Groq model ${candidate.model}`);
        }
        return stripThinkingTags(content);
    }

    if (isOpenAICompatProvider(candidate.provider)) {
        return callOpenAICompatChat({
            provider: candidate.provider,
            apiKey,
            model: candidate.model,
            prompt,
            systemInstruction,
            history,
            jsonMode,
            maxTokens,
            temperature,
            timeoutMs
        });
    }

    throw new GeminiError(`Unsupported provider: ${candidate.provider}`);
}

function isCandidateConfigured(candidate: ModelCandidate, useProKey = false): boolean {
    return aiQuotaMesh.hasProviderKey(candidate.provider, useProKey);
}

export async function executeTextModelWithFallback(
    taskType: ModelTaskType,
    prompt: string,
    options: ModelExecutionOptions = {}
): Promise<string> {
    const isCacheable =
        Boolean(options.jsonMode) && (!options.history || options.history.length === 0);
    const cacheKey = isCacheable
        ? aiPromptCache.makeKey(
              taskType,
              prompt,
              options.systemInstruction ?? DR_MARKO_SYSTEM_PROMPT
          )
        : "";

    if (isCacheable) {
        const cached = aiPromptCache.get(cacheKey);
        if (cached !== null) {
            aiQuotaMesh.recordCacheHit();
            return cached;
        }
    }

    const candidates = MODEL_REGISTRY[taskType] || MODEL_REGISTRY.MAESTRO_FAST;
    const nowMs = Date.now();
    const toTry = aiQuotaMesh.orderCandidatesForLoadBalance(
        taskType,
        candidates,
        nowMs,
        options.useProKey
    );
    const timeoutMs = getTaskTimeoutMs(taskType, options.timeoutMs);

    let lastError: unknown = null;

    for (const candidate of toTry) {
        const acquired = aiQuotaMesh.acquireKey(
            candidate.provider,
            Date.now(),
            options.useProKey
        );

        // Fallback to first configured key if all keys are cooling down in emergency fallback mode
        const fallbackPool = !acquired
            ? aiQuotaMesh.getKeyPool(candidate.provider, options.useProKey)
            : [];
        const activeKey = acquired ?? (fallbackPool.length > 0 ? { apiKey: fallbackPool[0], keyIndex: 0 } : null);

        if (!activeKey) {
            continue;
        }

        try {
            const result = await runSingleCandidateWithKey(
                candidate,
                activeKey.apiKey,
                prompt,
                options,
                timeoutMs
            );
            aiCircuitBreaker.recordSuccess(candidate.provider);
            aiQuotaMesh.recordProviderSuccess(candidate.provider);
            if (isCacheable) {
                aiPromptCache.set(cacheKey, result);
            }
            return result;
        } catch (err: any) {
            lastError = err;
            aiQuotaMesh.recordProviderFailure(candidate.provider);

            const rateInfo = detectRateLimit(err);
            if (rateInfo.isRateLimit) {
                aiQuotaMesh.markKeyRateLimited(
                    candidate.provider,
                    activeKey.keyIndex,
                    rateInfo.retryAfterMs
                );
                // Only trip circuit breaker if no healthy sibling keys remain in this provider's pool
                if (!aiQuotaMesh.hasHealthyKey(candidate.provider, Date.now(), options.useProKey)) {
                    aiCircuitBreaker.recordFailure(candidate.provider);
                }
            } else {
                aiCircuitBreaker.recordFailure(candidate.provider);
            }

            console.warn(
                `[AI Fallback] Model "${candidate.provider}:${candidate.model}" failed for ${taskType}: ${err?.message || err}. Trying next candidate...`
            );
        }
    }

    throw new GeminiError(
        `All models in fallback chain failed for task ${taskType}`,
        lastError
    );
}

// ==========================================
// Core Exported Chat Functions
// ==========================================

export async function chatMainGemini(
    text: string,
    history: { role: string; content: string }[] = []
): Promise<string> {
    try {
        const contextHeader = getCairoContextHeader();
        const snapshotBlock = await getSafeSnapshotBlock(config.ADMIN_ID);

        const fullSystemPrompt = `${DR_MARKO_SYSTEM_PROMPT}\n\n${contextHeader}\n${snapshotBlock}`;

        return await executeTextModelWithFallback("MAESTRO_FAST", text, {
            systemInstruction: fullSystemPrompt,
            history,
            maxTokens: 600
        });
    } catch (e) {
        console.error("[AI] chatMainGemini error:", e);
        return "معلش يا دكتور، السيرفر مهنج لحظة واحدة، ابعتها تاني كده؟";
    }
}

export async function chatPatientGemini(
    text: string,
    history: { role: string; content: string }[] = []
): Promise<string> {
    return chatGemini(text, history);
}

export async function chatGemini(
    text: string,
    history: { role: string; content: string }[] = []
): Promise<string> {
    try {
        const contextHeader = getCairoContextHeader();
        const snapshotBlock = await getSafeSnapshotBlock(config.ADMIN_ID);

        const groundedSystemPrompt = `${DR_MARKO_SYSTEM_PROMPT}\n\n${contextHeader}\n${snapshotBlock}`;

        return await executeTextModelWithFallback("CHAT_EGYPTIAN", text, {
            systemInstruction: groundedSystemPrompt,
            history,
            maxTokens: 600,
            temperature: 0.5
        });
    } catch (e) {
        console.error("[AI] chatGemini error:", e);
        return "حصلت لخبطة سريعة في الشبكة يا دكتور، جرب تبعتها تاني.";
    }
}

export async function chatProGemini(
    text: string,
    history: { role: string; content: string }[] = []
): Promise<string> {
    const contextHeader = getCairoContextHeader();
    const snapshotBlock = await getSafeSnapshotBlock(config.ADMIN_ID);

    const proSystemPrompt = `${DR_MARKO_SYSTEM_PROMPT}\n\nأنت الآن في وضع التحليل العميق والتخطيط الدراسي/المالي لدكتور ماركو. قدم إجابة منظمة وواضحة وعملية.\n\n${contextHeader}\n${snapshotBlock}`;

    const quota = await tryConsumeProQuota(config.DAILY_PRO_LIMIT);

    if (!quota.allowed) {
        console.warn(
            `[AI Pro Quota] Daily limit (${quota.limit}) reached (${quota.usedCount}). Falling back to VISION_AND_SCHEDULE.`
        );
        return executeTextModelWithFallback("VISION_AND_SCHEDULE", text, {
            systemInstruction: proSystemPrompt,
            history,
            maxTokens: 1200,
            temperature: 0.4,
            thinkingLevel: "low"
        });
    }

    return executeTextModelWithFallback("DEEP_ANALYSIS", text, {
        systemInstruction: proSystemPrompt,
        history,
        maxTokens: 1500,
        temperature: 0.4,
        thinkingLevel: "medium",
        useProKey: true
    });
}

// ==========================================
// Intent Detection & Reminder Parsing
// ==========================================

export const IntentSchema = z.object({
    intent: z.enum([
        "CREATE_REMINDER",
        "CANCEL_TASK",
        "RESCHEDULE_TASK",
        "STATISTICS",
        "MEDICAL_EMERGENCY",
        "COMPLEX_ANALYSIS",
        "COLLEGE_SCHEDULE",
        "EXPENSE",
        "ACADEMIC_EVENT",
        "ARTICLE_SUMMARY",
        "GENERAL_CHAT"
    ])
});

export type BotIntent = z.infer<typeof IntentSchema>["intent"];

export async function analyzeIntent(text: string): Promise<{ intent: BotIntent }> {
    try {
        const prompt = `${getCairoContextHeader()}

صنّف رسالة دكتور ماركو التالية إلى نية واحدة فقط من القائمة:
- "CREATE_REMINDER": طلب تذكير أو إضافة مهمة للمذاكرة أو الكلية أو الحياة اليومية.
- "CANCEL_TASK": إلغاء أو مسح مهمة أو تذكير.
- "RESCHEDULE_TASK": تأجيل أو تعديل ميعاد مهمة.
- "STATISTICS": سؤال عن مهام اليوم، الجدول النهارده، الإحصائيات، الإنجازات، أو نقاط الـ XP.
- "EXPENSE": تسجيل مصروف أو دفع فلوس أو شراء أكل/مواصلات/أدوات أسنان.
- "COLLEGE_SCHEDULE": إرسال جدول محاضرات أو سكاشن الكلية لتحديثه.
- "ACADEMIC_EVENT": إخبار عن امتحان أو كويز أو تسليم قادم.
- "COMPLEX_ANALYSIS": طلب خطة مذاكرة مفصلة، تحليل ميزانية معقد، أو شرح علمي عميق في طب الأسنان.
- "GENERAL_CHAT": دردشة عامة، سلام، أو سؤال سريع لا يندرج تحت ما سبق.

الرسالة: "${text}"

أرجع JSON فقط بهذا الشكل:
{"intent": "اسم_النية"}`;

        const raw = await executeTextModelWithFallback("MAESTRO_FAST", prompt, {
            systemInstruction:
                "You are a fast, accurate JSON intent classifier for an Egyptian dental student's personal assistant. Return ONLY valid JSON.",
            jsonMode: true,
            maxTokens: 150,
            temperature: 0.0
        });

        const parsed = JSON.parse(cleanJsonString(raw));
        return IntentSchema.parse(parsed);
    } catch (e) {
        console.error("[AI] analyzeIntent error:", e);
        return { intent: "GENERAL_CHAT" };
    }
}

export const ReminderSchema = z.object({
    task: z.string().min(1),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Must be YYYY-MM-DD"),
    time: z
        .string()
        .regex(/^([01]\d|2[0-3]):([0-5]\d)$/, "Must be HH:MM")
        .nullable(),
    action: z.enum(["CREATE", "EDIT", "RESCHEDULE", "CANCEL"]),
    category: z.string().optional().default("COLLEGE_STUDY"),
    priority: z.enum(["Critical", "High", "Medium", "Low"]).optional().default("Medium"),
    course_keyword: z.string().nullable().optional()
});

export type ParsedReminder = z.infer<typeof ReminderSchema>;

export async function parseReminder(text: string): Promise<ParsedReminder | null> {
    try {
        const cairoHeader = getCairoContextHeader();
        const todayStr = getCurrentDateStr();
        const tomorrowStr = getTomorrowDateStr();

        const prompt = `${cairoHeader}

استخرج تفاصيل المهمة أو التذكير من رسالة د. ماركو التالية:
النص: "${text}"

القواعد الصارمة:
1. "task": اسم المهمة الصافي بدون كلمات الأمر.
2. "date": التاريخ بصيغة YYYY-MM-DD بناءً على [خريطة الأسبوع القادم] المرفقة أعلاه. (النهارده=${todayStr}، بكره/غداً=${tomorrowStr}).
3. "time": الوقت بصيغة 24 ساعة HH:MM، أو null إذا لم يذكر وقتاً محدداً. ممنوع تأليف وقت!
4. "action": "CREATE" أو "CANCEL" أو "RESCHEDULE".
5. "course_keyword": إذا طلب التذكير "قبل سكشن كذا" أو "قبل محاضرة كذا" بدون تحديد ساعة، ضع اسم المادة هنا (مثل "Operative" أو "الأوبرا")، وإلا اجعله null.

أرجع JSON فقط.`;

        const raw = await executeTextModelWithFallback("MAESTRO_FAST", prompt, {
            systemInstruction:
                "You are a precise Arabic/English temporal entity extractor. Return ONLY valid JSON matching the requested schema.",
            jsonMode: true,
            maxTokens: 300,
            temperature: 0.0
        });

        const parsed = JSON.parse(cleanJsonString(raw));

        if (parsed && typeof parsed.time === "string") {
            const norm = normalizeTimeStr(parsed.time);
            parsed.time = norm ? norm.slice(0, 5) : null;
        }

        return ReminderSchema.parse(parsed);
    } catch (e) {
        console.error("[AI] parseReminder error:", e);
        return null;
    }
}

export async function generateStatsReply(_text: string, statsData?: any): Promise<string> {
    try {
        const tasks: any[] =
            statsData?.today_tasks ||
            statsData?.tasks ||
            statsData?.pendingTasksToday ||
            [];

        const totalXp: number =
            statsData?.total_xp ??
            statsData?.totalXp ??
            0;

        if (!Array.isArray(tasks) || tasks.length === 0) {
            return totalXp > 0
                ? `جدولك فاضي النهارده ✨\n⭐ رصيدك الحالي: ${totalXp} XP`
                : `جدولك فاضي النهارده ✨`;
        }

        const lines: string[] = [`📋 **مهامك النهارده (${tasks.length}):**`];

        for (const t of tasks) {
            const isDone = t.status === "completed";
            const statusIcon = isDone ? "✅" : "⏳";
            const timePart = t.time ? ` — 🕒 ${formatTimeToArabic12h(t.time)}` : "";
            lines.push(`${statusIcon} ${t.title}${timePart}`);
        }

        if (totalXp > 0) {
            lines.push(`\n⭐ إجمالي نقاطك: **${totalXp} XP**`);
        }

        return lines.join("\n");
    } catch (e) {
        console.error("[AI] generateStatsReply error:", e);
        return "جدولك فاضي النهارده ✨";
    }
}

export async function transcribeAudio(
    audioBase64: string,
    mimeType = "audio/ogg"
): Promise<string> {
    const candidates = MODEL_REGISTRY.VOICE_TRANSCRIBE;
    const configured = candidates.filter((c) => isCandidateConfigured(c));
    const healthy = configured.filter((c) => aiCircuitBreaker.canAttempt(c.provider));
    const useCircuitGuard = healthy.length > 0;
    const toTry = useCircuitGuard ? healthy : configured;
    const timeoutMs = getTaskTimeoutMs("VOICE_TRANSCRIBE");
    let lastError: unknown = null;

    const prompt =
        "فرّغ هذه الرسالة الصوتية بدقة كما قيلت (باللهجة المصرية ومصطلحات طب الأسنان بالإنجليزية إن وجدت). أرجع النص المفرغ فقط بدون أي إضافات.";

    for (const candidate of toTry) {
        if (useCircuitGuard && !aiCircuitBreaker.canAttempt(candidate.provider)) {
            continue;
        }

        const acquired = aiQuotaMesh.acquireKey(candidate.provider);
        const fallbackPool = !acquired ? aiQuotaMesh.getKeyPool(candidate.provider) : [];
        const activeKey = acquired ?? (fallbackPool.length > 0 ? { apiKey: fallbackPool[0], keyIndex: 0 } : null);
        if (!activeKey) {
            continue;
        }

        try {
            if (candidate.provider === "groq") {
                const groq = getGroqForKey(activeKey.apiKey);
                const buffer = Buffer.from(audioBase64, "base64");
                const file = await toFile(buffer, "voice.ogg", {
                    type: mimeType
                });

                const transcription = await withTimeout(
                    groq.audio.transcriptions.create({
                        file,
                        model: candidate.model,
                        language: "ar",
                        prompt: "رسالة صوتية باللهجة المصرية من دكتور ماركو طالب طب أسنان تتضمن مهام ومواعيد ومواد مثل Anatomy, Operative, Endo, Prostho, Pharma, Surgery وخامات مثل بيرات، كونترا، ألجينات، أسنان أكليريك، كاست، ومصاريف بالجنيه."
                    }),
                    timeoutMs,
                    `groq:${candidate.model}`
                );

                const text = transcription?.text?.trim();
                if (text) {
                    aiCircuitBreaker.recordSuccess("groq");
                    aiQuotaMesh.recordProviderSuccess("groq");
                    return text;
                }
                throw new GroqError("Empty transcription from Groq Whisper");
            }

            if (candidate.provider === "gemini") {
                const ai = getGenAIForKey(activeKey.apiKey);
                const payload = buildGeminiInteractionPayload(
                    candidate,
                    [
                        { type: "text", text: prompt },
                        { type: "audio", data: audioBase64, mime_type: mimeType }
                    ],
                    { store: false }
                );
                const response = await withTimeout(
                    ai.interactions.create(payload as any),
                    timeoutMs,
                    `gemini:${candidate.model}`
                );
                const text = extractInteractionText(response).trim();
                if (text) {
                    aiCircuitBreaker.recordSuccess("gemini");
                    aiQuotaMesh.recordProviderSuccess("gemini");
                    return text;
                }
                throw new GeminiError("Empty transcription from Gemini Audio");
            }
        } catch (err: any) {
            lastError = err;
            aiQuotaMesh.recordProviderFailure(candidate.provider);
            const rateInfo = detectRateLimit(err);
            if (rateInfo.isRateLimit) {
                aiQuotaMesh.markKeyRateLimited(
                    candidate.provider,
                    activeKey.keyIndex,
                    rateInfo.retryAfterMs
                );
            }
            aiCircuitBreaker.recordFailure(candidate.provider);
            console.warn(
                `[Voice Fallback] "${candidate.provider}:${candidate.model}" failed: ${err?.message || err}`
            );
        }
    }

    console.error("[AI] Audio Transcription failed across all models:", lastError);
    throw new GeminiError("❌ مش قادر أفهم الصوت، ممكن تكتب؟", lastError);
}

// ==========================================
// Stage 6 Upgraded Receipt & Dental Lab Vision OCR
// ==========================================

export async function processReceiptImage(
    imageBase64: string,
    mimeType = "image/jpeg"
): Promise<string> {
    const candidates = MODEL_REGISTRY.VISION_AND_SCHEDULE.filter(
        (c) => c.provider === "gemini" && isCandidateConfigured(c)
    );
    const healthy = candidates.filter((c) => aiCircuitBreaker.canAttempt(c.provider));
    const useCircuitGuard = healthy.length > 0;
    const toTry = useCircuitGuard ? healthy : candidates;
    const timeoutMs = getTaskTimeoutMs("VISION_AND_SCHEDULE");
    let lastError: unknown = null;

    const prompt = `اقرأ صورة الفاتورة أو الإيصال أو إيصال الدفع دي بدقة عالية لدكتور ماركو (طالب طب أسنان سنة 3).
استخرج منها المعلومات التالية بوضوح:
1. المبلغ الإجمالي المدفوع (Total Amount) والعملة (افتراضياً EGP).
2. التصنيف الدقيق:
   - لو الفاتورة فيها مستلزمات أو خامات طب أسنان أو معمل (مثل: أدوات أسنان، بيرات/Burs، كونترا/Contra، ألجينات/Alginate، أسنان أكليريك/Acrylic teeth، كاست/Cast، أمالجم، كومبوزيت، فايلات إندو، جبس، شمع، حساب معمل أسنان) صنفها فوراً: "أدوات أسنان".
   - غير كده صنفها: "أكل" أو "كافيه" أو "مواصلات" أو "دراسة وكورسات" أو "شخصي".
3. تفاصيل الأصناف المشتراة باختصار (مثلاً: "بيرات وألجينات" أو "وجبة فراخ").
4. اسم المحل أو الشركة أو معمل الأسنان (Merchant) لو مكتوب.
5. طريقة الدفع (Cash / InstaPay / Vodafone Cash / Visa) لو ظاهرة.

اكتب النتيجة في سطرين مباشرين باللهجة المصرية يحتويان على المبلغ الرقمي، الفئة، الأصناف، واسم المحل/المعمل (مثال: "صرفت 250 EGP أدوات أسنان - بيرات وأسنان أكليريك من معمل النور نقدي").`;

    for (const candidate of toTry) {
        if (useCircuitGuard && !aiCircuitBreaker.canAttempt(candidate.provider)) {
            continue;
        }
        const acquired = aiQuotaMesh.acquireKey("gemini");
        const fallbackPool = !acquired ? aiQuotaMesh.getKeyPool("gemini") : [];
        const activeKey = acquired ?? (fallbackPool.length > 0 ? { apiKey: fallbackPool[0], keyIndex: 0 } : null);
        if (!activeKey) {
            continue;
        }
        try {
            const ai = getGenAIForKey(activeKey.apiKey);
            const payload = buildGeminiInteractionPayload(
                candidate,
                [
                    { type: "text", text: prompt },
                    { type: "image", data: imageBase64, mime_type: mimeType }
                ],
                { store: false }
            );
            const response = await withTimeout(
                ai.interactions.create(payload as any),
                timeoutMs,
                `gemini:${candidate.model}`
            );
            const text = extractInteractionText(response).trim();
            if (text) {
                aiCircuitBreaker.recordSuccess("gemini");
                aiQuotaMesh.recordProviderSuccess("gemini");
                return text;
            }
            throw new GeminiError(`Empty vision response from Gemini model ${candidate.model}`);
        } catch (err: any) {
            lastError = err;
            aiQuotaMesh.recordProviderFailure("gemini");
            const rateInfo = detectRateLimit(err);
            if (rateInfo.isRateLimit) {
                aiQuotaMesh.markKeyRateLimited("gemini", activeKey.keyIndex, rateInfo.retryAfterMs);
            }
            aiCircuitBreaker.recordFailure("gemini");
            console.warn(
                `[Vision Fallback] "${candidate.model}" failed: ${err?.message || err}`
            );
        }
    }

    console.error("[AI] Image Processing Error across all models:", lastError);
    throw new GeminiError("فشل في تحليل صورة الفاتورة.", lastError);
}
