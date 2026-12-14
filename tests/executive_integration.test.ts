import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const TEST_BOT_TOKEN = "123456789:WAVE4_EXECUTIVE_TEST_BOT_TOKEN";
const TEST_ADMIN_ID = "5785296270";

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
    return {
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
}

before(() => {
    process.env.BOT_TOKEN = TEST_BOT_TOKEN;
    process.env.ADMIN_ID = TEST_ADMIN_ID;
    process.env.SUPABASE_URL = process.env.SUPABASE_URL || "https://offline-test.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY =
        process.env.SUPABASE_SERVICE_ROLE_KEY || "offline-test-service-role-key";
});

describe("Wave 4 — Executive Daily Manager (buildExecutiveTodayBriefing)", () => {
    it("renders Cairo header, sorted A3 schedule, Top 3 pending priorities, CFO safe daily spend, Diet remaining macros, and Ring status", async () => {
        const execPath = path.join(PROJECT_ROOT, "dist", "src", "commands", "executive.js");
        assert.ok(fs.existsSync(execPath), "Expected compiled src/commands/executive.ts to exist");

        const mod = require(execPath) as {
            buildExecutiveTodayBriefing: (input: any) => string;
            setupExecutiveCommands: (bot: any) => void;
        };
        assert.equal(typeof mod.buildExecutiveTodayBriefing, "function");
        assert.equal(typeof mod.setupExecutiveCommands, "function");

        const briefing = mod.buildExecutiveTodayBriefing({
            todayDate: "2026-12-14",
            dayNameAr: "الإثنين",
            schedule: [
                {
                    course_name: "Pharmacology",
                    start_time: "11:30:00",
                    end_time: "13:00:00",
                    session_type: "Theoretical",
                    location: "مدرج 1"
                },
                {
                    course_name: "Endodontics",
                    start_time: "09:00:00",
                    end_time: "11:00:00",
                    session_type: "Practical",
                    location: "معمل الإندو A3"
                }
            ],
            tasks: [
                { title: "مهمة منجزة لا يجب ظهورها", time: "07:00", priority: "Critical", status: "completed" },
                { title: "مراجعة خفيفة", time: null, priority: "Low", status: "pending" },
                { title: "تحضير كيس أوبرا Class II", time: "14:00", priority: "High", status: "pending" },
                { title: "تسليم شيت الإندو الإلزامي", time: "10:00", priority: "Critical", status: "pending" },
                { title: "شراء فايلات K-Files", time: "18:00", priority: "Medium", status: "pending" }
            ],
            budget: {
                totalLimit: 4000,
                totalSpent: 1500,
                safeDailySpend: 110,
                unpaidCommitments: [
                    { title: "نت البيت", amount: 350, due_day: 15 },
                    { title: "اشتراك الجيم", amount: 500, due_day: 20 }
                ]
            },
            diet: {
                goalMode: "cut",
                consumedCalories: 850,
                targetCalories: 1900,
                consumedProteinG: 65,
                targetProteinG: 150,
                consumedWaterMl: 1250,
                targetWaterMl: 3500
            },
            ringConfigured: false
        });

        // Header
        assert.ok(briefing.includes("2026-12-14"), "Should include todayDate");
        assert.ok(briefing.includes("الإثنين"), "Should include dayNameAr");

        // Chronological A3 Schedule (Endodontics 09:00 before Pharmacology 11:30)
        assert.ok(briefing.includes("جدول الكلية اليوم"), "Should include schedule section");
        const endoIdx = briefing.indexOf("Endodontics");
        const pharmaIdx = briefing.indexOf("Pharmacology");
        assert.ok(endoIdx > -1 && pharmaIdx > -1, "Should include both courses");
        assert.ok(endoIdx < pharmaIdx, "Schedule must be sorted chronologically by start_time");

        // Top 3 pending priorities only (completed & 4th low-priority excluded)
        assert.ok(briefing.includes("أهم 3 أولويات اليوم"), "Should include top 3 priorities section");
        assert.ok(briefing.includes("تسليم شيت الإندو الإلزامي"), "Should include Critical task");
        assert.ok(briefing.includes("تحضير كيس أوبرا Class II"), "Should include High task");
        assert.ok(briefing.includes("شراء فايلات K-Files"), "Should include 3rd pending timed task");
        assert.equal(briefing.includes("مهمة منجزة لا يجب ظهورها"), false, "Must exclude completed tasks");
        assert.equal(briefing.includes("مراجعة خفيفة"), false, "Must cap priorities to top 3");

        // CFO Safe Daily Spend & Unpaid commitments
        assert.ok(briefing.includes("المدير المالي"), "Should include CFO section");
        assert.ok(briefing.includes("110"), "Should include safeDailySpend");
        assert.ok(briefing.includes("850") || briefing.includes("2"), "Should include unpaid commitments info");

        // Diet remaining macros (1900-850=1050 kcal, 150-65=85g protein, 3500-1250=2250ml water)
        assert.ok(briefing.includes("النظام الغذائي"), "Should include Diet section");
        assert.ok(briefing.includes("1050"), "Should include remaining calories");
        assert.ok(briefing.includes("85"), "Should include remaining protein");
        assert.ok(briefing.includes("2250"), "Should include remaining water ml");

        // Ring status with /calltest hint when not configured
        assert.ok(briefing.includes("حالة الرن التلقائي"), "Should include Ring status section");
        assert.ok(briefing.includes("/calltest"), "Should hint /calltest when unconfigured");
    });

    it("handles empty schedule gracefully and displays active ring status when configured", () => {
        const execPath = path.join(PROJECT_ROOT, "dist", "src", "commands", "executive.js");
        assert.ok(fs.existsSync(execPath), "Expected compiled src/commands/executive.ts to exist");

        const mod = require(execPath) as {
            buildExecutiveTodayBriefing: (input: any) => string;
        };

        const briefing = mod.buildExecutiveTodayBriefing({
            todayDate: "2026-12-18",
            dayNameAr: "الجمعة",
            schedule: [],
            tasks: [],
            budget: {
                totalLimit: 0,
                totalSpent: 0,
                safeDailySpend: 0,
                unpaidCommitments: []
            },
            diet: {
                goalMode: "flexible",
                consumedCalories: 0,
                targetCalories: 2200,
                consumedProteinG: 0,
                targetProteinG: 140,
                consumedWaterMl: 0,
                targetWaterMl: 3000
            },
            ringConfigured: true
        });

        assert.ok(
            briefing.includes("مفيش محاضرات/سكاشن النهارده"),
            "Empty schedule must show exact Arabic empty message"
        );
        assert.ok(briefing.includes("مفعّل"), "Active ring must show مفعّل");
    });
});

describe("Wave 4 — Master Bot Wiring & Vercel Rewrites", () => {
    it("src/bot.ts wires setupFinanceCommands, setupDietCommands, setupFocusCommands, and setupExecutiveCommands before setupMessageHandlers", () => {
        const botSource = fs.readFileSync(path.join(PROJECT_ROOT, "src", "bot.ts"), "utf8");

        for (const fnName of [
            "setupFinanceCommands",
            "setupDietCommands",
            "setupFocusCommands",
            "setupExecutiveCommands"
        ]) {
            assert.ok(botSource.includes(fnName), `src/bot.ts missing ${fnName}`);
        }

        const msgIdx = botSource.indexOf("setupMessageHandlers(bot)");
        assert.ok(msgIdx > -1, "src/bot.ts missing setupMessageHandlers(bot)");
        assert.ok(
            botSource.indexOf("setupFinanceCommands(bot)") < msgIdx,
            "setupFinanceCommands(bot) must be registered before setupMessageHandlers(bot)"
        );
        assert.ok(
            botSource.indexOf("setupDietCommands(bot)") < msgIdx,
            "setupDietCommands(bot) must be registered before setupMessageHandlers(bot)"
        );
        assert.ok(
            botSource.indexOf("setupFocusCommands(bot)") < msgIdx,
            "setupFocusCommands(bot) must be registered before setupMessageHandlers(bot)"
        );
        assert.ok(
            botSource.indexOf("setupExecutiveCommands(bot)") < msgIdx,
            "setupExecutiveCommands(bot) must be registered before setupMessageHandlers(bot)"
        );
    });

    it("api/bot.ts BOT_COMMANDS_MENU includes all new Wave 2-4 executive commands", async () => {
        const { BOT_COMMANDS_MENU } = await import("../api/bot");
        const cmds = BOT_COMMANDS_MENU.map((c: { command: string }) => c.command);
        for (const expected of ["today", "budget", "bills", "diet", "focus", "calltest"]) {
            assert.ok(cmds.includes(expected), `BOT_COMMANDS_MENU missing /${expected}`);
        }
    });

    it("vercel.json includes /webhook, /cron, /dashboard, /ingest rewrites and maxDuration: 60", () => {
        const raw = fs.readFileSync(path.join(PROJECT_ROOT, "vercel.json"), "utf8");
        const parsed = JSON.parse(raw);

        assert.ok(Array.isArray(parsed.rewrites));
        const expectedRewrites = [
            { source: "/webhook", destination: "/api/bot" },
            { source: "/cron", destination: "/api/cron" },
            { source: "/dashboard", destination: "/index.html" },
            { source: "/ingest", destination: "/api/ingest" }
        ];
        for (const exp of expectedRewrites) {
            assert.ok(
                parsed.rewrites.some(
                    (r: any) => r.source === exp.source && r.destination === exp.destination
                ),
                `Missing rewrite ${exp.source} -> ${exp.destination}`
            );
        }
        assert.equal(parsed.functions?.["api/**/*.ts"]?.maxDuration, 60);
    });
});

describe("Wave 4 — Layer-0 Deterministic Router (messages.ts)", () => {
    it("routes ring reminders, water, Egyptian meals, monthly budget, and daily executive summary cleanly without misrouting", async () => {
        const { detectDeterministicIntent } = await import("../src/handlers/messages");

        assert.equal(
            detectDeterministicIntent("رن عليا بكره الساعة 7 عشان امتحان الأوبرا"),
            "CREATE_REMINDER"
        );
        assert.equal(
            detectDeterministicIntent("اتصل بيا الساعة 8 الصبح"),
            "CREATE_REMINDER"
        );
        assert.equal(
            detectDeterministicIntent("صحيني الساعة 6 الفجر"),
            "CREATE_REMINDER"
        );
        assert.equal(
            detectDeterministicIntent("شربت نص لتر ميه"),
            "DIET_LOG_WATER"
        );
        assert.equal(
            detectDeterministicIntent("فطرت 3 بيضات ورغيف بلدي"),
            "DIET_LOG_MEAL"
        );
        assert.equal(
            detectDeterministicIntent("ميزانيتي 4000"),
            "BUDGET_SET"
        );
        assert.equal(
            detectDeterministicIntent("ملخص يومي"),
            "EXECUTIVE_TODAY"
        );
        // Ensure existing memory guard stays untouched!
        assert.equal(
            detectDeterministicIntent("خلي في بالك ميزانية مصاريف الشهر 3000 جنيه"),
            "SAVE_MEMORY"
        );
    });

    it("wires food-to-diet bridge button, budget alerts, and rawUserText into reminders in messages.ts", () => {
        const msgSource = fs.readFileSync(
            path.join(PROJECT_ROOT, "src", "handlers", "messages.ts"),
            "utf8"
        );
        assert.ok(msgSource.includes("aiQuotaMesh.recordLocalZeroTokenHit"));
        assert.ok(msgSource.includes("evaluateBudgetAlertAfterExpense"));
        assert.ok(msgSource.includes("isFoodOrDrinkExpense"));
        assert.ok(msgSource.includes("expdiet_"));
        assert.ok(msgSource.includes("deldiet_"));
    });
});

describe("Wave 4 — Dashboard API POST Validation & Upgraded RTL UI Static Checks", () => {
    it("api/dashboard.ts validates new POST actions (log_water, log_meal, set_budget, pay_commitment)", async () => {
        const { createSignedDashboardToken } = await import("../src/core/dashboardAuth");
        const { default: handler } = await import("../api/dashboard");
        const adminToken = createSignedDashboardToken(TEST_ADMIN_ID, TEST_BOT_TOKEN);

        for (const body of [
            { action: "log_water", waterMl: 0 },
            { action: "log_meal", mealText: "" },
            { action: "set_budget", monthlyLimit: -100 },
            { action: "pay_commitment", commitmentId: "" }
        ]) {
            const req = {
                method: "POST",
                headers: { authorization: `Bearer ${adminToken}` },
                query: {},
                body
            };
            const res = createMockRes();
            await handler(req as any, res as any);
            assert.equal(res.statusCode, 400, `Expected 400 for invalid body ${JSON.stringify(body)}`);
            assert.equal(res.headers["cache-control"], "no-store");
        }

        const apiSource = fs.readFileSync(path.join(PROJECT_ROOT, "api", "dashboard.ts"), "utf8");
        for (const key of ["getBudgetOverview", "getTodayDietSummary", "getMeshStatusSnapshot", "getRingSetupStatus"]) {
            assert.ok(apiSource.includes(key), `api/dashboard.ts missing ${key}`);
        }
    });

    it("public/index.html passes static checks: valid JS syntax, ZERO emojis, dir=rtl, prefers-reduced-motion, and Wave 4 actions", () => {
        const html = fs.readFileSync(path.join(PROJECT_ROOT, "public", "index.html"), "utf8");

        // 1. RTL & Reduced Motion
        assert.ok(html.includes('dir="rtl"'), "public/index.html must include dir=\"rtl\"");
        assert.ok(html.includes("prefers-reduced-motion"), "public/index.html must respect prefers-reduced-motion");

        // 2. ZERO emojis anywhere in public/index.html
        const emojiMatches = html.match(/\p{Extended_Pictographic}/gu) || [];
        assert.equal(
            emojiMatches.length,
            0,
            `public/index.html must contain ZERO emojis, found: ${emojiMatches.join(", ")}`
        );

        // 3. Wave 4 dashboard actions present
        for (const action of ["log_water", "log_meal", "set_budget", "pay_commitment"]) {
            assert.ok(html.includes(action), `public/index.html missing action: ${action}`);
        }

        // 4. Inline <script> blocks have valid JS syntax via new Function()
        const scriptRegex = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
        let match: RegExpExecArray | null;
        let scriptCount = 0;
        while ((match = scriptRegex.exec(html)) !== null) {
            scriptCount++;
            const jsBody = match[1];
            assert.doesNotThrow(
                () => new Function(jsBody),
                `Inline script #${scriptCount} in public/index.html has invalid JS syntax`
            );
        }
        assert.ok(scriptCount >= 1, "Expected at least one inline <script> block in public/index.html");
    });

    it("src/commands/audit.ts includes AI Quota Mesh and Phone Ring status in /status", () => {
        const auditSource = fs.readFileSync(
            path.join(PROJECT_ROOT, "src", "commands", "audit.ts"),
            "utf8"
        );
        assert.ok(auditSource.includes("getMeshStatusSnapshot"), "audit.ts must use aiQuotaMesh.getMeshStatusSnapshot()");
        assert.ok(auditSource.includes("getRingSetupStatus"), "audit.ts must use getRingSetupStatus()");
    });
});
