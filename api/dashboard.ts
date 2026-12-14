// api/dashboard.ts
// Authenticated Vercel Serverless API for Dr. Marko's Dental Life OS Web Dashboard & Telegram Mini App

import { VercelRequest, VercelResponse } from "@vercel/node";
import { config } from "../src/core/config";
import { authorizeDashboardRequest } from "../src/core/dashboardAuth";
import { getCairoDayOfWeek, getCurrentDateStr } from "../src/core/timezone";
import { supabase, getLiveDbSnapshot, CollegeScheduleRow } from "../src/supabase";
import { getTodaysTasks, completeTaskWithXp } from "../src/db/tasks";
import { getActiveMemories, saveMemory, deleteMemoryById } from "../src/db/memories";
import { getExpensesSummary } from "../src/db/expenses";
import { getActiveStreakDays, calculateLevel } from "../src/db/gamification";
import { getUpcomingAcademicEvents } from "../src/db/schedule";
import {
    getBudgetOverview,
    markCommitmentPaid,
    setMonthlyBudget
} from "../src/db/finance";
import {
    DIET_GOAL_PRESETS,
    estimateMealMacrosWithFallback,
    getTodayDietSummary,
    logMealEntry,
    logWaterIntake
} from "../src/db/diet";
import { aiQuotaMesh } from "../src/core/quotaMesh";
import { getRingSetupStatus } from "../src/services/ringEngine";

function getSingleHeader(value: string | string[] | undefined): string | null {
    if (Array.isArray(value)) return value[0] || null;
    return typeof value === "string" ? value : null;
}

function extractBearerToken(authHeader: string | null): string | null {
    if (!authHeader) return null;
    const match = authHeader.trim().match(/^Bearer\s+(.+)$/i);
    return match ? match[1].trim() : null;
}

function getQueryParam(value: string | string[] | undefined): string | null {
    if (Array.isArray(value)) return value[0] || null;
    return typeof value === "string" ? value : null;
}

function parseJsonBody(rawBody: unknown): Record<string, any> {
    if (!rawBody) return {};
    if (typeof rawBody === "string") {
        try {
            const parsed = JSON.parse(rawBody);
            return parsed && typeof parsed === "object" ? parsed : {};
        } catch {
            return {};
        }
    }
    return typeof rawBody === "object" ? (rawBody as Record<string, any>) : {};
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
    res.setHeader("Cache-Control", "no-store");

    const authHeader = getSingleHeader(req.headers?.authorization);
    const token = extractBearerToken(authHeader) || getQueryParam(req.query?.token);
    const initData = getSingleHeader(req.headers?.["x-telegram-init-data"]);

    let botToken = "";
    try {
        botToken = config.BOT_TOKEN;
    } catch {
        botToken = "";
    }

    const auth = authorizeDashboardRequest({
        token,
        initData,
        botToken,
        adminId: config.ADMIN_ID
    });

    if (auth.status !== 200) {
        return res.status(auth.status).json({ error: auth.reason || "Unauthorized" });
    }

    const adminId = auth.telegramId || config.ADMIN_ID;

    try {
        if (req.method === "GET") {
            const todayDate = getCurrentDateStr();
            const dayOfWeek = getCairoDayOfWeek();

            const defaultDietPreset = DIET_GOAL_PRESETS.flexible;

            const [
                snapshot,
                todayTasks,
                weeklyScheduleRes,
                activeMemories,
                monthExpenses,
                streakDays,
                extendedUpcomingEvents,
                financeOverview,
                dietSummary
            ] = await Promise.all([
                getLiveDbSnapshot(adminId),
                getTodaysTasks(adminId, todayDate).catch(() => []),
                supabase
                    .from("college_schedule")
                    .select("*")
                    .eq("telegram_id", adminId)
                    .eq("status", "active")
                    .order("day_of_week", { ascending: true })
                    .order("start_time", { ascending: true }),
                getActiveMemories(adminId, 25),
                getExpensesSummary("month", adminId),
                getActiveStreakDays(adminId),
                getUpcomingAcademicEvents(14).catch(() => []),
                getBudgetOverview(adminId).catch(() => null),
                getTodayDietSummary(adminId).catch(() => null)
            ]);

            const weeklySchedule = ((weeklyScheduleRes?.data || []) as CollegeScheduleRow[]).filter(
                (s) => !s.status || s.status.toLowerCase() === "active"
            );

            const level = calculateLevel(snapshot.totalXp);
            const completedTasksTodayCount = Math.max(
                snapshot.completedTasksTodayCount,
                todayTasks.filter((t) => t.status === "completed").length
            );
            const upcomingEvents =
                extendedUpcomingEvents.length > 0
                    ? extendedUpcomingEvents
                    : snapshot.upcomingAcademicEvents;

            const safeFinance = financeOverview || {
                monthKey: todayDate.slice(0, 7),
                totalLimit: 0,
                totalSpent: monthExpenses.totalSpent,
                remainingBudget: 0,
                unpaidCommitmentsTotal: 0,
                uncommittedRemaining: 0,
                daysLeftInMonth: 1,
                safeDailySpend: 0,
                usedPercentage: 0,
                dentalSpent: monthExpenses.dentalTotal,
                personalSpent: monthExpenses.personalTotal,
                budgets: [],
                categoryStatuses: [],
                commitments: [],
                unpaidCommitments: []
            };

            const safeDiet = dietSummary || {
                dateStr: todayDate,
                profile: {
                    telegram_id: adminId,
                    goal_mode: "flexible",
                    ...defaultDietPreset
                },
                logs: [],
                consumedCalories: 0,
                consumedProteinG: 0,
                consumedCarbsG: 0,
                consumedFatG: 0,
                consumedWaterMl: 0,
                remainingCalories: defaultDietPreset.daily_calories_target,
                remainingProteinG: defaultDietPreset.daily_protein_g_target,
                remainingCarbsG: defaultDietPreset.daily_carbs_g_target,
                remainingFatG: defaultDietPreset.daily_fat_g_target,
                remainingWaterMl: defaultDietPreset.daily_water_ml_target,
                caloriesPercentage: 0,
                proteinPercentage: 0,
                waterPercentage: 0
            };

            return res.status(200).json({
                todayDate: snapshot.todayDate || todayDate,
                dayOfWeek,
                dayNameAr: snapshot.dayNameAr,
                tasks: todayTasks,
                completedTasksTodayCount,
                weeklySchedule,
                upcomingEvents,
                expenses: {
                    totalSpent: monthExpenses.totalSpent,
                    dentalTotal: monthExpenses.dentalTotal,
                    personalTotal: monthExpenses.personalTotal,
                    dentalPercentage: monthExpenses.dentalPercentage,
                    todaySpent: snapshot.todayExpensesTotal,
                    byCategory: monthExpenses.byCategory,
                    expenses: monthExpenses.expenses.slice(0, 10)
                },
                finance: safeFinance,
                diet: safeDiet,
                aiMesh: aiQuotaMesh.getMeshStatusSnapshot(),
                ringStatus: getRingSetupStatus(),
                gamification: {
                    totalXp: snapshot.totalXp,
                    streakDays,
                    levelNumber: level.levelNumber,
                    levelText: level.levelText,
                    nextLevelXp: level.nextLevelXp
                },
                memories: activeMemories
            });
        }

        if (req.method === "POST") {
            const body = parseJsonBody(req.body);
            const action = typeof body.action === "string" ? body.action.trim() : "";

            if (action === "complete_task") {
                const taskId = typeof body.taskId === "string" ? body.taskId.trim() : "";
                if (!taskId) {
                    return res.status(400).json({ error: "Missing required parameter: taskId" });
                }

                const result = await completeTaskWithXp(taskId, adminId);
                if (!result.task) {
                    return res.status(404).json({ error: "Task not found" });
                }

                return res.status(200).json({
                    ok: true,
                    alreadyCompleted: result.alreadyCompleted,
                    task: result.task,
                    xpAwarded: result.xpAwarded
                });
            }

            if (action === "add_memory") {
                const memoryValue =
                    typeof body.memoryValue === "string" ? body.memoryValue.trim() : "";
                if (memoryValue.length < 3) {
                    return res
                        .status(400)
                        .json({ error: "Missing or too short parameter: memoryValue" });
                }

                const memoryType =
                    typeof body.memoryType === "string" && body.memoryType.trim()
                        ? body.memoryType.trim()
                        : "Personal Note";

                const saved = await saveMemory(adminId, memoryType, memoryValue, "dashboard");
                if (!saved) {
                    return res.status(500).json({ error: "Failed to save memory" });
                }

                return res.status(200).json({
                    ok: true,
                    id: saved.id,
                    memory: saved
                });
            }

            if (action === "delete_memory") {
                const memoryId = typeof body.memoryId === "string" ? body.memoryId.trim() : "";
                if (!memoryId) {
                    return res.status(400).json({ error: "Missing required parameter: memoryId" });
                }

                const deleted = await deleteMemoryById(memoryId, adminId);
                return res.status(200).json({
                    ok: true,
                    deleted
                });
            }

            if (action === "log_water") {
                const waterMl = Number(body.waterMl);
                if (!Number.isFinite(waterMl) || waterMl <= 0 || waterMl > 5000) {
                    return res
                        .status(400)
                        .json({ error: "Missing or invalid parameter: waterMl (1..5000)" });
                }

                const entry = await logWaterIntake(adminId, waterMl);
                if (!entry) {
                    return res.status(500).json({ error: "Failed to log water intake" });
                }
                const diet = await getTodayDietSummary(adminId).catch(() => null);
                return res.status(200).json({
                    ok: true,
                    entry,
                    diet
                });
            }

            if (action === "log_meal") {
                const mealText =
                    typeof body.mealText === "string" ? body.mealText.trim() : "";
                if (mealText.length < 2) {
                    return res
                        .status(400)
                        .json({ error: "Missing or too short parameter: mealText" });
                }

                const estimate = await estimateMealMacrosWithFallback(mealText);
                const entry = await logMealEntry(adminId, {
                    mealTitle: estimate.mealTitle,
                    calories: estimate.calories,
                    proteinG: estimate.proteinG,
                    carbsG: estimate.carbsG,
                    fatG: estimate.fatG,
                    source: "dashboard"
                });
                if (!entry) {
                    return res.status(500).json({ error: "Failed to log meal" });
                }
                const diet = await getTodayDietSummary(adminId).catch(() => null);
                return res.status(200).json({
                    ok: true,
                    estimate,
                    entry,
                    diet
                });
            }

            if (action === "set_budget") {
                const monthlyLimit = Number(body.monthlyLimit);
                if (!Number.isFinite(monthlyLimit) || monthlyLimit <= 0) {
                    return res
                        .status(400)
                        .json({ error: "Missing or invalid parameter: monthlyLimit" });
                }

                const category =
                    typeof body.category === "string" && body.category.trim()
                        ? body.category.trim()
                        : "TOTAL";

                const budget = await setMonthlyBudget(adminId, monthlyLimit, category);
                if (!budget) {
                    return res.status(500).json({ error: "Failed to update monthly budget" });
                }
                const finance = await getBudgetOverview(adminId).catch(() => null);
                return res.status(200).json({
                    ok: true,
                    budget,
                    finance
                });
            }

            if (action === "pay_commitment") {
                const commitmentId =
                    typeof body.commitmentId === "string" ? body.commitmentId.trim() : "";
                if (!commitmentId) {
                    return res
                        .status(400)
                        .json({ error: "Missing required parameter: commitmentId" });
                }

                const result = await markCommitmentPaid(commitmentId, adminId);
                if (!result.commitment) {
                    return res.status(404).json({ error: "Commitment not found" });
                }
                const finance = await getBudgetOverview(adminId).catch(() => null);
                return res.status(200).json({
                    ok: true,
                    commitment: result.commitment,
                    loggedExpenseId: result.loggedExpenseId,
                    alreadyPaid: Boolean(result.alreadyPaid),
                    finance
                });
            }

            return res.status(400).json({ error: "Invalid or unsupported dashboard action" });
        }

        res.setHeader("Allow", "GET, POST");
        return res.status(405).json({ error: "Method not allowed" });
    } catch (err: any) {
        console.error("[Dashboard API] Unhandled error:", err);
        return res.status(500).json({ error: "Internal server error" });
    }
}
