// api/ingest.ts
// Authenticated HMAC-SHA256 Bridge Endpoint for the 24/7 Read-Only Group Collector Worker

import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import { bot } from "../src/bot";
import { config } from "../src/core/config";
import { verifyCollectorSignature } from "../src/core/ingestAuth";
import { getCurrentTimeStr } from "../src/core/timezone";
import { parseAcademicUpdate } from "../src/ai/parser";
import { addAcademicEvent } from "../src/db/schedule";
import { supabase } from "../src/supabase";
import { isWithinQuietHoursCairo, triggerPhoneRing } from "../src/services/ringEngine";

export const IngestPayloadSchema = z.object({
    platform: z.enum(["telegram", "whatsapp"]),
    chatId: z.string().min(1),
    chatTitle: z.string().min(1),
    cleanText: z.string().min(1).max(4000),
    messageHash: z.string().min(16).max(128),
    urgency: z.enum(["instant", "digest"]).default("digest"),
    matchedSignals: z.array(z.string()).optional().default([]),
    dayKey: z.string().optional(),
    receivedAt: z.string().optional()
});

export type IngestPayload = z.infer<typeof IngestPayloadSchema>;

const URGENT_CANCELLATION_REGEX =
    /(?:اتلغى|اتلغي|إلغاء|الغاء|ملغي|ملغى|اتأجل|اتاجل|تأجيل|تاجيل|اتنقل|عاجل|طوارئ|cancel|cancelled|canceled|postponed|rescheduled|urgent)/i;

export interface IngestDependencies {
    secret?: string;
    adminId?: string;
    getCurrentCairoHHMM?: () => string;
    checkDuplicateHash?: (messageHash: string, chatId: string, cleanText: string) => Promise<boolean>;
    recordCollectedEvent?: (entry: {
        telegramId: string;
        chatId: string;
        chatTitle: string;
        cleanText: string;
        messageHash: string;
        eventType: string;
        title: string;
        eventDate?: string | null;
        eventTime?: string | null;
    }) => Promise<void>;
    parseUpdate?: typeof parseAcademicUpdate;
    saveAcademicEvent?: typeof addAcademicEvent;
    sendTelegramAlert?: (chatId: string, text: string) => Promise<void>;
    ringPhone?: typeof triggerPhoneRing;
}

async function defaultCheckDuplicateHash(
    messageHash: string,
    chatId: string,
    cleanText: string
): Promise<boolean> {
    try {
        const { data, error } = await supabase
            .from("collected_group_events")
            .select("id")
            .eq("message_hash", messageHash)
            .limit(1);

        if (!error) {
            return Array.isArray(data) && data.length > 0;
        }

        // Fallback if message_hash column hasn't been added yet
        if (/message_hash|column|schema cache/i.test(String(error.message || ""))) {
            const { data: fallbackData } = await supabase
                .from("collected_group_events")
                .select("id")
                .eq("source_chat_id", chatId)
                .eq("raw_text", cleanText)
                .limit(1);
            return Array.isArray(fallbackData) && fallbackData.length > 0;
        }
        return false;
    } catch {
        return false;
    }
}

async function defaultRecordCollectedEvent(entry: {
    telegramId: string;
    chatId: string;
    chatTitle: string;
    cleanText: string;
    messageHash: string;
    eventType: string;
    title: string;
    eventDate?: string | null;
    eventTime?: string | null;
}): Promise<void> {
    const baseRow = {
        telegram_id: entry.telegramId,
        source_chat_id: entry.chatId,
        source_chat_title: entry.chatTitle,
        raw_text: entry.cleanText,
        event_type: entry.eventType,
        title: entry.title,
        event_date: entry.eventDate ? entry.eventDate.slice(0, 10) : null,
        event_time: entry.eventTime || null,
        status: "PROCESSED"
    };

    const { error } = await supabase.from("collected_group_events").insert([
        {
            ...baseRow,
            message_hash: entry.messageHash
        }
    ]);

    if (error && /message_hash|column|schema cache/i.test(String(error.message || ""))) {
        await supabase.from("collected_group_events").insert([baseRow]);
    }
}

async function defaultSendTelegramAlert(chatId: string, text: string): Promise<void> {
    await bot.api.sendMessage(chatId, text, { parse_mode: "Markdown" });
}

function extractRawBody(req: any): { rawBody: string; parsedObj: unknown | null } {
    if (typeof req?.rawBody === "string") {
        try {
            return { rawBody: req.rawBody, parsedObj: JSON.parse(req.rawBody) };
        } catch {
            return { rawBody: req.rawBody, parsedObj: null };
        }
    }

    if (typeof req?.body === "string") {
        try {
            return { rawBody: req.body, parsedObj: JSON.parse(req.body) };
        } catch {
            return { rawBody: req.body, parsedObj: null };
        }
    }

    if (Buffer.isBuffer(req?.body)) {
        const text = req.body.toString("utf8");
        try {
            return { rawBody: text, parsedObj: JSON.parse(text) };
        } catch {
            return { rawBody: text, parsedObj: null };
        }
    }

    if (req?.body && typeof req.body === "object") {
        return { rawBody: JSON.stringify(req.body), parsedObj: req.body };
    }

    return { rawBody: "", parsedObj: null };
}

export function createIngestHandler(deps: IngestDependencies = {}) {
    return async function ingestHandler(req: VercelRequest, res: VercelResponse) {
        res.setHeader("Cache-Control", "no-store");

        if (req.method !== "POST") {
            res.setHeader("Allow", "POST");
            return res.status(405).json({ error: "Method Not Allowed" });
        }

        const secret =
            deps.secret ??
            process.env.COLLECTOR_INGEST_SECRET ??
            process.env.WEBHOOK_SECRET ??
            "";

        const { rawBody, parsedObj } = extractRawBody(req);

        const authResult = verifyCollectorSignature({
            rawBody,
            timestampHeader: req.headers?.["x-collector-timestamp"],
            signatureHeader: req.headers?.["x-collector-signature"],
            secret
        });

        if (!authResult.valid) {
            return res.status(401).json({
                error: "Unauthorized collector signature",
                reason: authResult.reason
            });
        }

        if (parsedObj === null) {
            return res.status(400).json({ error: "Invalid JSON payload" });
        }

        const parsed = IngestPayloadSchema.safeParse(parsedObj);
        if (!parsed.success) {
            return res.status(400).json({
                error: "Invalid ingest payload",
                details: parsed.error.flatten()
            });
        }

        const payload = parsed.data;
        const adminId = deps.adminId ?? config.ADMIN_ID;
        const checkDuplicateHash = deps.checkDuplicateHash ?? defaultCheckDuplicateHash;
        const recordCollectedEvent = deps.recordCollectedEvent ?? defaultRecordCollectedEvent;
        const parseUpdate = deps.parseUpdate ?? parseAcademicUpdate;
        const saveAcademicEvent = deps.saveAcademicEvent ?? addAcademicEvent;
        const sendTelegramAlert = deps.sendTelegramAlert ?? defaultSendTelegramAlert;
        const ringPhone = deps.ringPhone ?? triggerPhoneRing;
        const getCurrentCairoHHMM =
            deps.getCurrentCairoHHMM ?? (() => getCurrentTimeStr().slice(0, 5));

        try {
            // 1. Dedupe by messageHash
            const isDup = await checkDuplicateHash(
                payload.messageHash,
                payload.chatId,
                payload.cleanText
            );
            if (isDup) {
                return res.status(200).json({
                    status: "duplicate",
                    messageHash: payload.messageHash
                });
            }

            // 2. Extract structured academic events
            const extraction = await parseUpdate(payload.cleanText);
            const extractedEvents = extraction?.events || [];

            const savedTitles: string[] = [];
            for (const ev of extractedEvents) {
                const saved = await saveAcademicEvent({
                    event_type: ev.event_type,
                    title: ev.title,
                    event_date: ev.event_date,
                    original_message: payload.cleanText
                });
                if (saved) {
                    savedTitles.push(ev.title);
                }
            }

            const primaryEvent = extractedEvents[0];
            const summaryTitle =
                primaryEvent?.title || payload.cleanText.slice(0, 80);

            // 3. Persist audit/dedupe row in collected_group_events
            await recordCollectedEvent({
                telegramId: adminId,
                chatId: payload.chatId,
                chatTitle: payload.chatTitle,
                cleanText: payload.cleanText,
                messageHash: payload.messageHash,
                eventType: primaryEvent?.event_type || "ANNOUNCEMENT",
                title: summaryTitle,
                eventDate: primaryEvent?.event_date || null,
                eventTime: primaryEvent?.event_time || null
            });

            // 4. Alert Dr. Marko via Telegram when instant or structured events found
            let alertedTelegram = false;
            if (payload.urgency === "instant" || extractedEvents.length > 0) {
                const header =
                    payload.urgency === "instant"
                        ? `🚨 **تنبيه عاجل من جروب الدفعة (${payload.chatTitle})**`
                        : `📢 **تحديث أكاديمي من (${payload.chatTitle})**`;

                const eventsBlock =
                    savedTitles.length > 0
                        ? `\n\n📌 **الأحداث المستخرجة:**\n${savedTitles.map((t) => `• ${t}`).join("\n")}`
                        : "";

                const alertText = `${header}\n\n💬 ${payload.cleanText}${eventsBlock}`;
                await sendTelegramAlert(adminId, alertText);
                alertedTelegram = true;
            }

            // 5. Trigger free phone ring on instant urgent cancellations outside Cairo quiet hours
            let phoneRingTriggered = false;
            const isUrgentCancellation =
                payload.urgency === "instant" &&
                (URGENT_CANCELLATION_REGEX.test(payload.cleanText) ||
                    extractedEvents.some((e) => e.event_type === "LECTURE_UPDATE"));

            if (isUrgentCancellation && !isWithinQuietHoursCairo(getCurrentCairoHHMM())) {
                const ringRes = await ringPhone({
                    title: `${payload.chatTitle}: ${summaryTitle}`,
                    urgencyLabel: "تنبيه عاجل من جروب الدفعة"
                });
                phoneRingTriggered = ringRes.calledTelegram || ringRes.pushedNtfy;
            }

            return res.status(200).json({
                status: "ingested",
                messageHash: payload.messageHash,
                urgency: payload.urgency,
                eventsExtracted: savedTitles.length,
                alertedTelegram,
                phoneRingTriggered
            });
        } catch (err: any) {
            console.error("[Ingest] Pipeline error:", err);
            return res.status(500).json({
                error: "Internal ingest error",
                message: err?.message || String(err)
            });
        }
    };
}

export default createIngestHandler();
