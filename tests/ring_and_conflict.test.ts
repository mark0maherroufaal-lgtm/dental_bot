import { describe, it, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { Bot } from "grammy";

import {
    detectRingModeFromText,
    isWithinQuietHoursCairo,
    buildCallMeBotUrl,
    getRingSetupStatus,
    triggerPhoneRing
} from "../src/services/ringEngine";
import { detectTimeConflict } from "../src/services/conflictDetector";

before(() => {
    process.env.BOT_TOKEN = process.env.BOT_TOKEN || "123456789:TEST_RING_BOT_TOKEN";
    process.env.ADMIN_ID = process.env.ADMIN_ID || "5785296270";
    process.env.SUPABASE_URL = process.env.SUPABASE_URL || "https://offline-test.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY =
        process.env.SUPABASE_SERVICE_ROLE_KEY || "offline-test-service-role-key";
});

describe("ringEngine — detectRingModeFromText", () => {
    it("returns CALL_IMMEDIATE for explicit Egyptian Arabic call/alarm phrases", () => {
        assert.equal(detectRingModeFromText("رن عليا الساعة 7 الصبح"), "CALL_IMMEDIATE");
        assert.equal(detectRingModeFromText("اتصل بيا قبل سكشن الأوبرا"), "CALL_IMMEDIATE");
        assert.equal(detectRingModeFromText("كلمني مكالمة بكره 8"), "CALL_IMMEDIATE");
        assert.equal(detectRingModeFromText("صحيني الفجر الساعة 5"), "CALL_IMMEDIATE");
        assert.equal(detectRingModeFromText("حط منبه قوي الساعة 6"), "CALL_IMMEDIATE");
        assert.equal(detectRingModeFromText("رن علي الساعة 9"), "CALL_IMMEDIATE");
    });

    it("returns CALL_IMMEDIATE for explicit English call/ring/wake phrases", () => {
        assert.equal(detectRingModeFromText("call me at 7am"), "CALL_IMMEDIATE");
        assert.equal(detectRingModeFromText("Ring me before class"), "CALL_IMMEDIATE");
        assert.equal(detectRingModeFromText("wake me up at 6:30"), "CALL_IMMEDIATE");
    });

    it("returns AUTO_ESCALATE when priority is Critical", () => {
        assert.equal(detectRingModeFromText("مراجعة ملاحظات سريعة", "Critical"), "AUTO_ESCALATE");
    });

    it("returns AUTO_ESCALATE for exam/quiz/section/clinic/submission mentions", () => {
        assert.equal(detectRingModeFromText("امتحان الأوبرا بكره الساعة 9"), "AUTO_ESCALATE");
        assert.equal(detectRingModeFromText("كويز الإندو الساعة 10"), "AUTO_ESCALATE");
        assert.equal(detectRingModeFromText("سكشن البروسثو في المعمل"), "AUTO_ESCALATE");
        assert.equal(detectRingModeFromText("تسليم شيت الفارما"), "AUTO_ESCALATE");
        assert.equal(detectRingModeFromText("Midterm prep tomorrow"), "AUTO_ESCALATE");
        assert.equal(detectRingModeFromText("عيادة الجراحة الصبح"), "AUTO_ESCALATE");
    });

    it("returns NONE for ordinary non-urgent tasks", () => {
        assert.equal(detectRingModeFromText("اشتري قهوة من السوبرماركت", "Medium"), "NONE");
        assert.equal(detectRingModeFromText("نضف المكتب بالليل", "Low"), "NONE");
    });
});

describe("ringEngine — isWithinQuietHoursCairo", () => {
    it("handles overnight wrap-around window (23:30 to 06:00)", () => {
        assert.equal(isWithinQuietHoursCairo("23:30"), true);
        assert.equal(isWithinQuietHoursCairo("23:59"), true);
        assert.equal(isWithinQuietHoursCairo("00:00"), true);
        assert.equal(isWithinQuietHoursCairo("03:15"), true);
        assert.equal(isWithinQuietHoursCairo("05:59"), true);
        assert.equal(isWithinQuietHoursCairo("06:00"), false);
        assert.equal(isWithinQuietHoursCairo("12:00"), false);
        assert.equal(isWithinQuietHoursCairo("23:29"), false);
    });

    it("handles same-day quiet window cleanly", () => {
        assert.equal(isWithinQuietHoursCairo("14:00", "13:00", "16:00"), true);
        assert.equal(isWithinQuietHoursCairo("12:59", "13:00", "16:00"), false);
        assert.equal(isWithinQuietHoursCairo("16:00", "13:00", "16:00"), false);
    });

    it("handles HH:MM:SS input strings", () => {
        assert.equal(isWithinQuietHoursCairo("01:20:45"), true);
        assert.equal(isWithinQuietHoursCairo("08:30:00"), false);
    });
});

describe("ringEngine — buildCallMeBotUrl", () => {
    it("strips markdown, collapses whitespace, trims to 256 chars, and sets default params", () => {
        const longText = `**تذكير** _عاجل_ \`كويز\` #هام   ${"أ".repeat(300)}`;
        const urlStr = buildCallMeBotUrl({
            user: "@dr_marko",
            text: longText
        });

        const parsed = new URL(urlStr);
        assert.equal(parsed.origin, "https://api.callmebot.com");
        assert.equal(parsed.pathname, "/start.php");
        assert.equal(parsed.searchParams.get("user"), "@dr_marko");
        assert.equal(parsed.searchParams.get("lang"), "ar-XA-Standard-A");
        assert.equal(parsed.searchParams.get("rpt"), "2");
        assert.equal(parsed.searchParams.get("cc"), "no");

        const outText = parsed.searchParams.get("text") || "";
        assert.equal(outText.includes("*"), false);
        assert.equal(outText.includes("_"), false);
        assert.equal(outText.includes("`"), false);
        assert.equal(outText.includes("#"), false);
        assert.equal(/\s{2,}/.test(outText), false);
        assert.ok(outText.length <= 256, `Expected <= 256 chars, got ${outText.length}`);
    });
});

describe("ringEngine — getRingSetupStatus & triggerPhoneRing", () => {
    const savedCallMeBot = process.env.CALLMEBOT_USER;
    const savedNtfy = process.env.NTFY_TOPIC;

    beforeEach(() => {
        delete process.env.CALLMEBOT_USER;
        delete process.env.NTFY_TOPIC;
    });

    afterEach(() => {
        if (savedCallMeBot !== undefined) process.env.CALLMEBOT_USER = savedCallMeBot;
        else delete process.env.CALLMEBOT_USER;
        if (savedNtfy !== undefined) process.env.NTFY_TOPIC = savedNtfy;
        else delete process.env.NTFY_TOPIC;
    });

    it("reports setup status accurately from env vars", () => {
        assert.deepEqual(getRingSetupStatus(), {
            callMeBotConfigured: false,
            ntfyConfigured: false,
            anyConfigured: false
        });

        process.env.CALLMEBOT_USER = "@dr_marko";
        assert.deepEqual(getRingSetupStatus(), {
            callMeBotConfigured: true,
            ntfyConfigured: false,
            anyConfigured: true
        });

        process.env.NTFY_TOPIC = "dr-marko-urgent-99";
        assert.deepEqual(getRingSetupStatus(), {
            callMeBotConfigured: true,
            ntfyConfigured: true,
            anyConfigured: true
        });
    });

    it("fires CallMeBot GET and ntfy Priority-5 POST in parallel without throwing", async () => {
        const requests: Array<{ url: string; method: string; headers?: Record<string, string>; body?: any }> = [];

        const mockFetch = (async (input: any, init?: any) => {
            const url = String(input);
            requests.push({
                url,
                method: init?.method || "GET",
                headers: init?.headers,
                body: init?.body
            });
            return {
                ok: true,
                status: 200,
                text: async () => "OK"
            } as any;
        }) as typeof fetch;

        const res = await triggerPhoneRing({
            title: "امتحان الأوبرا بعد 10 دقائق",
            urgencyLabel: "تنبيه عاجل",
            callMeBotUser: "@dr_marko",
            ntfyTopic: "marko-alarm-topic",
            fetchImpl: mockFetch,
            timeoutMs: 3000
        });

        assert.equal(res.calledTelegram, true);
        assert.equal(res.pushedNtfy, true);
        assert.deepEqual(res.errors, []);
        assert.equal(requests.length, 2);

        const callReq = requests.find((r) => r.url.startsWith("https://api.callmebot.com/start.php"));
        const ntfyReq = requests.find((r) => r.url === "https://ntfy.sh/marko-alarm-topic");
        assert.ok(callReq, "Expected CallMeBot GET request");
        assert.equal(callReq.method, "GET");
        assert.ok(ntfyReq, "Expected ntfy.sh POST request");
        assert.equal(ntfyReq.method, "POST");
        assert.equal(ntfyReq.headers?.Priority, "5");
        assert.equal(ntfyReq.headers?.Tags, "alarm_clock,rotating_light");
        assert.ok(ntfyReq.headers?.Title);
    });

    it("never throws when channels fail or reject and reports errors cleanly", async () => {
        const failingFetch = (async (input: any) => {
            if (String(input).includes("callmebot")) {
                throw new Error("Network timeout");
            }
            return {
                ok: false,
                status: 503,
                text: async () => "Service Unavailable"
            } as any;
        }) as typeof fetch;

        const res = await triggerPhoneRing({
            title: "اختبار فشل",
            callMeBotUser: "@dr_marko",
            ntfyTopic: "marko-alarm-topic",
            fetchImpl: failingFetch
        });

        assert.equal(res.calledTelegram, false);
        assert.equal(res.pushedNtfy, false);
        assert.equal(res.errors.length, 2);
    });
});

describe("conflictDetector — detectTimeConflict", () => {
    const sampleSchedule = [
        {
            course_name: "Operative Dentistry",
            start_time: "09:00:00",
            end_time: "11:00:00",
            session_type: "Practical"
        },
        {
            course_name: "Endodontics",
            start_time: "13:00:00",
            end_time: "14:30:00",
            session_type: "Theoretical"
        }
    ];

    const sampleTasks = [
        { title: "مراجعة كويز فارما", time: "16:00:00", status: "pending" },
        { title: "مهمة خلصت", time: "18:00:00", status: "completed" },
        { title: "مهمة اتلغت", time: "19:00:00", status: "cancelled" }
    ];

    it("detects overlap with a college schedule session", () => {
        const res = detectTimeConflict({
            targetTimeHHMM: "10:15",
            daySchedule: sampleSchedule,
            dayTasks: sampleTasks
        });

        assert.equal(res.hasConflict, true);
        assert.ok(res.conflictSummary?.includes("Operative Dentistry"));
    });

    it("detects overlap with a pending task within 30-min window", () => {
        const res = detectTimeConflict({
            targetTimeHHMM: "16:15",
            daySchedule: sampleSchedule,
            dayTasks: sampleTasks
        });

        assert.equal(res.hasConflict, true);
        assert.ok(res.conflictSummary?.includes("مراجعة كويز فارما"));
    });

    it("ignores completed and cancelled tasks", () => {
        const atCompleted = detectTimeConflict({
            targetTimeHHMM: "18:00",
            daySchedule: sampleSchedule,
            dayTasks: sampleTasks
        });
        assert.equal(atCompleted.hasConflict, false);
        assert.equal(atCompleted.conflictSummary, null);

        const atCancelled = detectTimeConflict({
            targetTimeHHMM: "19:05",
            daySchedule: sampleSchedule,
            dayTasks: sampleTasks
        });
        assert.equal(atCancelled.hasConflict, false);
        assert.equal(atCancelled.conflictSummary, null);
    });

    it("returns no conflict when target slot is completely free or adjacent at boundary", () => {
        const freeSlot = detectTimeConflict({
            targetTimeHHMM: "11:00",
            durationMin: 30,
            daySchedule: sampleSchedule,
            dayTasks: sampleTasks
        });
        assert.equal(freeSlot.hasConflict, false);
        assert.equal(freeSlot.conflictSummary, null);
    });
});

describe("focus command — parseFocusCommandArgs & setupFocusCommands", () => {
    it("defaults to 25 minutes and default Arabic topic when no args provided", async () => {
        const { parseFocusCommandArgs } = await import("../src/commands/focus");
        const res = parseFocusCommandArgs("/focus");
        assert.deepEqual(res, {
            minutes: 25,
            topic: "جلسة تركيز ومذاكرة",
            ringOnDone: false
        });
    });

    it("parses custom minutes, topic, and Arabic ring keyword", async () => {
        const { parseFocusCommandArgs } = await import("../src/commands/focus");
        const res = parseFocusCommandArgs("/focus 45 مذاكرة إندو رن");
        assert.equal(res.minutes, 45);
        assert.equal(res.ringOnDone, true);
        assert.equal(res.topic, "مذاكرة إندو");
    });

    it("clamps duration strictly to [5, 180] and detects English ring/call", async () => {
        const { parseFocusCommandArgs } = await import("../src/commands/focus");
        assert.equal(parseFocusCommandArgs("/focus 2 quick review").minutes, 5);
        assert.equal(parseFocusCommandArgs("/focus 300 marathon study ring").minutes, 180);
        assert.equal(parseFocusCommandArgs("/focus 300 marathon study ring").ringOnDone, true);
        assert.equal(parseFocusCommandArgs("/focus 30 operative call").ringOnDone, true);
    });

    it("registers admin-gated /focus and /calltest commands and shows setup guide when unconfigured", async () => {
        const { setupFocusCommands } = await import("../src/commands/focus");
        const commands = new Map<string, (ctx: any) => Promise<any>>();

        const fakeBot = {
            command(name: string, handler: (ctx: any) => Promise<any>) {
                commands.set(name, handler);
            }
        } as unknown as Bot;

        setupFocusCommands(fakeBot);
        assert.ok(commands.has("focus"), "Missing /focus command");
        assert.ok(commands.has("calltest"), "Missing /calltest command");

        const savedUser = process.env.CALLMEBOT_USER;
        const savedTopic = process.env.NTFY_TOPIC;
        delete process.env.CALLMEBOT_USER;
        delete process.env.NTFY_TOPIC;

        try {
            let replyText = "";
            await commands.get("calltest")!({
                from: { id: 5785296270 },
                async reply(text: string) {
                    replyText = text;
                }
            });

            assert.ok(replyText.includes("@CallMeBot_txtbot"));
            assert.ok(replyText.includes("CALLMEBOT_USER"));
            assert.ok(replyText.includes("NTFY_TOPIC"));
        } finally {
            if (savedUser !== undefined) process.env.CALLMEBOT_USER = savedUser;
            if (savedTopic !== undefined) process.env.NTFY_TOPIC = savedTopic;
        }
    });
});
