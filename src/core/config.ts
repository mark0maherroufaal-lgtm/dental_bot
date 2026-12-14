// src/core/config.ts
// Centralized Configuration, Security Guardrails & Specialized AI Model Registry

export type ModelTaskType =
    | "MAESTRO_FAST"
    | "CHAT_EGYPTIAN"
    | "VISION_AND_SCHEDULE"
    | "DEEP_ANALYSIS"
    | "VOICE_TRANSCRIBE";

export type ModelProvider = "gemini" | "groq" | "cerebras" | "github" | "openrouter";

export interface ModelCandidate {
    provider: ModelProvider;
    model: string;
}

export const DEFAULT_ADMIN_TELEGRAM_ID = "5785296270";

export const config = {
    get BOT_TOKEN(): string {
        if (!process.env.BOT_TOKEN) throw new Error("Missing BOT_TOKEN");
        return process.env.BOT_TOKEN;
    },
    get SUPABASE_URL(): string {
        if (!process.env.SUPABASE_URL) throw new Error("Missing SUPABASE_URL");
        return process.env.SUPABASE_URL;
    },
    get SUPABASE_SERVICE_ROLE_KEY(): string {
        if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
            throw new Error("Missing SUPABASE_SERVICE_ROLE_KEY");
        }
        return process.env.SUPABASE_SERVICE_ROLE_KEY;
    },
    get GROQ_API_KEY(): string | null {
        return process.env.GROQ_API_KEY || null;
    },
    get GROQ_API_KEYS(): string | null {
        return process.env.GROQ_API_KEYS || null;
    },
    get GEMINI_API_KEY(): string | null {
        return process.env.GEMINI_API_KEY || null;
    },
    get GEMINI_API_KEYS(): string | null {
        return process.env.GEMINI_API_KEYS || null;
    },
    get GEMINI_PRO_API_KEY(): string | null {
        return process.env.GEMINI_PRO_API_KEY || process.env.GEMINI_API_KEY || null;
    },
    get CEREBRAS_API_KEY(): string | null {
        return process.env.CEREBRAS_API_KEY || null;
    },
    get CEREBRAS_API_KEYS(): string | null {
        return process.env.CEREBRAS_API_KEYS || null;
    },
    get GITHUB_MODELS_TOKEN(): string | null {
        return process.env.GITHUB_MODELS_TOKEN || null;
    },
    get GITHUB_MODELS_TOKENS(): string | null {
        return process.env.GITHUB_MODELS_TOKENS || null;
    },
    get OPENROUTER_API_KEY(): string | null {
        return process.env.OPENROUTER_API_KEY || null;
    },
    get OPENROUTER_API_KEYS(): string | null {
        return process.env.OPENROUTER_API_KEYS || null;
    },
    get NOTION_SECRET(): string | null {
        return process.env.NOTION_SECRET || null;
    },
    get ADMIN_ID(): string {
        // Hard-fallback to Dr. Marko's Telegram ID (5785296270) so the bot never locks him out
        const adminId =
            process.env.ADMIN_ID ||
            process.env.ADMIN_TELEGRAM_ID ||
            DEFAULT_ADMIN_TELEGRAM_ID;
        return String(adminId).trim();
    },
    get WEBHOOK_SECRET(): string | null {
        return process.env.WEBHOOK_SECRET || null;
    },
    get CRON_SECRET(): string | null {
        return process.env.CRON_SECRET || process.env.WEBHOOK_SECRET || null;
    },
    get DAILY_PRO_LIMIT(): number {
        const parsed = parseInt(process.env.DAILY_PRO_LIMIT || "50", 10);
        return isNaN(parsed) || parsed <= 0 ? 50 : parsed;
    }
};

/**
 * Specialized 5-Provider Multi-Model Registry with Zero-Downtime Automatic Fallback Chains.
 * Every primary model can be overridden from Vercel Environment Variables without touching code.
 */
export const MODEL_REGISTRY: Record<ModelTaskType, ModelCandidate[]> = {
    // 1. Single-Pass AI Maestro (Intent Routing + Fast JSON Extraction for Tasks/Expenses)
    MAESTRO_FAST: [
        {
            provider: "cerebras",
            model: process.env.CEREBRAS_MODEL || "llama-3.3-70b"
        },
        {
            provider: "gemini",
            model: process.env.GEMINI_FAST_MODEL || "gemini-3.5-flash-lite"
        },
        {
            provider: "groq",
            model: process.env.GROQ_CHAT_MODEL || "llama-3.3-70b-versatile"
        },
        {
            provider: "gemini",
            model: "gemini-4-hydrogen"
        },
        {
            provider: "github",
            model: process.env.GITHUB_MODEL || "gpt-4o-mini"
        },
        {
            provider: "openrouter",
            model: process.env.OPENROUTER_MODEL || "openrouter/free"
        }
    ],

    // 2. Main Egyptian Arabic Chat Persona (Fast, reliable production models first)
    CHAT_EGYPTIAN: [
        {
            provider: "cerebras",
            model: process.env.CEREBRAS_MODEL || "llama-3.3-70b"
        },
        {
            provider: "gemini",
            model: process.env.GEMINI_FAST_MODEL || "gemini-3.5-flash-lite"
        },
        {
            provider: "groq",
            model: process.env.GROQ_CHAT_MODEL || "llama-3.3-70b-versatile"
        },
        {
            provider: "gemini",
            model: "gemini-4-hydrogen"
        },
        {
            provider: "groq",
            model: "openai/gpt-oss-120b"
        },
        {
            provider: "github",
            model: process.env.GITHUB_MODEL || "gpt-4o-mini"
        },
        {
            provider: "openrouter",
            model: process.env.OPENROUTER_MODEL || "openrouter/free"
        }
    ],

    // 3. Receipt OCR (Vision) & Long College Schedule Parsing
    VISION_AND_SCHEDULE: [
        {
            provider: "gemini",
            model: process.env.GEMINI_VISION_MODEL || "gemini-4-hydrogen"
        },
        {
            provider: "gemini",
            model: "gemini-3.5-flash-lite"
        }
    ],

    // 4. Complex Study/Budget Analysis (Protected by 50 uses/day atomic counter)
    DEEP_ANALYSIS: [
        {
            provider: "gemini",
            model: process.env.GEMINI_PRO_MODEL || "gemini-4-argon"
        },
        {
            provider: "gemini",
            model: "gemini-4-hydrogen"
        },
        {
            provider: "groq",
            model: process.env.GROQ_CHAT_MODEL || "llama-3.3-70b-versatile"
        },
        {
            provider: "cerebras",
            model: process.env.CEREBRAS_MODEL || "llama-3.3-70b"
        },
        {
            provider: "github",
            model: process.env.GITHUB_MODEL || "gpt-4o-mini"
        },
        {
            provider: "openrouter",
            model: process.env.OPENROUTER_MODEL || "openrouter/free"
        }
    ],

    // 5. Voice Note Transcription (audio/ogg)
    VOICE_TRANSCRIBE: [
        {
            provider: "groq",
            model: process.env.GROQ_AUDIO_MODEL || "whisper-large-v3-turbo"
        },
        {
            provider: "gemini",
            model: "gemini-3.5-transcribe"
        },
        {
            provider: "gemini",
            model: "gemini-4-hydrogen"
        }
    ]
};

/**
 * Strict authorization check: Only Dr. Marko (5785296270) is allowed to interact with the bot.
 */
export function isAuthorizedAdmin(telegramId?: string | number | null): boolean {
    if (telegramId === undefined || telegramId === null) return false;
    return String(telegramId).trim() === config.ADMIN_ID;
}

export function validateRequiredConfig(): void {
    config.BOT_TOKEN;
    config.SUPABASE_URL;
    config.SUPABASE_SERVICE_ROLE_KEY;

    const hasAnyAiProvider = Boolean(
        config.GEMINI_API_KEY ||
            config.GEMINI_API_KEYS ||
            config.GROQ_API_KEY ||
            config.GROQ_API_KEYS ||
            config.CEREBRAS_API_KEY ||
            config.CEREBRAS_API_KEYS ||
            config.GITHUB_MODELS_TOKEN ||
            config.GITHUB_MODELS_TOKENS ||
            config.OPENROUTER_API_KEY ||
            config.OPENROUTER_API_KEYS
    );

    if (!hasAnyAiProvider) {
        console.warn("[Config] WARNING: No AI provider API keys are configured!");
    }
    console.log(`[Config] Core config validated. Locked to ADMIN_ID=${config.ADMIN_ID}`);
}