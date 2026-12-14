import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { Bot } from "grammy";

import {
    createSignedDashboardToken,
    verifySignedDashboardToken
} from "../src/core/dashboardAuth";

const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const TEST_BOT_TOKEN = "123456789:INTEGRATION_TEST_BOT_TOKEN_DENTAL_OS";
const TEST_ADMIN_ID = "5785296270";
const TEST_NON_ADMIN_ID = "9988776655";

interface MockRes {
    statusCode: number;
    headers: Record<string, string>;
    jsonBody: any;
    textBody: string | null;
    writableEnded: boolean;
    setHeader(name: string, value: string): MockRes;
    status(code: number): MockRes;
    json(payload: any): MockRes;
    send(payload: any): MockRes;
}

function createMockRes(): MockRes {
    const res: MockRes = {
        statusCode: 200,
        headers: {},
        jsonBody: null,
        textBody: null,
        writableEnded: false,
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
            this.writableEnded = true;
            return this;
        },
        send(payload: any) {
            this.textBody = typeof payload === "string" ? payload : JSON.stringify(payload);
            this.writableEnded = true;
            return this;
        }
    };
    return res;
}

import type { LiveDbSnapshot } from "../src/supabase";

async function loadDashboardHandler() {
    const mod = await import("../api/dashboard");
    return mod.default;
}

before(() => {
    process.env.BOT_TOKEN = TEST_BOT_TOKEN;
    process.env.ADMIN_ID = TEST_ADMIN_ID;
    process.env.SUPABASE_URL = process.env.SUPABASE_URL || "https://offline-test.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY =
        process.env.SUPABASE_SERVICE_ROLE_KEY || "offline-test-service-role-key";
});

describe("Integration Wiring — api/dashboard.ts Security & Validation", () => {
    it("returns 401 on missing credentials with Cache-Control: no-store", async () => {
        const handler = await loadDashboardHandler();
        const req = { method: "GET", headers: {}, query: {} };
        const res = createMockRes();

        await handler(req as any, res as any);

        assert.equal(res.statusCode, 401);
        assert.equal(res.headers["cache-control"], "no-store");
        assert.ok(res.jsonBody?.error);
    });

    it("returns 403 on valid signed token belonging to a non-admin user", async () => {
        const handler = await loadDashboardHandler();
        const nonAdminToken = createSignedDashboardToken(TEST_NON_ADMIN_ID, TEST_BOT_TOKEN);
        const req = {
            method: "GET",
            headers: { authorization: `Bearer ${nonAdminToken}` },
            query: {}
        };
        const res = createMockRes();

        await handler(req as any, res as any);

        assert.equal(res.statusCode, 403);
        assert.equal(res.headers["cache-control"], "no-store");
        assert.ok(res.jsonBody?.error);
    });

    it("returns 400 on valid admin token with an invalid POST action", async () => {
        const handler = await loadDashboardHandler();
        const adminToken = createSignedDashboardToken(TEST_ADMIN_ID, TEST_BOT_TOKEN);
        const req = {
            method: "POST",
            headers: { authorization: `Bearer ${adminToken}` },
            query: {},
            body: { action: "not_a_real_action" }
        };
        const res = createMockRes();

        await handler(req as any, res as any);

        assert.equal(res.statusCode, 400);
        assert.equal(res.headers["cache-control"], "no-store");
        assert.ok(res.jsonBody?.error);
    });

    it("returns 400 on valid admin token when POST actions omit required params", async () => {
        const handler = await loadDashboardHandler();
        const adminToken = createSignedDashboardToken(TEST_ADMIN_ID, TEST_BOT_TOKEN);

        for (const body of [
            { action: "complete_task" },
            { action: "add_memory", memoryType: "Personal Note", memoryValue: "" },
            { action: "delete_memory" }
        ]) {
            const req = {
                method: "POST",
                headers: {},
                query: { token: adminToken },
                body
            };
            const res = createMockRes();
            await handler(req as any, res as any);
            assert.equal(res.statusCode, 400, `Expected 400 for body ${JSON.stringify(body)}`);
            assert.equal(res.headers["cache-control"], "no-store");
        }
    });

    it("returns 405 on unsupported HTTP methods with valid admin token", async () => {
        const handler = await loadDashboardHandler();
        const adminToken = createSignedDashboardToken(TEST_ADMIN_ID, TEST_BOT_TOKEN);
        const req = {
            method: "DELETE",
            headers: { authorization: `Bearer ${adminToken}` },
            query: {}
        };
        const res = createMockRes();

        await handler(req as any, res as any);

        assert.equal(res.statusCode, 405);
        assert.equal(res.headers["cache-control"], "no-store");
        assert.equal(res.headers["allow"], "GET, POST");
    });
});

describe("Integration Wiring — formatSnapshotForPrompt Active Memories", () => {
    it("renders active user memories cleanly and never leaks EVENING_WRAPUP_* or MORNING_BRIEFING_*", async () => {
        const { formatSnapshotForPrompt } = await import("../src/supabase");

        const snapshot: LiveDbSnapshot = {
            todayDate: "2026-12-06",
            dayNameAr: "الأحد",
            pendingTasksToday: [],
            completedTasksTodayCount: 2,
            todaySchedule: [],
            upcomingAcademicEvents: [],
            totalXp: 240,
            todayExpensesTotal: 150,
            monthExpensesTotal: 1200,
            activeMemories: [
                {
                    id: "cron-1",
                    memory_type: "EVENING_WRAPUP_2026-12-06",
                    memory_value: "SENT"
                },
                {
                    id: "cron-2",
                    memory_type: "MORNING_BRIEFING_2026-12-06",
                    memory_value: "SENT"
                },
                {
                    id: "mem-1",
                    memory_type: "Clinical Preference",
                    memory_value: "دكتور الأوبرا بيحب كلاس 2 بعمق 1.5mm"
                },
                {
                    id: "mem-2",
                    memory_type: "Study Habit",
                    memory_value: "أفضل وقت للمذاكرة بعد الفجر"
                }
            ]
        };

        const formatted = formatSnapshotForPrompt(snapshot);

        assert.ok(formatted.includes("دكتور الأوبرا بيحب كلاس 2 بعمق 1.5mm"));
        assert.ok(formatted.includes("أفضل وقت للمذاكرة بعد الفجر"));
        assert.equal(formatted.includes("EVENING_WRAPUP"), false);
        assert.equal(formatted.includes("MORNING_BRIEFING"), false);
    });
});

describe("Integration Wiring — Config, Bot & Webhook Source Verification", () => {
    it("vercel.json parses cleanly and defines /webhook, /cron, /dashboard rewrites and maxDuration 60", () => {
        const raw = fs.readFileSync(path.join(PROJECT_ROOT, "vercel.json"), "utf8");
        const parsed = JSON.parse(raw);

        assert.ok(Array.isArray(parsed.rewrites));
        assert.ok(
            parsed.rewrites.some(
                (r: any) => r.source === "/webhook" && r.destination === "/api/bot"
            ),
            "Missing /webhook -> /api/bot rewrite"
        );
        assert.ok(
            parsed.rewrites.some(
                (r: any) => r.source === "/cron" && r.destination === "/api/cron"
            ),
            "Missing /cron -> /api/cron rewrite"
        );
        assert.ok(
            parsed.rewrites.some(
                (r: any) => r.source === "/dashboard" && r.destination === "/index.html"
            ),
            "Missing /dashboard -> /index.html rewrite"
        );
        assert.equal(parsed.functions?.["api/**/*.ts"]?.maxDuration, 60);
        assert.ok(Array.isArray(parsed.crons) && parsed.crons.length >= 1);
    });

    it("src/bot.ts wires autoRetry and setupQuizCommands", () => {
        const botSource = fs.readFileSync(path.join(PROJECT_ROOT, "src", "bot.ts"), "utf8");
        assert.ok(botSource.includes("autoRetry"), "src/bot.ts must import and use autoRetry");
        assert.ok(
            botSource.includes("bot.api.config.use(autoRetry())"),
            "src/bot.ts must register bot.api.config.use(autoRetry())"
        );
        assert.ok(
            botSource.includes("setupQuizCommands"),
            "src/bot.ts must import and invoke setupQuizCommands"
        );
    });

    it("api/bot.ts wires claimProcessedUpdate and full BOT_COMMANDS_MENU", async () => {
        const apiBotSource = fs.readFileSync(path.join(PROJECT_ROOT, "api", "bot.ts"), "utf8");
        assert.ok(
            apiBotSource.includes("claimProcessedUpdate"),
            "api/bot.ts must import and call claimProcessedUpdate"
        );

        const apiBotMod = await import("../api/bot");
        const commands = apiBotMod.BOT_COMMANDS_MENU.map((c: { command: string }) => c.command);
        for (const expected of [
            "todo",
            "dashboard",
            "quiz",
            "remember",
            "memories",
            "req",
            "plan",
            "review",
            "weekly",
            "monthly",
            "achievements",
            "menu",
            "status",
            "ping"
        ]) {
            assert.ok(
                commands.includes(expected),
                `BOT_COMMANDS_MENU missing command: ${expected}`
            );
        }
    });
});

describe("Integration Wiring — General Commands & Layer-1 Memory Router", () => {
    it("setupGeneralCommands registers /dashboard, /remember, /memories, and delmem_ callback", async () => {
        const { setupGeneralCommands } = await import("../src/commands/general");
        const commands = new Map<string, (ctx: any) => Promise<any>>();
        const callbacks: Array<{ pattern: RegExp; handler: (ctx: any) => Promise<any> }> = [];

        const fakeBot = {
            command(name: string, handler: (ctx: any) => Promise<any>) {
                commands.set(name, handler);
            },
            callbackQuery(pattern: RegExp, handler: (ctx: any) => Promise<any>) {
                callbacks.push({ pattern, handler });
            }
        } as unknown as Bot;

        setupGeneralCommands(fakeBot);

        assert.ok(commands.has("dashboard"), "Missing /dashboard command");
        assert.ok(commands.has("remember"), "Missing /remember command");
        assert.ok(commands.has("memories"), "Missing /memories command");
        assert.ok(
            callbacks.some((c) => c.pattern.test("delmem_abc-123")),
            "Missing delmem_ callback handler"
        );

        // Verify /dashboard issues a valid signed token + web_app & url buttons for admin
        let replyMarkup: any = null;
        await commands.get("dashboard")!({
            from: { id: Number(TEST_ADMIN_ID) },
            async reply(_text: string, opts: any) {
                replyMarkup = opts?.reply_markup;
            }
        });

        const flatButtons = (replyMarkup?.inline_keyboard || []).flat();
        const webAppBtn = flatButtons.find((b: any) => b.web_app?.url);
        const browserBtn = flatButtons.find((b: any) => typeof b.url === "string");

        assert.ok(webAppBtn, "Expected web_app inline button from /dashboard");
        assert.ok(browserBtn, "Expected fallback browser URL button from /dashboard");
        assert.equal(webAppBtn.web_app.url, browserBtn.url);

        const parsedUrl = new URL(webAppBtn.web_app.url);
        assert.equal(parsedUrl.pathname, "/dashboard");
        const token = parsedUrl.searchParams.get("token");
        assert.ok(token, "Expected signed token query parameter");

        const verification = verifySignedDashboardToken(token!, TEST_BOT_TOKEN);
        assert.equal(verification.valid, true);
        assert.equal(verification.telegramId, TEST_ADMIN_ID);

        // Verify /start syncs the full 14-command menu and updated quick keyboard
        let registeredCommands: Array<{ command: string; description: string }> = [];
        let startKeyboard: Array<Array<{ text: string }>> = [];
        await commands.get("start")!({
            api: {
                async setMyCommands(cmds: Array<{ command: string; description: string }>) {
                    registeredCommands = cmds;
                }
            },
            async reply(_text: string, opts: any) {
                startKeyboard = opts?.reply_markup?.keyboard || [];
            }
        });
        const { BOT_COMMANDS_MENU } = await import("../api/bot");
        assert.deepEqual(
            registeredCommands.map((c) => c.command),
            BOT_COMMANDS_MENU.map((c) => c.command)
        );
        const flatKeys = startKeyboard.flat().map((k) => k.text);
        assert.ok(flatKeys.includes("/dashboard"), "Reply keyboard must include /dashboard");
        assert.ok(flatKeys.includes("/quiz"), "Reply keyboard must include /quiz");
    });

    it("messages.ts Layer-1 deterministic router detects SAVE_MEMORY and RECALL_MEMORIES before expense regexes", async () => {
        const { detectDeterministicIntent } = await import("../src/handlers/messages");
        assert.equal(typeof detectDeterministicIntent, "function");

        assert.equal(
            detectDeterministicIntent("افتكر إن دكتور الأوبرا بيحب كلاس 2 بعمق 1.5mm"),
            "SAVE_MEMORY"
        );
        assert.equal(
            detectDeterministicIntent("خلي في بالك ميزانية مصاريف الشهر 3000 جنيه"),
            "SAVE_MEMORY"
        );
        assert.equal(
            detectDeterministicIntent("فاكر إيه عني؟"),
            "RECALL_MEMORIES"
        );
    });
});
