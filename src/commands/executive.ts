// src/commands/executive.ts
// Daily Executive Manager (/today): Cairo Time-Blocked Command Center combining A3 Schedule, Top 3 Priorities, Smart CFO, Flexible Diet & Phone-Ring Status

import { Bot } from "grammy";
import { isAuthorizedAdmin } from "../core/config";
import {
    formatTimeToArabic12h,
    getCairoDayNameAr,
    getCairoDayOfWeek,
    getCurrentDateStr
} from "../core/timezone";
import { getScheduleForDay } from "../db/schedule";
import { getTodaysTasks } from "../db/tasks";
import { getBudgetOverview } from "../db/finance";
import { DIET_GOAL_PRESETS, getTodayDietSummary } from "../db/diet";
import { getRingSetupStatus } from "../services/ringEngine";

export interface ExecutiveTodayInput {
    todayDate: string;
    dayNameAr: string;
    schedule: Array<{
        course_name: string;
        start_time: string;
        end_time: string;
        session_type: string;
        location?: string | null;
    }>;
    tasks: Array<{
        title: string;
        time?: string | null;
        priority: string;
        status: string;
    }>;
    budget: {
        totalLimit: number;
        totalSpent: number;
        safeDailySpend: number;
        unpaidCommitments: Array<{ title: string; amount: number; due_day: number }>;
    };
    diet: {
        goalMode: string;
        consumedCalories: number;
        targetCalories: number;
        consumedProteinG: number;
        targetProteinG: number;
        consumedWaterMl: number;
        targetWaterMl: number;
    };
    ringConfigured: boolean;
}

const MODE_LABELS_AR: Record<string, string> = {
    flexible: "مرن",
    cut: "تنشيف",
    bulk: "تضخيم",
    maintain: "تثبيت"
};

function priorityWeight(priority: string | null | undefined): number {
    switch (String(priority || "").trim().toLowerCase()) {
        case "critical":
            return 0;
        case "high":
            return 1;
        case "medium":
            return 2;
        case "low":
            return 3;
        default:
            return 2;
    }
}

function priorityBadge(priority: string | null | undefined): string {
    switch (String(priority || "").trim().toLowerCase()) {
        case "critical":
            return "🔴";
        case "high":
            return "🟠";
        case "medium":
            return "🔵";
        default:
            return "⚪";
    }
}

function normalizeTimeForSort(time?: string | null): string {
    const raw = String(time || "").trim();
    if (!raw) return "99:99";
    const match = raw.match(/^(\d{1,2}):(\d{2})/);
    if (!match) return "99:99";
    return `${match[1].padStart(2, "0")}:${match[2]}`;
}

/**
 * Pure renderer for Dr. Marko's Cairo Time-Blocked Executive Command Center (/today).
 */
export function buildExecutiveTodayBriefing(input: ExecutiveTodayInput): string {
    const lines: string[] = [
        `🧭 **غرفة القيادة اليومية — ${input.dayNameAr} (${input.todayDate})**`,
        ""
    ];

    // 1. A3 College Schedule (chronological)
    lines.push("🏛️ **جدول الكلية اليوم (Group A3):**");
    const sortedSchedule = [...(input.schedule || [])].sort((a, b) =>
        normalizeTimeForSort(a.start_time).localeCompare(normalizeTimeForSort(b.start_time))
    );

    if (sortedSchedule.length === 0) {
        lines.push("• مفيش محاضرات/سكاشن النهارده — يوم ممتاز للمذاكرة أو الراحة.");
    } else {
        for (const s of sortedSchedule) {
            const start = formatTimeToArabic12h(s.start_time) || s.start_time;
            const end = formatTimeToArabic12h(s.end_time) || s.end_time;
            const isPractical = /practical|lab|clinic|section|عملي|سكشن/i.test(
                String(s.session_type || "")
            );
            const typeLabel = isPractical ? "عملي/سكشن" : "نظري";
            const locPart = s.location ? ` | 📍 ${s.location}` : "";
            lines.push(`• ${start} - ${end}: **${s.course_name}** (${typeLabel}${locPart})`);
        }
    }

    // 2. Top 3 Pending Priorities (sorted by Critical/High + timed first)
    lines.push("", "🎯 **أهم 3 أولويات اليوم:**");
    const pendingTasks = (input.tasks || []).filter((t) => {
        const st = String(t.status || "pending").toLowerCase();
        return st !== "completed" && st !== "cancelled";
    });

    const sortedTasks = [...pendingTasks].sort((a, b) => {
        const pa = priorityWeight(a.priority);
        const pb = priorityWeight(b.priority);
        if (pa !== pb) return pa - pb;

        const aHasTime = Boolean(a.time && String(a.time).trim());
        const bHasTime = Boolean(b.time && String(b.time).trim());
        if (aHasTime !== bHasTime) return aHasTime ? -1 : 1;

        return normalizeTimeForSort(a.time).localeCompare(normalizeTimeForSort(b.time));
    });

    const top3 = sortedTasks.slice(0, 3);
    if (top3.length === 0) {
        lines.push("• مفيش مهام متبقية النهارده — كل حاجة تمام!");
    } else {
        top3.forEach((task, idx) => {
            const badge = priorityBadge(task.priority);
            const timePart = task.time ? ` (${formatTimeToArabic12h(task.time) || task.time})` : "";
            lines.push(`${idx + 1}. ${badge} ${task.title}${timePart}`);
        });
        if (pendingTasks.length > 3) {
            lines.push(`• ولسه فيه ${pendingTasks.length - 3} مهام تانية في /todo`);
        }
    }

    // 3. Smart CFO Financial Summary
    lines.push("", "💰 **المدير المالي (Smart CFO):**");
    const safeDaily = Math.max(0, Math.round(Number(input.budget?.safeDailySpend) || 0));
    const totalLimit = Math.max(0, Math.round(Number(input.budget?.totalLimit) || 0));
    const totalSpent = Math.max(0, Math.round(Number(input.budget?.totalSpent) || 0));
    const unpaid = Array.isArray(input.budget?.unpaidCommitments)
        ? input.budget.unpaidCommitments
        : [];

    if (totalLimit > 0) {
        lines.push(
            `• المصروف اليومي الآمن: **${safeDaily} ج.م/يوم** (صرفت ${totalSpent} / ${totalLimit} ج.م)`
        );
    } else {
        lines.push(
            `• المصروف اليومي الآمن: **${safeDaily} ج.م/يوم** (حدد ميزانيتك بـ /budget 4000)`
        );
    }

    if (unpaid.length > 0) {
        const unpaidTotal = Math.round(unpaid.reduce((sum, c) => sum + (Number(c.amount) || 0), 0));
        lines.push(`• التزامات غير مدفوعة: **${unpaid.length}** بإجمالي **${unpaidTotal} ج.م** (/bills)`);
    }

    // 4. Flexible Diet & Hydration Remaining
    lines.push("", "🥗 **النظام الغذائي:**");
    const d = input.diet;
    const modeAr = MODE_LABELS_AR[String(d?.goalMode || "flexible").toLowerCase()] || "مرن";
    const remainingKcal = Math.max(
        0,
        Math.round((Number(d?.targetCalories) || 0) - (Number(d?.consumedCalories) || 0))
    );
    const remainingProtein = Math.max(
        0,
        Math.round(((Number(d?.targetProteinG) || 0) - (Number(d?.consumedProteinG) || 0)) * 10) /
            10
    );
    const remainingWaterMl = Math.max(
        0,
        Math.round((Number(d?.targetWaterMl) || 0) - (Number(d?.consumedWaterMl) || 0))
    );

    lines.push(
        `• النظام: ${modeAr} | المتبقي: **${remainingKcal} kcal** • **${remainingProtein}g بروتين** • **${remainingWaterMl}ml ميه**`
    );

    // 5. Phone-Ring Escalation Status
    lines.push("", "📞 **حالة الرن التلقائي:**");
    if (input.ringConfigured) {
        lines.push("• مفعّل وجاهز للامتحانات والتنبيهات العاجلة ✅");
    } else {
        lines.push("• غير مفعّل حالياً — فعّله مجاناً في 10 ثواني عبر `/calltest`");
    }

    return lines.join("\n");
}

/**
 * Fetches all executive data in parallel with graceful degradation if new tables are not migrated yet.
 */
export async function fetchExecutiveTodayBriefing(userId: string): Promise<string> {
    const todayDate = getCurrentDateStr();
    const dayNameAr = getCairoDayNameAr();
    const dow = getCairoDayOfWeek();

    const defaultDiet = DIET_GOAL_PRESETS.flexible;

    const [schedule, tasks, budgetOverview, dietSummary] = await Promise.all([
        getScheduleForDay(userId, dow).catch(() => []),
        getTodaysTasks(userId, todayDate).catch(() => []),
        getBudgetOverview(userId).catch(() => ({
            totalLimit: 0,
            totalSpent: 0,
            safeDailySpend: 0,
            unpaidCommitments: []
        })),
        getTodayDietSummary(userId).catch(() => ({
            profile: {
                goal_mode: "flexible",
                daily_calories_target: defaultDiet.daily_calories_target,
                daily_protein_g_target: defaultDiet.daily_protein_g_target,
                daily_water_ml_target: defaultDiet.daily_water_ml_target
            },
            consumedCalories: 0,
            consumedProteinG: 0,
            consumedWaterMl: 0
        }))
    ]);

    const ringStatus = getRingSetupStatus();

    return buildExecutiveTodayBriefing({
        todayDate,
        dayNameAr,
        schedule: schedule.map((s: any) => ({
            course_name: s.course_name,
            start_time: s.start_time,
            end_time: s.end_time,
            session_type: s.session_type,
            location: s.location ?? null
        })),
        tasks: tasks.map((t: any) => ({
            title: t.title,
            time: t.time ?? null,
            priority: t.priority || "Medium",
            status: t.status || "pending"
        })),
        budget: {
            totalLimit: budgetOverview.totalLimit || 0,
            totalSpent: budgetOverview.totalSpent || 0,
            safeDailySpend: budgetOverview.safeDailySpend || 0,
            unpaidCommitments: (budgetOverview.unpaidCommitments || []).map((c: any) => ({
                title: c.title,
                amount: c.amount,
                due_day: c.due_day
            }))
        },
        diet: {
            goalMode: dietSummary.profile?.goal_mode || "flexible",
            consumedCalories: dietSummary.consumedCalories || 0,
            targetCalories:
                dietSummary.profile?.daily_calories_target || defaultDiet.daily_calories_target,
            consumedProteinG: dietSummary.consumedProteinG || 0,
            targetProteinG:
                dietSummary.profile?.daily_protein_g_target || defaultDiet.daily_protein_g_target,
            consumedWaterMl: dietSummary.consumedWaterMl || 0,
            targetWaterMl:
                dietSummary.profile?.daily_water_ml_target || defaultDiet.daily_water_ml_target
        },
        ringConfigured: ringStatus.anyConfigured
    });
}

export function setupExecutiveCommands(bot: Bot): void {
    bot.command("today", async (ctx) => {
        const userId = String(ctx.from?.id || "");
        if (!isAuthorizedAdmin(userId)) return;

        await ctx.replyWithChatAction("typing").catch(() => {});
        const briefing = await fetchExecutiveTodayBriefing(userId);
        return await ctx.reply(briefing, { parse_mode: "Markdown" });
    });
}
