// src/core/openaiCompatProvider.ts
// Zero-dependency OpenAI-compatible Chat Completions adapter for Cerebras, GitHub Models, and OpenRouter

export type OpenAICompatProviderName = "cerebras" | "github" | "openrouter";

export interface OpenAICompatRequest {
    provider: OpenAICompatProviderName;
    apiKey: string;
    model: string;
    prompt: string;
    systemInstruction?: string;
    history?: Array<{ role: string; content: string }>;
    jsonMode?: boolean;
    maxTokens?: number;
    temperature?: number;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
}

const PROVIDER_ENDPOINTS: Record<OpenAICompatProviderName, string> = {
    cerebras: "https://api.cerebras.ai/v1/chat/completions",
    github: "https://models.inference.ai.azure.com/chat/completions",
    openrouter: "https://openrouter.ai/api/v1/chat/completions"
};

const DEFAULT_RETRY_AFTER_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 12_000;

export class RateLimitProviderError extends Error {
    public readonly provider: string;
    public readonly status: number;
    public readonly retryAfterMs: number;

    constructor(
        provider: string,
        status: number,
        retryAfterMs: number,
        message?: string
    ) {
        super(
            message ||
                `Rate limit (${status}) from provider "${provider}" (retry after ${retryAfterMs}ms)`
        );
        this.name = "RateLimitProviderError";
        this.provider = provider;
        this.status = status;
        this.retryAfterMs = retryAfterMs;
        Object.setPrototypeOf(this, RateLimitProviderError.prototype);
    }
}

function stripThinking(raw: string): string {
    return raw
        .replace(/<think>[\s\S]*?<\/think>/gi, "")
        .replace(/<\/?think>/gi, "")
        .trim();
}

function parseDurationHeaderMs(rawValue: string | null): number | null {
    if (!rawValue) return null;
    const trimmed = rawValue.trim();
    if (!trimmed) return null;

    // Plain numeric seconds (e.g. "37" or "1.5")
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
        const secs = parseFloat(trimmed);
        return Number.isFinite(secs) && secs >= 0 ? Math.round(secs * 1000) : null;
    }

    // Compound duration tokens (e.g. "25s", "1m30s", "500ms", "2m")
    const tokenRegex = /(\d+(?:\.\d+)?)(ms|s|m|h)/gi;
    let totalMs = 0;
    let matched = false;
    let match: RegExpExecArray | null;
    while ((match = tokenRegex.exec(trimmed)) !== null) {
        matched = true;
        const val = parseFloat(match[1]);
        const unit = match[2].toLowerCase();
        if (unit === "ms") totalMs += val;
        else if (unit === "s") totalMs += val * 1000;
        else if (unit === "m") totalMs += val * 60_000;
        else if (unit === "h") totalMs += val * 3_600_000;
    }
    if (matched) {
        return Math.round(totalMs);
    }

    // HTTP-date format (e.g. "Wed, 21 Oct 2026 07:28:00 GMT")
    const parsedDate = Date.parse(trimmed);
    if (Number.isFinite(parsedDate)) {
        return Math.max(1_000, parsedDate - Date.now());
    }

    return null;
}

export function parseRetryAfterMs(headers: Headers): number {
    const candidateHeaders = [
        "retry-after",
        "x-ratelimit-reset-requests",
        "x-ratelimit-reset-tokens",
        "x-ratelimit-reset"
    ];

    for (const headerName of candidateHeaders) {
        const parsed = parseDurationHeaderMs(headers.get(headerName));
        if (parsed !== null && parsed > 0) {
            return parsed;
        }
    }

    return DEFAULT_RETRY_AFTER_MS;
}

export async function callOpenAICompatChat(req: OpenAICompatRequest): Promise<string> {
    const endpoint = PROVIDER_ENDPOINTS[req.provider];
    const fetchFn = req.fetchImpl || globalThis.fetch;
    const timeoutMs = req.timeoutMs && req.timeoutMs > 0 ? req.timeoutMs : DEFAULT_TIMEOUT_MS;

    const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${req.apiKey}`
    };

    if (req.provider === "openrouter") {
        headers["HTTP-Referer"] = "https://dental-bot-drab.vercel.app";
        headers["X-Title"] = "Dr Marko Dental OS";
    }

    const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [];
    if (req.systemInstruction && req.systemInstruction.trim()) {
        messages.push({ role: "system", content: req.systemInstruction });
    }
    if (Array.isArray(req.history)) {
        for (const h of req.history) {
            if (!h?.content?.trim()) continue;
            messages.push({
                role: h.role === "model" || h.role === "assistant" ? "assistant" : "user",
                content: h.content
            });
        }
    }
    messages.push({ role: "user", content: req.prompt });

    const body: Record<string, unknown> = {
        model: req.model,
        messages,
        max_tokens: req.maxTokens ?? 800,
        temperature: req.temperature ?? (req.jsonMode ? 0.1 : 0.5)
    };

    const isOpenRouterFree =
        req.provider === "openrouter" && req.model.toLowerCase().includes("openrouter/free");

    if (req.jsonMode && !isOpenRouterFree) {
        body.response_format = { type: "json_object" };
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort(
            new Error(`Timeout after ${timeoutMs}ms (${req.provider}:${req.model})`)
        );
    }, timeoutMs);

    try {
        const res = await fetchFn(endpoint, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
            signal: controller.signal
        });

        if (res.status === 429 || res.status === 503) {
            const retryAfterMs = parseRetryAfterMs(res.headers);
            let errBody = "";
            try {
                errBody = (await res.text()).slice(0, 300);
            } catch {
                // ignore body read errors
            }
            throw new RateLimitProviderError(
                req.provider,
                res.status,
                retryAfterMs,
                `${req.provider}:${req.model} HTTP ${res.status}: ${errBody || res.statusText}`
            );
        }

        if (!res.ok) {
            let errBody = "";
            try {
                errBody = (await res.text()).slice(0, 300);
            } catch {
                // ignore body read errors
            }
            throw new Error(
                `${req.provider}:${req.model} HTTP ${res.status}: ${errBody || res.statusText}`
            );
        }

        const data: any = await res.json();
        const rawContent: string =
            typeof data?.choices?.[0]?.message?.content === "string"
                ? data.choices[0].message.content
                : "";
        const cleaned = stripThinking(rawContent);

        if (!cleaned) {
            throw new Error(`Empty response from ${req.provider} model ${req.model}`);
        }

        return cleaned;
    } catch (err: any) {
        if (timedOut) {
            throw new Error(`Timeout after ${timeoutMs}ms (${req.provider}:${req.model})`);
        }
        throw err;
    } finally {
        clearTimeout(timer);
    }
}
