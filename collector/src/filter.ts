// collector/src/filter.ts
// Zero-dependency (node:crypto only) Layer-0 Read-Only Noise Funnel, PII Redactor & SHA-256 Deduplicator

import { createHash } from "node:crypto";

/**
 * Compile-time & runtime invariant: the group collector is strictly READ-ONLY.
 * No outbound group message or auto-reply may ever be sent.
 */
export const READ_ONLY_ENFORCED = true as const;

export interface RawGroupMessage {
    platform: "telegram" | "whatsapp";
    chatId: string;
    chatTitle: string;
    isGroup: boolean;
    text?: string | null;
    mediaType?: "text" | "photo" | "document" | "voice" | "video" | "sticker" | "other";
    senderRoleHint?: string | null;
    timestampIso?: string;
}

export interface NormalizedGroupEvent {
    platform: "telegram" | "whatsapp";
    chatId: string;
    chatTitle: string;
    cleanText: string;
    messageHash: string;
    urgency: "instant" | "digest";
    matchedSignals: string[];
    dayKey: string;
}

const EGYPT_PHONE_REGEX = /(?:\+?20|0020)?[\s.-]*0?1[0125](?:[\s.-]*\d){8}\b/g;
const HANDLE_REGEX = /(^|[\s(])@[A-Za-z0-9_]{3,}\b/g;

const DENTAL_ACADEMIC_SIGNALS: Array<{ label: string; regex: RegExp }> = [
    { label: "exam_quiz", regex: /(?:امتحان|إمتحان|كويز|ميدتيرم|فاينل|exam|quiz|midterm|final)/i },
    { label: "section_clinic", regex: /(?:سكشن|سكاشن|عيادة|عياده|معمل|عملي|section|clinic|lab)/i },
    { label: "lecture_schedule", regex: /(?:محاضرة|محاضره|جدول|ميعاد|موعد|نظري|lecture|schedule)/i },
    { label: "cancellation_change", regex: /(?:اتلغى|اتلغي|إلغاء|الغاء|ملغي|ملغى|اتأجل|اتاجل|تأجيل|تاجيل|اتنقل|تغيير\s*ميعاد|cancel|cancelled|canceled|postpone|reschedule)/i },
    { label: "assignment_resource", regex: /(?:تسليم|شيت|ريبورت|كيس|ملخص|ملازم|مذكرة|درجات|نتيجة|pdf|assignment|deadline|submission)/i },
    { label: "dental_course", regex: /(?:أوبرا|اوبرا|إندو|اندو|باثو|فارما|فيكسد|بروسثو|بيريو|جراحة|أشعة|بيدو|أورثو|operative|endodontics|endo|prostho|perio|pharma|pathology|surgery|ortho|pedo|\bA3\b|A-block)/i }
];

const URGENT_INSTANT_REGEX =
    /(?:اتلغى|اتلغي|إلغاء|الغاء|ملغي|ملغى|اتأجل|اتاجل|تأجيل|تاجيل|اتنقل|تغيير\s*ميعاد|ميعاد\s*جديد|عاجل|هام\s*جداً|هام\s*جدا|طوارئ|urgent|cancel|cancelled|canceled|postponed|rescheduled|moved)/i;

const IMMINENT_TIME_REGEX = /(?:النهارده|اليوم|بكره|بكرة|غداً|غدا|حالاً|حالا|دلوقتي|today|tomorrow|now)/i;
const HIGH_STAKES_EVENT_REGEX = /(?:امتحان|إمتحان|كويز|ميدتيرم|فاينل|سكشن|عيادة|محاضرة|exam|quiz|midterm|final|section|clinic)/i;

/**
 * Redacts Egyptian mobile phone numbers (+201... / 01...) and @handles at the edge
 * before any text leaves the collector.
 */
export function redactGroupPII(text: string): string {
    return String(text || "")
        .replace(EGYPT_PHONE_REGEX, "[PHONE_REDACTED]")
        .replace(HANDLE_REGEX, "$1[HANDLE_REDACTED]")
        .replace(/\s+/g, " ")
        .trim();
}

function isAllowedGroup(
    chatId: string,
    allowedGroupIds?: string[] | Set<string> | null
): boolean {
    if (!allowedGroupIds) return true;
    const list = Array.isArray(allowedGroupIds)
        ? allowedGroupIds
        : Array.from(allowedGroupIds);
    const normalized = list.map((id) => id.trim()).filter(Boolean);
    if (normalized.length === 0) return true;
    return normalized.includes(chatId.trim());
}

/**
 * Layer-0 Local Filter:
 * - Drops DMs (`isGroup !== true`)
 * - Drops non-allowlisted groups
 * - Drops voice/video/sticker-only messages
 * - Redacts Egyptian phone numbers & @handles
 * - Drops short (<15-char) chatter & pure greetings without dental/academic signal
 * - Computes deterministic SHA-256 deduplication hash
 * - Classifies urgency ("instant" vs "digest")
 */
export function filterAndNormalizeGroupMessage(
    msg: RawGroupMessage,
    allowedGroupIds?: string[] | Set<string> | null
): NormalizedGroupEvent | null {
    if (!msg || !msg.isGroup) {
        return null;
    }

    const chatId = String(msg.chatId || "").trim();
    if (!chatId || !isAllowedGroup(chatId, allowedGroupIds)) {
        return null;
    }

    const rawText = String(msg.text || "").trim();
    const isUnsupportedMediaOnly =
        (msg.mediaType === "voice" || msg.mediaType === "video" || msg.mediaType === "sticker") &&
        rawText.length === 0;

    if (isUnsupportedMediaOnly) {
        return null;
    }

    const cleanText = redactGroupPII(rawText);
    if (cleanText.length < 15) {
        return null;
    }

    const matchedSignals: string[] = [];
    for (const sig of DENTAL_ACADEMIC_SIGNALS) {
        if (sig.regex.test(cleanText)) {
            matchedSignals.push(sig.label);
        }
    }

    if (matchedSignals.length === 0) {
        return null;
    }

    const dayKey =
        msg.timestampIso && /^\d{4}-\d{2}-\d{2}/.test(msg.timestampIso)
            ? msg.timestampIso.slice(0, 10)
            : new Date().toISOString().slice(0, 10);

    const normalizedForHash = cleanText
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, "")
        .replace(/\s+/g, " ")
        .trim();

    const messageHash = createHash("sha256")
        .update(`${msg.platform}|${chatId}|${dayKey}|${normalizedForHash}`, "utf8")
        .digest("hex");

    const isInstant =
        URGENT_INSTANT_REGEX.test(cleanText) ||
        (IMMINENT_TIME_REGEX.test(cleanText) && HIGH_STAKES_EVENT_REGEX.test(cleanText));

    return {
        platform: msg.platform,
        chatId,
        chatTitle: String(msg.chatTitle || "College Group").trim(),
        cleanText,
        messageHash,
        urgency: isInstant ? "instant" : "digest",
        matchedSignals,
        dayKey
    };
}
