// src/db/memories.ts
// Cognitive Long-Term Memory Engine for Dr. Marko (Supabase `memories` table).
// Filters out internal cron lock keys, extracts Egyptian Arabic memory intents, and formats prompt blocks.

export interface MemoryRow {
    id?: string;
    telegram_id: string;
    memory_type: string;
    memory_value: string;
    confidence?: number;
    source?: string;
    created_at?: string;
}

export interface MemoriesDbClient {
    from(table: string): any;
}

const CRON_LOCK_PREFIXES = ["EVENING_WRAPUP_", "MORNING_BRIEFING_"] as const;

const CLINICAL_TERMS_REGEX =
    /(?:دكتور|أوبرا|اوبرا|إندو|اندو|عملي|سكشن|عيادة|عياده|كلاس|أدوات|ادوات|معمل|مادة|ماده|محاضرة|محاضره)/u;

const STUDY_TERMS_REGEX =
    /(?:مذاكرة|مذاكره|بذاكر|الفجر|الصبح|بالليل|امتحان|كويز)/u;

const BUDGET_TERMS_REGEX =
    /(?:ميزانية|ميزانيه|مصاريف|جنيه|صرف)/u;

const RECALL_MEMORY_REGEX =
    /(?:فاكر\s+(?:إيه|ايه)\s+عني|الذكريات|ذكرياتي|ذاكرتك|(?:إيه|ايه)\s+اللي\s+(?:حافظه|حافظها|تعرفه|تفتكره|فاكره)\s+عني|حافظ\s+(?:إيه|ايه)\s+عني)/u;

const SAVE_MEMORY_REGEX =
    /(?:^|[\s،,.\-!])(?:افتكر\s+(?:إن|ان|إني|اني)|افتكرلي|احفظ\s+عندك|خلي\s+في\s+بالك|سجل\s+معلومة|تذكر\s+(?:إن|ان|إني|اني))(?:\s*[:\-،]?\s+)(.+)$/su;

function getDefaultClient(): MemoriesDbClient {
    // Lazy require avoids circular dependency with src/supabase.ts and keeps unit tests env-free.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require("../supabase") as { supabase: MemoriesDbClient };
    return mod.supabase;
}

function raceWithTimeout<T>(
    promise: PromiseLike<T>,
    timeoutMs: number,
    label: string
): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(
            () => reject(new Error(`Timeout after ${timeoutMs}ms (${label})`)),
            timeoutMs
        );
    });
    return Promise.race([Promise.resolve(promise), timeoutPromise]).finally(() => {
        if (timer !== undefined) {
            clearTimeout(timer);
        }
    });
}

/**
 * Excludes internal cron lock rows (`EVENING_WRAPUP_*`, `MORNING_BRIEFING_*`)
 * so they never leak into `/memories` or AI system prompts.
 */
export function filterUserMemories(rows: MemoryRow[]): MemoryRow[] {
    if (!Array.isArray(rows)) return [];
    return rows.filter((row) => {
        const type = String(row?.memory_type || "").trim();
        return !CRON_LOCK_PREFIXES.some((prefix) => type.startsWith(prefix));
    });
}

function inferMemoryType(text: string): string {
    if (CLINICAL_TERMS_REGEX.test(text)) return "Clinical Preference";
    if (STUDY_TERMS_REGEX.test(text)) return "Study Habit";
    if (BUDGET_TERMS_REGEX.test(text)) return "Budget Rule";
    return "Personal Note";
}

/**
 * Detects natural Egyptian Arabic memory recall questions like "فاكر إيه عني؟" or "الذكريات".
 */
export function isRecallMemoriesQuery(text: string): boolean {
    const trimmed = String(text || "").trim();
    if (!trimmed) return false;
    return RECALL_MEMORY_REGEX.test(trimmed);
}

/**
 * Extracts a cleaned memory value and smart category from natural Egyptian Arabic text
 * (e.g., "افتكر إن دكتور الأوبرا بيحب كلاس 2 بعمق 1.5mm" or "احفظ عندك إني بذاكر أحسن بعد الفجر").
 */
export function extractMemoryFromEgyptianText(
    text: string
): { memoryType: string; memoryValue: string } | null {
    const trimmed = String(text || "").trim();
    if (!trimmed || isRecallMemoriesQuery(trimmed)) {
        return null;
    }

    const match = trimmed.match(SAVE_MEMORY_REGEX);
    if (!match || !match[1]) {
        return null;
    }

    const memoryValue = match[1]
        .trim()
        .replace(/^(?:إني|اني|إن|ان)\s+/u, "")
        .replace(/^[:\-،\s]+/, "")
        .trim();

    if (memoryValue.length < 4) {
        return null;
    }

    return {
        memoryType: inferMemoryType(memoryValue),
        memoryValue
    };
}

/**
 * Saves a long-term memory in `memories`, deduplicating identical `memory_value` for the same user.
 */
export async function saveMemory(
    telegramId: string,
    memoryType: string,
    memoryValue: string,
    source = "chat",
    client?: MemoriesDbClient
): Promise<MemoryRow | null> {
    const cleanTelegramId = String(telegramId || "").trim();
    const cleanValue = String(memoryValue || "").trim();
    const cleanType = String(memoryType || "").trim() || inferMemoryType(cleanValue);

    if (!cleanTelegramId || !cleanValue) {
        return null;
    }

    try {
        const db = client ?? getDefaultClient();

        // Deduplicate identical memory_value for the same user
        const existingRes = await raceWithTimeout<{ data?: MemoryRow[] | null; error?: any }>(
            db
                .from("memories")
                .select("*")
                .eq("telegram_id", cleanTelegramId)
                .eq("memory_value", cleanValue)
                .limit(1),
            3000,
            "saveMemory:dedupe"
        );

        if (!existingRes?.error && Array.isArray(existingRes?.data) && existingRes.data.length > 0) {
            return existingRes.data[0];
        }

        const insertRes = await raceWithTimeout<{ data?: MemoryRow | null; error?: any }>(
            db
                .from("memories")
                .insert([
                    {
                        telegram_id: cleanTelegramId,
                        memory_type: cleanType,
                        memory_value: cleanValue,
                        confidence: 1.0,
                        source
                    }
                ])
                .select("*")
                .single(),
            3000,
            "saveMemory:insert"
        );

        if (insertRes?.error) {
            console.error("[Memories] saveMemory insert error:", insertRes.error);
            return null;
        }

        return (insertRes?.data as MemoryRow) || null;
    } catch (err: any) {
        console.error("[Memories] saveMemory exception:", err?.message || err);
        return null;
    }
}

/**
 * Fetches active user memories for `telegramId`, filtering out internal cron lock keys.
 * Fails safe to `[]` under a 3-second timeout so hot chat turns never hang.
 */
export async function getActiveMemories(
    telegramId: string,
    limit = 12,
    client?: MemoriesDbClient,
    timeoutMs = 3000
): Promise<MemoryRow[]> {
    const cleanTelegramId = String(telegramId || "").trim();
    if (!cleanTelegramId || limit <= 0) {
        return [];
    }

    try {
        const db = client ?? getDefaultClient();
        // Over-fetch slightly so stripping cron locks still leaves up to `limit` user rows.
        const fetchLimit = Math.max(limit * 2, limit + 10);

        const res = await raceWithTimeout<{ data?: MemoryRow[] | null; error?: any }>(
            db
                .from("memories")
                .select("*")
                .eq("telegram_id", cleanTelegramId)
                .order("created_at", { ascending: false })
                .limit(fetchLimit),
            timeoutMs,
            "getActiveMemories"
        );

        if (res?.error || !Array.isArray(res?.data)) {
            if (res?.error) {
                console.warn("[Memories] getActiveMemories error:", res.error);
            }
            return [];
        }

        return filterUserMemories(res.data).slice(0, limit);
    } catch (err: any) {
        console.warn("[Memories] getActiveMemories timeout/error:", err?.message || err);
        return [];
    }
}

/**
 * Deletes a specific memory row owned by `telegramId`.
 */
export async function deleteMemoryById(
    id: string,
    telegramId: string,
    client?: MemoriesDbClient
): Promise<boolean> {
    const cleanId = String(id || "").trim();
    const cleanTelegramId = String(telegramId || "").trim();
    if (!cleanId || !cleanTelegramId) {
        return false;
    }

    try {
        const db = client ?? getDefaultClient();
        const res = await raceWithTimeout<{ data?: any[] | null; error?: any }>(
            db
                .from("memories")
                .delete()
                .eq("id", cleanId)
                .eq("telegram_id", cleanTelegramId)
                .select("id"),
            3000,
            "deleteMemoryById"
        );

        if (res?.error) {
            console.error("[Memories] deleteMemoryById error:", res.error);
            return false;
        }

        if (Array.isArray(res?.data)) {
            return res.data.length > 0;
        }
        return true;
    } catch (err: any) {
        console.error("[Memories] deleteMemoryById exception:", err?.message || err);
        return false;
    }
}

/**
 * Formats active memories into a compact Arabic prompt block (or empty string if none).
 */
export function formatMemoriesForPrompt(memories: MemoryRow[]): string {
    const active = filterUserMemories(memories);
    if (active.length === 0) {
        return "";
    }

    const lines = ["[ذاكرة د. ماركو طويلة المدى]:"];
    for (const mem of active) {
        const type = String(mem.memory_type || "Personal Note").trim();
        const value = String(mem.memory_value || "").trim();
        if (!value) continue;
        lines.push(`- [${type}] ${value}`);
    }

    return lines.length > 1 ? lines.join("\n") : "";
}
