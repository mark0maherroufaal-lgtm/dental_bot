// collector/src/index.ts
// 24/7 Strictly Read-Only Group Collector Worker (GramJS Telegram + optional Baileys WhatsApp)
// Zero outbound group messaging APIs are ever invoked from this worker.

import "dotenv/config";
import { createHmac } from "node:crypto";
import {
    READ_ONLY_ENFORCED,
    filterAndNormalizeGroupMessage,
    NormalizedGroupEvent,
    RawGroupMessage
} from "./filter";

if (READ_ONLY_ENFORCED !== true) {
    throw new Error("FATAL: READ_ONLY_ENFORCED invariant violated. Aborting startup.");
}

const VERCEL_INGEST_URL = (process.env.VERCEL_INGEST_URL || "").trim();
const COLLECTOR_INGEST_SECRET = (process.env.COLLECTOR_INGEST_SECRET || "").trim();
const ALLOWED_GROUP_IDS = (process.env.ALLOWED_GROUP_IDS || "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);

const localDedupeCache = new Set<string>();
const MAX_LOCAL_DEDUPE = 2000;

function signPayload(rawBody: string, secret: string): { timestamp: string; signature: string } {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", secret)
        .update(`${timestamp}.${rawBody}`, "utf8")
        .digest("hex");
    return { timestamp, signature };
}

async function forwardEventToVercel(event: NormalizedGroupEvent): Promise<void> {
    if (!VERCEL_INGEST_URL || !COLLECTOR_INGEST_SECRET) {
        console.warn("[Collector] Missing VERCEL_INGEST_URL or COLLECTOR_INGEST_SECRET; skipping post.");
        return;
    }

    if (localDedupeCache.has(event.messageHash)) {
        return;
    }

    const bodyObj = {
        ...event,
        receivedAt: new Date().toISOString()
    };
    const rawBody = JSON.stringify(bodyObj);
    const { timestamp, signature } = signPayload(rawBody, COLLECTOR_INGEST_SECRET);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);

    try {
        const res = await fetch(VERCEL_INGEST_URL, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Collector-Timestamp": timestamp,
                "X-Collector-Signature": signature
            },
            body: rawBody,
            signal: controller.signal
        });

        if (!res.ok) {
            const errText = await res.text().catch(() => "");
            console.error(`[Collector] Ingest failed HTTP ${res.status}: ${errText.slice(0, 200)}`);
            return;
        }

        if (localDedupeCache.size >= MAX_LOCAL_DEDUPE) {
            localDedupeCache.clear();
        }
        localDedupeCache.add(event.messageHash);

        const result = await res.json().catch(() => ({}));
        console.log(
            `[Collector] Forwarded [${event.platform}/${event.urgency}] "${event.chatTitle}" ->`,
            JSON.stringify(result)
        );
    } catch (err: any) {
        console.error("[Collector] Forward error:", err?.message || err);
    } finally {
        clearTimeout(timer);
    }
}

async function handleIncomingRawMessage(msg: RawGroupMessage): Promise<void> {
    const normalized = filterAndNormalizeGroupMessage(
        msg,
        ALLOWED_GROUP_IDS.length > 0 ? ALLOWED_GROUP_IDS : null
    );
    if (!normalized) return;
    await forwardEventToVercel(normalized);
}

async function startTelegramReadOnlyListener(): Promise<void> {
    const apiId = Number.parseInt(process.env.TG_API_ID || "", 10);
    const apiHash = (process.env.TG_API_HASH || "").trim();
    const sessionStr = (process.env.TG_SESSION_STRING || "").trim();

    if (!apiId || !apiHash || !sessionStr) {
        console.log("[Collector:TG] Skipped (TG_API_ID / TG_API_HASH / TG_SESSION_STRING not set).");
        return;
    }

    const { TelegramClient } = await import("telegram");
    const { StringSession } = await import("telegram/sessions");
    const { NewMessage } = await import("telegram/events");

    const client = new TelegramClient(new StringSession(sessionStr), apiId, apiHash, {
        connectionRetries: 10
    });

    await client.connect();
    console.log("[Collector:TG] Connected in STRICT READ-ONLY mode (listening to group messages only).");

    client.addEventHandler(
        async (event: any) => {
            try {
                const message = event?.message;
                if (!message || message.out) return;

                const isGroup = Boolean(event.isGroup || event.isChannel);
                if (!isGroup) return;

                const chat = await event.getChat().catch(() => null);
                const chatId = String(event.chatId ?? message.chatId ?? "");
                const chatTitle = String(chat?.title || "Telegram Group");

                let mediaType: RawGroupMessage["mediaType"] = "text";
                if (message.voice) mediaType = "voice";
                else if (message.video) mediaType = "video";
                else if (message.sticker) mediaType = "sticker";
                else if (message.photo) mediaType = "photo";
                else if (message.document) mediaType = "document";

                await handleIncomingRawMessage({
                    platform: "telegram",
                    chatId,
                    chatTitle,
                    isGroup: true,
                    text: message.message || "",
                    mediaType,
                    timestampIso: message.date
                        ? new Date(Number(message.date) * 1000).toISOString()
                        : new Date().toISOString()
                });
            } catch (err: any) {
                console.error("[Collector:TG] Handler error:", err?.message || err);
            }
        },
        new NewMessage({ incoming: true })
    );
}

async function startWhatsAppReadOnlyListener(): Promise<void> {
    if (String(process.env.ENABLE_WHATSAPP || "").toLowerCase() !== "true") {
        console.log("[Collector:WA] Disabled (set ENABLE_WHATSAPP=true to activate optional Baileys listener).");
        return;
    }

    const baileys = await import("@whiskeysockets/baileys");
    const pino = (await import("pino")).default;
    const authDir = (process.env.WA_AUTH_DIR || "./auth_wa").trim();

    const { state, saveCreds } = await baileys.useMultiFileAuthState(authDir);
    const { version } = await baileys.fetchLatestBaileysVersion();

    const sock = baileys.default({
        version,
        auth: state,
        printQRInTerminal: true,
        logger: pino({ level: "warn" }),
        syncFullHistory: false,
        markOnlineOnConnect: false
    });

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("connection.update", (update: any) => {
        const { connection, lastDisconnect } = update;
        if (connection === "open") {
            console.log("[Collector:WA] Connected in STRICT READ-ONLY mode.");
        } else if (connection === "close") {
            const code = (lastDisconnect?.error as any)?.output?.statusCode;
            const loggedOut = code === baileys.DisconnectReason.loggedOut;
            console.warn(`[Collector:WA] Connection closed (code=${code}, loggedOut=${loggedOut}).`);
            if (!loggedOut) {
                setTimeout(() => {
                    startWhatsAppReadOnlyListener().catch((e) =>
                        console.error("[Collector:WA] Reconnect error:", e)
                    );
                }, 5_000);
            }
        }
    });

    sock.ev.on("messages.upsert", async ({ messages, type }: any) => {
        if (type !== "notify" || !Array.isArray(messages)) return;

        for (const m of messages) {
            try {
                if (!m?.message || m.key?.fromMe) continue;
                const remoteJid = String(m.key?.remoteJid || "");
                const isGroup = remoteJid.endsWith("@g.us");
                if (!isGroup) continue;

                const content = m.message;
                const text =
                    content.conversation ||
                    content.extendedTextMessage?.text ||
                    content.imageMessage?.caption ||
                    content.documentMessage?.caption ||
                    content.videoMessage?.caption ||
                    "";

                let mediaType: RawGroupMessage["mediaType"] = "text";
                if (content.audioMessage) mediaType = "voice";
                else if (content.videoMessage) mediaType = "video";
                else if (content.stickerMessage) mediaType = "sticker";
                else if (content.imageMessage) mediaType = "photo";
                else if (content.documentMessage) mediaType = "document";

                await handleIncomingRawMessage({
                    platform: "whatsapp",
                    chatId: remoteJid,
                    chatTitle: m.pushName ? `WA Group (${remoteJid.slice(0, 12)})` : remoteJid,
                    isGroup: true,
                    text,
                    mediaType,
                    timestampIso: m.messageTimestamp
                        ? new Date(Number(m.messageTimestamp) * 1000).toISOString()
                        : new Date().toISOString()
                });
            } catch (err: any) {
                console.error("[Collector:WA] Message handler error:", err?.message || err);
            }
        }
    });
}

async function main(): Promise<void> {
    console.log(
        `[Collector] Starting 24/7 Dental Batch Collector (READ_ONLY_ENFORCED=${READ_ONLY_ENFORCED}, allowlistCount=${ALLOWED_GROUP_IDS.length})`
    );
    await Promise.all([
        startTelegramReadOnlyListener(),
        startWhatsAppReadOnlyListener()
    ]);
}

main().catch((err) => {
    console.error("[Collector] Fatal startup error:", err);
    process.exit(1);
});
