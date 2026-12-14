import { describe, it, before } from "node:test";
import assert from "node:assert/strict";

import {
    signCollectorPayload,
    verifyCollectorSignature
} from "../src/core/ingestAuth";
import {
    READ_ONLY_ENFORCED,
    redactGroupPII,
    filterAndNormalizeGroupMessage
} from "../collector/src/filter";

const SECRET = "test-collector-hmac-secret-dr-marko-2026";
const NOW_SEC = 1_797_000_000;

interface MockRes {
    statusCode: number;
    headers: Record<string, string>;
    jsonBody: any;
    setHeader(name: string, value: string): MockRes;
    status(code: number): MockRes;
    json(payload: any): MockRes;
}

function createMockRes(): MockRes {
    return {
        statusCode: 200,
        headers: {},
        jsonBody: null,
        setHeader(name: string, value: string) {
            this.headers[name.toLowerCase()] = value;
            return this;
        },
        status(code: number) {
            this.statusCode = code;
            return this;
        },
        json(payload: any) {
            this.jsonBody = payload;
            return this;
        }
    };
}

before(() => {
    process.env.BOT_TOKEN = process.env.BOT_TOKEN || "123456789:TEST_INGEST_BOT_TOKEN";
    process.env.ADMIN_ID = process.env.ADMIN_ID || "5785296270";
    process.env.SUPABASE_URL = process.env.SUPABASE_URL || "https://offline-test.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY =
        process.env.SUPABASE_SERVICE_ROLE_KEY || "offline-test-service-role-key";
    process.env.COLLECTOR_INGEST_SECRET = SECRET;
});

describe("ingestAuth — HMAC-SHA256 Collector Signing & Verification", () => {
    it("signs and verifies a valid payload within skew window", () => {
        const rawBody = JSON.stringify({ platform: "telegram", cleanText: "امتحان أوبرا بكره" });
        const signed = signCollectorPayload(rawBody, SECRET, NOW_SEC);

        const res = verifyCollectorSignature({
            rawBody,
            timestampHeader: signed.timestamp,
            signatureHeader: signed.signature,
            secret: SECRET,
            nowSec: NOW_SEC + 60,
            maxSkewSec: 300
        });

        assert.equal(res.valid, true);
    });

    it("rejects tampered body or tampered signature", () => {
        const rawBody = JSON.stringify({ cleanText: "كويز إندو" });
        const signed = signCollectorPayload(rawBody, SECRET, NOW_SEC);

        const tamperedBody = verifyCollectorSignature({
            rawBody: JSON.stringify({ cleanText: "كويز إندو معدل" }),
            timestampHeader: signed.timestamp,
            signatureHeader: signed.signature,
            secret: SECRET,
            nowSec: NOW_SEC + 10
        });
        assert.equal(tamperedBody.valid, false);

        const badSig = (signed.signature[0] === "a" ? "b" : "a") + signed.signature.slice(1);
        const tamperedSig = verifyCollectorSignature({
            rawBody,
            timestampHeader: signed.timestamp,
            signatureHeader: badSig,
            secret: SECRET,
            nowSec: NOW_SEC + 10
        });
        assert.equal(tamperedSig.valid, false);
    });

    it("rejects replay timestamps outside maxSkewSec", () => {
        const rawBody = JSON.stringify({ cleanText: "سكشن اتلغى" });
        const signed = signCollectorPayload(rawBody, SECRET, NOW_SEC - 301);

        const res = verifyCollectorSignature({
            rawBody,
            timestampHeader: signed.timestamp,
            signatureHeader: signed.signature,
            secret: SECRET,
            nowSec: NOW_SEC,
            maxSkewSec: 300
        });

        assert.equal(res.valid, false);
        assert.match(res.reason || "", /timestamp|skew|expired/i);
    });
});

describe("collector/src/filter — Read-Only Guard, PII Redaction & Noise Funnel", () => {
    it("enforces READ_ONLY_ENFORCED === true", () => {
        assert.equal(READ_ONLY_ENFORCED, true);
    });

    it("redacts Egyptian mobile numbers and @handles cleanly", () => {
        const raw = "تواصل مع @ahmed_dentist أو كلمه على +201012345678 أو 01198765432 بخصوص سكشن الأوبرا";
        const clean = redactGroupPII(raw);

        assert.equal(clean.includes("01012345678"), false);
        assert.equal(clean.includes("01198765432"), false);
        assert.equal(clean.includes("@ahmed_dentist"), false);
        assert.ok(clean.includes("سكشن الأوبرا"));
    });

    it("drops DMs, non-allowlisted groups, voice/video/sticker-only messages, and <15-char chatter", () => {
        // DM
        assert.equal(
            filterAndNormalizeGroupMessage({
                platform: "telegram",
                chatId: "12345",
                chatTitle: "DM",
                isGroup: false,
                text: "امتحان الأوبرا بكره الساعة 9 يا شباب"
            }),
            null
        );

        // Non-allowlisted group
        assert.equal(
            filterAndNormalizeGroupMessage(
                {
                    platform: "telegram",
                    chatId: "-100999",
                    chatTitle: "Random Group",
                    isGroup: true,
                    text: "امتحان الأوبرا بكره الساعة 9 يا شباب"
                },
                ["-100111", "-100222"]
            ),
            null
        );

        // Voice / video / sticker-only
        assert.equal(
            filterAndNormalizeGroupMessage({
                platform: "whatsapp",
                chatId: "120363@g.us",
                chatTitle: "Batch A3",
                isGroup: true,
                mediaType: "sticker",
                text: ""
            }),
            null
        );
        assert.equal(
            filterAndNormalizeGroupMessage({
                platform: "whatsapp",
                chatId: "120363@g.us",
                chatTitle: "Batch A3",
                isGroup: true,
                mediaType: "voice",
                text: ""
            }),
            null
        );

        // Short chatter / greetings
        assert.equal(
            filterAndNormalizeGroupMessage({
                platform: "telegram",
                chatId: "-100111",
                chatTitle: "Batch A3",
                isGroup: true,
                text: "صباح الخير"
            }),
            null
        );
        assert.equal(
            filterAndNormalizeGroupMessage({
                platform: "telegram",
                chatId: "-100111",
                chatTitle: "Batch A3",
                isGroup: true,
                text: "السلام عليكم ورحمة الله وبركاته يا شباب عاملين ايه"
            }),
            null
        );
    });

    it("accepts urgent dental cancellation as instant with deterministic SHA-256 hash", () => {
        const msg = {
            platform: "telegram" as const,
            chatId: "-100111",
            chatTitle: "Dental Batch A3",
            isGroup: true,
            text: "تنبيه عاجل: سكشن الأوبرا A3 بكره اتلغى وتواصلوا مع @rep_a3 على 01012345678",
            timestampIso: "2026-12-14T10:00:00Z"
        };

        const first = filterAndNormalizeGroupMessage(msg, ["-100111"]);
        const second = filterAndNormalizeGroupMessage(msg, ["-100111"]);

        assert.ok(first);
        assert.equal(first.urgency, "instant");
        assert.equal(first.messageHash.length, 64);
        assert.equal(first.messageHash, second?.messageHash);
        assert.equal(first.cleanText.includes("01012345678"), false);
        assert.equal(first.cleanText.includes("@rep_a3"), false);
    });

    it("classifies routine academic PDF/notes post as digest", () => {
        const res = filterAndNormalizeGroupMessage({
            platform: "whatsapp",
            chatId: "120363@g.us",
            chatTitle: "Dental Notes",
            isGroup: true,
            text: "نزل ملخص محاضرة الباثو pdf كامل للمراجعة قبل الأسبوع الجاي",
            timestampIso: "2026-12-14T10:00:00Z"
        });

        assert.ok(res);
        assert.equal(res.urgency, "digest");
        assert.equal(res.messageHash.length, 64);
    });
});

describe("api/ingest.ts — HTTP Verification, Validation & Pipeline", () => {
    it("returns 405 for non-POST requests", async () => {
        const { default: handler } = await import("../api/ingest");
        const req = { method: "GET", headers: {}, body: {} };
        const res = createMockRes();

        await handler(req as any, res as any);
        assert.equal(res.statusCode, 405);
    });

    it("returns 401 when HMAC signature is missing or invalid", async () => {
        const { default: handler } = await import("../api/ingest");
        const rawBody = JSON.stringify({
            platform: "telegram",
            chatId: "-100111",
            chatTitle: "Batch A3",
            cleanText: "سكشن الأوبرا بكره اتلغى",
            messageHash: "a".repeat(64),
            urgency: "instant"
        });
        const req = {
            method: "POST",
            headers: {
                "x-collector-timestamp": String(Math.floor(Date.now() / 1000)),
                "x-collector-signature": "0".repeat(64)
            },
            body: rawBody
        };
        const res = createMockRes();

        await handler(req as any, res as any);
        assert.equal(res.statusCode, 401);
    });

    it("returns 400 when signed body fails Zod schema validation", async () => {
        const { default: handler } = await import("../api/ingest");
        const rawBody = JSON.stringify({ platform: "sms_unknown", cleanText: "" });
        const signed = signCollectorPayload(rawBody, SECRET);
        const req = {
            method: "POST",
            headers: {
                "x-collector-timestamp": signed.timestamp,
                "x-collector-signature": signed.signature
            },
            body: rawBody
        };
        const res = createMockRes();

        await handler(req as any, res as any);
        assert.equal(res.statusCode, 400);
    });

    it("dedupes duplicate messageHash and triggers Telegram + PhoneRing on urgent instant alerts", async () => {
        const { createIngestHandler } = await import("../api/ingest");
        const seenHashes = new Set<string>();
        const savedAcademic: any[] = [];
        const sentTelegram: string[] = [];
        const rungTitles: string[] = [];

        const handler = createIngestHandler({
            secret: SECRET,
            adminId: "5785296270",
            getCurrentCairoHHMM: () => "14:00", // outside quiet hours
            checkDuplicateHash: async (hash: string) => seenHashes.has(hash),
            recordCollectedEvent: async (entry: any) => {
                seenHashes.add(entry.messageHash);
            },
            parseUpdate: async () => ({
                events: [
                    {
                        event_type: "LECTURE_UPDATE",
                        title: "إلغاء سكشن الأوبرا A3",
                        event_date: "2026-12-15T07:00:00.000Z",
                        event_time: "09:00:00"
                    }
                ]
            }),
            saveAcademicEvent: async (ev: any) => {
                savedAcademic.push(ev);
                return { id: "ev-1", ...ev, is_completed: false } as any;
            },
            sendTelegramAlert: async (_chatId: string, text: string) => {
                sentTelegram.push(text);
            },
            ringPhone: async ({ title }) => {
                rungTitles.push(title);
                return { calledTelegram: true, pushedNtfy: false, errors: [] };
            }
        });

        const payload = {
            platform: "telegram",
            chatId: "-100111",
            chatTitle: "Batch A3",
            cleanText: "تنبيه عاجل: سكشن الأوبرا بكره اتلغى",
            messageHash: "b".repeat(64),
            urgency: "instant"
        };
        const rawBody = JSON.stringify(payload);
        const signed = signCollectorPayload(rawBody, SECRET);

        const req1 = {
            method: "POST",
            headers: {
                "x-collector-timestamp": signed.timestamp,
                "x-collector-signature": signed.signature
            },
            body: rawBody
        };
        const res1 = createMockRes();
        await handler(req1 as any, res1 as any);

        assert.equal(res1.statusCode, 200);
        assert.equal(res1.jsonBody.status, "ingested");
        assert.equal(savedAcademic.length, 1);
        assert.equal(sentTelegram.length, 1);
        assert.equal(rungTitles.length, 1);

        // Second identical request should be deduped without re-alerting
        const res2 = createMockRes();
        await handler(req1 as any, res2 as any);
        assert.equal(res2.statusCode, 200);
        assert.equal(res2.jsonBody.status, "duplicate");
        assert.equal(sentTelegram.length, 1);
        assert.equal(rungTitles.length, 1);
    });
});
