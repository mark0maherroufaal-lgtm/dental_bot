// src/services/ringEngine.ts
// 100%-Free Phone-Ring Escalation Engine via CallMeBot Telegram Voice Call + ntfy.sh Priority-5 Urgent Alarm

export type RingMode = "NONE" | "AUTO_ESCALATE" | "CALL_IMMEDIATE";

const CALL_IMMEDIATE_REGEX =
    /(?:رن\s*عليا|اتصل\s*بيا|كلمني\s*مكالمة|صحيني|منبه\s*قوي|رن\s*علي(?=\s|$|[،,.!?])|call\s*me|ring\s*me|wake\s*me)/i;

const AUTO_ESCALATE_REGEX =
    /(?:امتحان|إمتحان|كويز|ميدتيرم|فاينل|سكشن|عيادة|تسليم|exam|quiz|midterm|final)/i;

/**
 * Classifies how aggressively a reminder should notify Dr. Marko:
 * - CALL_IMMEDIATE: Explicit voice-call / alarm request
 * - AUTO_ESCALATE: Critical priority or academic exams/quizzes/sections/clinics/submissions
 * - NONE: Standard Telegram push notification
 */
export function detectRingModeFromText(text: string, priority?: string): RingMode {
    const clean = (text || "").trim();
    if (CALL_IMMEDIATE_REGEX.test(clean)) {
        return "CALL_IMMEDIATE";
    }
    if ((priority || "").trim().toLowerCase() === "critical" || AUTO_ESCALATE_REGEX.test(clean)) {
        return "AUTO_ESCALATE";
    }
    return "NONE";
}

function parseTimeToMinutes(timeStr: string): number | null {
    const match = String(timeStr || "")
        .trim()
        .match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
    if (!match) return null;

    const hours = parseInt(match[1], 10);
    const minutes = parseInt(match[2], 10);
    if (
        Number.isNaN(hours) ||
        Number.isNaN(minutes) ||
        hours < 0 ||
        hours > 23 ||
        minutes < 0 ||
        minutes > 59
    ) {
        return null;
    }

    return hours * 60 + minutes;
}

/**
 * Checks whether a Cairo local time (HH:MM or HH:MM:SS) falls inside quiet hours.
 * Cleanly supports overnight wrap-around windows such as 23:30 -> 06:00.
 */
export function isWithinQuietHoursCairo(
    cairoTimeHHMM: string,
    quietStart = "23:30",
    quietEnd = "06:00"
): boolean {
    const currentMin = parseTimeToMinutes(cairoTimeHHMM);
    const startMin = parseTimeToMinutes(quietStart);
    const endMin = parseTimeToMinutes(quietEnd);

    if (currentMin === null || startMin === null || endMin === null) {
        return false;
    }
    if (startMin === endMin) {
        return false;
    }

    if (startMin < endMin) {
        return currentMin >= startMin && currentMin < endMin;
    }

    // Overnight wrap-around (e.g., 23:30 -> 06:00)
    return currentMin >= startMin || currentMin < endMin;
}

/**
 * Builds a sanitized CallMeBot Telegram Voice Call URL (max 256-char TTS payload).
 */
export function buildCallMeBotUrl(params: {
    user: string;
    text: string;
    lang?: string;
    repeat?: number;
}): string {
    const cleanText = String(params.text || "")
        .replace(/[*_`#]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 256);

    const lang = params.lang || "ar-XA-Standard-A";
    const repeat = typeof params.repeat === "number" && params.repeat > 0 ? Math.round(params.repeat) : 2;

    const url = new URL("https://api.callmebot.com/start.php");
    url.searchParams.set("user", params.user.trim());
    url.searchParams.set("text", cleanText);
    url.searchParams.set("lang", lang);
    url.searchParams.set("rpt", String(repeat));
    url.searchParams.set("cc", "no");

    return url.toString();
}

export function getRingSetupStatus(): {
    callMeBotConfigured: boolean;
    ntfyConfigured: boolean;
    anyConfigured: boolean;
} {
    const callMeBotConfigured = Boolean(process.env.CALLMEBOT_USER?.trim());
    const ntfyConfigured = Boolean(process.env.NTFY_TOPIC?.trim());
    return {
        callMeBotConfigured,
        ntfyConfigured,
        anyConfigured: callMeBotConfigured || ntfyConfigured
    };
}

function toSafeAsciiHeader(value: string, fallback: string): string {
    const ascii = value
        .replace(/[^\x20-\x7E]/g, "")
        .replace(/\s+/g, " ")
        .trim();
    return ascii || fallback;
}

/**
 * Fires free phone-ring channels (CallMeBot Telegram Voice Call + ntfy.sh Priority-5 alarm)
 * in parallel with strict AbortController timeouts. Never throws.
 */
export async function triggerPhoneRing(params: {
    title: string;
    urgencyLabel?: string;
    callMeBotUser?: string | null;
    ntfyTopic?: string | null;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
}): Promise<{
    calledTelegram: boolean;
    pushedNtfy: boolean;
    errors: string[];
}> {
    const callMeBotUser = (params.callMeBotUser ?? process.env.CALLMEBOT_USER)?.trim() || "";
    const ntfyTopic = (params.ntfyTopic ?? process.env.NTFY_TOPIC)?.trim() || "";
    const fetchFn = params.fetchImpl ?? fetch;
    const timeoutMs = params.timeoutMs ?? 8000;

    const errors: string[] = [];
    let calledTelegram = false;
    let pushedNtfy = false;

    const spokenText = params.urgencyLabel
        ? `${params.urgencyLabel}: ${params.title}`
        : params.title;

    const jobs: Array<Promise<void>> = [];

    if (callMeBotUser) {
        jobs.push(
            (async () => {
                const controller = new AbortController();
                const timer = setTimeout(() => controller.abort(), timeoutMs);
                try {
                    const url = buildCallMeBotUrl({
                        user: callMeBotUser,
                        text: spokenText
                    });
                    const response = await fetchFn(url, {
                        method: "GET",
                        signal: controller.signal
                    });
                    if (response.ok) {
                        calledTelegram = true;
                    } else {
                        errors.push(`CallMeBot HTTP ${response.status}`);
                    }
                } catch (err: any) {
                    errors.push(`CallMeBot error: ${err?.message || String(err)}`);
                } finally {
                    clearTimeout(timer);
                }
            })()
        );
    }

    if (ntfyTopic) {
        jobs.push(
            (async () => {
                const controller = new AbortController();
                const timer = setTimeout(() => controller.abort(), timeoutMs);
                try {
                    const url = `https://ntfy.sh/${encodeURIComponent(ntfyTopic)}`;
                    const asciiTitle = toSafeAsciiHeader(
                        params.urgencyLabel || "",
                        "Dr. Marko Urgent Alarm"
                    );
                    const response = await fetchFn(url, {
                        method: "POST",
                        headers: {
                            Title: asciiTitle,
                            Priority: "5",
                            Tags: "alarm_clock,rotating_light"
                        },
                        body: spokenText,
                        signal: controller.signal
                    });
                    if (response.ok) {
                        pushedNtfy = true;
                    } else {
                        errors.push(`ntfy.sh HTTP ${response.status}`);
                    }
                } catch (err: any) {
                    errors.push(`ntfy.sh error: ${err?.message || String(err)}`);
                } finally {
                    clearTimeout(timer);
                }
            })()
        );
    }

    await Promise.all(jobs);

    return { calledTelegram, pushedNtfy, errors };
}
