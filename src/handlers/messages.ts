// src/handlers/messages.ts (router.ts)
// Stage 3 + Stage 5 + Stage 6 Integrated Router (Includes [🗑️ مسح المصروف] Undo Button & Dental Budget Summary)

import { Bot } from "grammy";
import {
    analyzeIntent,
    chatGemini,
    parseReminder,
    generateStatsReply,
    transcribeAudio,
    chatProGemini,
    processReceiptImage
} from "../gemini";
import {
    parseCollegeSchedule,
    parseAcademicUpdate
} from "../ai/parser";
import { parseExpense } from "../ai/expenses_parser";
import {
    diffAndApplySchedule,
    addAcademicEvent
} from "../db/schedule";
import {
    addExpense,
    deleteExpenseById,
    getExpensesSummary,
    Expense
} from "../db/expenses";
import { isAuthorizedAdmin } from "../core/config";
import { processAndFormatArticle } from "../services/scientific";
import { handleReminderAction } from "../services/reminders";
import {
    getCurrentDateStr,
    getTomorrowDateStr,
    formatDateToArabicFriendly
} from "../core/timezone";
import { getTodaysTasks } from "../db/tasks";
import { getTotalXp } from "../db/gamification";
import { getChatContext, addChatContext } from "../db/context";
import {
    extractMemoryFromEgyptianText,
    isRecallMemoriesQuery,
    saveMemory,
    getActiveMemories
} from "../db/memories";
import { aiQuotaMesh } from "../core/quotaMesh";
import {
    addRecurringCommitment,
    evaluateBudgetAlertAfterExpense,
    getBudgetOverview,
    isFoodOrDrinkExpense,
    parseEgyptianBudgetIntent,
    setMonthlyBudget
} from "../db/finance";
import {
    estimateMealMacrosWithFallback,
    getTodayDietSummary,
    logMealEntry,
    logWaterIntake,
    parseEgyptianDietIntent,
    updateDietTargets
} from "../db/diet";
import { formatBudgetOverviewMessage } from "../commands/finance";
import { formatTodayDietMessage } from "../commands/diet";
import { fetchExecutiveTodayBriefing } from "../commands/executive";

// ==========================================
// Layer 1: 0ms Deterministic Pattern Helpers
// ==========================================

const SCHEDULE_KEYWORDS_REGEX =
    /(جدول|محاضرة|محاضرات|سكشن|سكاشن|عيادة|مدرج|عملي|نظري|schedule|timetable|lecture|section|clinic|lab)/i;

const DAY_NAMES_REGEX =
    /(الأحد|الاحد|الإثنين|الاثنين|الثلاثاء|التلات|الأربعاء|الاربع|الخميس|الجمعة|السبت|sunday|monday|tuesday|wednesday|thursday|friday|saturday|\bsun\b|\bmon\b|\btue\b|\bwed\b|\bthu\b|\bfri\b|\bsat\b)/i;

const TIME_PATTERN_REGEX =
    /(\b\d{1,2}:\d{2}\b|\b\d{1,2}\s*(?:ص|م|صباحا|مساء|am|pm)\b|\bمن\s*\d{1,2}\s*(?:لـ|إلى|لحد)\s*\d{1,2}\b)/i;

const EXPENSE_SIGNAL_REGEX =
    /(?:^(?:صرفت|دفعت|اشتريت|جبت|حاسبت|كلفتني)\b|\b(?:صرفت|دفعت)\s+[\d٠-٩]+|\b[\d٠-٩]+(?:\.[\d٠-٩]+)?\s*(?:جنيه|جنية|ج\.م|جم|egp|le)\b)/i;

const EXPENSE_SUMMARY_QUERY_REGEX =
    /(?:صرفت\s*كام|مصاريف\s*(?:النهارده|اليوم|الاسبوع|الأسبوع|الشهر)|ميزانية|ميزانيتي|حساب\s*الأدوات|مصاريف\s*الأسنان)/i;

const REMINDER_START_REGEX =
    /^(?:فكرني|ذكرني|فكرنى|ذكرنى|رن\s*عليا|رن\s*علي|اتصل\s*بيا|صحيني|remind|schedule task)(?=$|\s|[،,.!?])/i;
const CANCEL_START_REGEX = /^(?:امسح|الغي|إلغاء|الغى|كنسل|cancel|delete task)(?=$|\s|[،,.!?])/i;
const RESCHEDULE_START_REGEX =
    /^(?:خليها|بدل|أجل|اجل|تأجيل|رحل|reschedule|postpone)(?=$|\s|[،,.!?])/i;

const EXECUTIVE_BRIEFING_REGEX =
    /^(?:ملخص\s*يومي|خطة\s*النهارده\s*التنفيذية|تقرير\s*اليوم|يوم[يى]\s*التنفيذي)$/i;

const REMINDER_ANYWHERE_REGEX =
    /(?:فكرني|ذكرني|فكرنى|ذكرنى|أجل|اجل|امسح تذكير|الغي تذكير|الغي مهمة)/i;

const ACADEMIC_EVENT_REGEX =
    /\b(?:امتحان|إمتحان|كويز|اختبار|ميدتيرم|فاينل|تسليم\s+شيت|تسليم\s+اسايمنت|exam|quiz|midterm|final)\b/i;

const STATS_REGEX =
    /(?:^(?:احصائيات|إحصائيات|احصائياتي|تقدمي|مستوايا|نقاطي|مهامي|المهام|مهام|ورايا\s*ايه|ورايا\s*إيه|عندي\s*ايه|عندي\s*إيه|جدولي\s*النهارده|جدولي\s*اليوم|يومى|يومي)\b|مهامي|مهام\s+النهارده|مهام\s+اليوم|ورايا\s+ايه\s+النهارده|ورايا\s+إيه\s+النهارده)/i;

function isCollegeScheduleMessage(text: string): boolean {
    const trimmed = text.trim();
    if (trimmed.length <= 80) return false;

    const hasScheduleKeyword = SCHEDULE_KEYWORDS_REGEX.test(trimmed);
    const hasDaysAndTimes = DAY_NAMES_REGEX.test(trimmed) && TIME_PATTERN_REGEX.test(trimmed);
    const hasLegacyColumn = trimmed.toLowerCase().includes("day_of_week");

    return hasScheduleKeyword || hasDaysAndTimes || hasLegacyColumn;
}

export function detectDeterministicIntent(text: string): string | null {
    const trimmed = text.trim();
    const lowerText = trimmed.toLowerCase();

    if (isCollegeScheduleMessage(trimmed)) {
        return "COLLEGE_SCHEDULE";
    }

    if (isRecallMemoriesQuery(trimmed)) {
        return "RECALL_MEMORIES";
    }

    if (extractMemoryFromEgyptianText(trimmed)) {
        return "SAVE_MEMORY";
    }

    if (EXECUTIVE_BRIEFING_REGEX.test(trimmed)) {
        return "EXECUTIVE_TODAY";
    }

    const dietIntent = parseEgyptianDietIntent(trimmed);
    if (dietIntent) {
        if (dietIntent.kind === "LOG_WATER") return "DIET_LOG_WATER";
        if (dietIntent.kind === "SET_TARGETS") return "DIET_SET_TARGETS";
        if (dietIntent.kind === "SHOW_DIET") return "DIET_SHOW";
        if (dietIntent.kind === "LOG_MEAL") return "DIET_LOG_MEAL";
    }

    const budgetIntent = parseEgyptianBudgetIntent(trimmed);
    if (budgetIntent) {
        if (budgetIntent.kind === "SET_BUDGET") return "BUDGET_SET";
        if (budgetIntent.kind === "ADD_BILL") return "BUDGET_ADD_BILL";
        if (budgetIntent.kind === "SHOW_BUDGET") return "BUDGET_SHOW";
    }

    if (EXPENSE_SUMMARY_QUERY_REGEX.test(trimmed)) {
        return "EXPENSE_SUMMARY";
    }

    if (
        EXPENSE_SIGNAL_REGEX.test(trimmed) &&
        (REMINDER_ANYWHERE_REGEX.test(trimmed) || ACADEMIC_EVENT_REGEX.test(trimmed))
    ) {
        return "COMPOUND_EXPENSE_AND_REMINDER";
    }

    if (REMINDER_START_REGEX.test(lowerText)) {
        return "CREATE_REMINDER";
    }
    if (RESCHEDULE_START_REGEX.test(lowerText)) {
        return "RESCHEDULE_TASK";
    }
    if (CANCEL_START_REGEX.test(lowerText)) {
        return "CANCEL_TASK";
    }

    if (STATS_REGEX.test(lowerText)) {
        return "STATISTICS";
    }

    if (EXPENSE_SIGNAL_REGEX.test(trimmed)) {
        return "EXPENSE";
    }

    if (
        ACADEMIC_EVENT_REGEX.test(trimmed) &&
        /(?:بكره|بكرة|غدا|غداً|بعد بكره|يوم|الأسبوع|الاسبوع|الجاي|القادم|\d{1,2})/.test(trimmed)
    ) {
        return "ACADEMIC_EVENT";
    }

    if (/^(?:طوارئ|emergency|نزيف)/i.test(lowerText)) {
        return "MEDICAL_EMERGENCY";
    }

    return null;
}

// ==========================================
// Helper Flows (Expense, Reminder, Academic)
// ==========================================

function formatBriefExpenseReply(saved: Expense): string {
    const currency = saved.currency || "EGP";
    const category = saved.category || "عام";

    const extraParts: string[] = [];
    if (saved.description && saved.description.trim() && saved.description.trim() !== category) {
        extraParts.push(saved.description.trim());
    }
    if (
        saved.merchant &&
        saved.merchant.trim() &&
        !extraParts.join(" ").toLowerCase().includes(saved.merchant.trim().toLowerCase())
    ) {
        extraParts.push(saved.merchant.trim());
    }

    const extraInfo = extraParts.length > 0 ? ` (${extraParts.join(" - ")})` : "";
    return `✅ تم تسجيل: ${saved.amount} ${currency} - ${category}${extraInfo}`;
}

export function buildExpenseUndoKeyboard(expenseId?: string, savedExpense?: Expense) {
    if (!expenseId) return undefined;
    const rows: Array<Array<{ text: string; callback_data: string }>> = [];
    if (savedExpense && isFoodOrDrinkExpense(savedExpense)) {
        rows.push([
            {
                text: "🥗 سجّلها كوجبة في الدايت",
                callback_data: `expdiet_${expenseId}`
            }
        ]);
    }
    rows.push([
        {
            text: "🗑️ مسح المصروف",
            callback_data: `delexp_${expenseId}`
        }
    ]);
    return {
        inline_keyboard: rows
    };
}

async function executeExpenseFlow(
    text: string,
    userId: string
): Promise<{ replyText: string; savedExpense: Expense } | null> {
    const expenseDetails = await parseExpense(text);
    if (expenseDetails && expenseDetails.amount) {
        const savedExpense = await addExpense({
            telegram_id: userId,
            amount: expenseDetails.amount,
            currency: expenseDetails.currency || "EGP",
            category: expenseDetails.category || "عام",
            description: expenseDetails.description?.trim() || null,
            merchant: (expenseDetails as any).merchant || null,
            payment_method: (expenseDetails as any).payment_method || null,
            expense_date: (expenseDetails as any).expense_date || getCurrentDateStr()
        });

        let replyText = formatBriefExpenseReply(savedExpense);
        try {
            const budgetAlert = await evaluateBudgetAlertAfterExpense(userId, savedExpense);
            if (budgetAlert) {
                replyText = `${replyText}\n\n${budgetAlert}`;
            }
        } catch (alertErr) {
            console.warn("[Router] Budget alert check skipped:", alertErr);
        }

        return {
            replyText,
            savedExpense
        };
    }
    return null;
}

async function executeReminderFlow(
    text: string,
    userId: string,
    forcedAction?: "CREATE" | "RESCHEDULE" | "CANCEL"
): Promise<string | null> {
    const parsed = await parseReminder(text);
    if (!parsed) return null;

    if (forcedAction) {
        parsed.action = forcedAction;
    }

    return await handleReminderAction(userId, parsed, text);
}

async function executeAcademicEventFlow(text: string, userId: string): Promise<string> {
    try {
        const parsedUpdates = await parseAcademicUpdate(text);
        const eventsList = Array.isArray((parsedUpdates as any)?.events)
            ? (parsedUpdates as any).events
            : Array.isArray(parsedUpdates)
            ? parsedUpdates
            : [];

        if (eventsList.length > 0) {
            const confirmations: string[] = [];

            for (const ev of eventsList) {
                const eventDateOnly = String(ev.event_date || getTomorrowDateStr()).slice(0, 10);
                await addAcademicEvent({
                    event_type: ev.event_type || "EXAM",
                    title: ev.title,
                    event_date: ev.event_date || eventDateOnly,
                    original_message: text
                });

                const reminderReply = await handleReminderAction(userId, {
                    task: `مراجعة واستعداد لـ: ${ev.title}`,
                    date: eventDateOnly,
                    time: "09:00",
                    action: "CREATE",
                    category: "COLLEGE_STUDY",
                    priority: "Critical",
                    course_keyword: null
                });

                confirmations.push(
                    `🎓 تم تسجيل **${ev.title}** (${formatDateToArabicFriendly(eventDateOnly)}) في الأحداث الأكاديمية وعملتلك تذكير تلقائي:\n${reminderReply}`
                );
            }

            return confirmations.join("\n\n");
        }
    } catch (e) {
        console.warn("[Router] parseAcademicUpdate fallback to parseReminder:", e);
    }

    const parsed = await parseReminder(text);
    const isQuiz = /(?:كويز|quiz|اختبار قصير)/i.test(text);
    const isAssignment = /(?:تسليم|شيت|اسايمنت|assignment|sheet)/i.test(text);
    const eventType: "EXAM" | "QUIZ" | "ASSIGNMENT" = isQuiz
        ? "QUIZ"
        : isAssignment
        ? "ASSIGNMENT"
        : "EXAM";

    const eventDate = parsed?.date || getTomorrowDateStr();
    const cleanTitle =
        parsed?.task?.replace(/^(?:مراجعة|مذاكرة)\s+/i, "").trim() || text.trim().slice(0, 80);

    await addAcademicEvent({
        event_type: eventType,
        title: cleanTitle,
        event_date: eventDate,
        original_message: text
    }).catch((err) => console.error("[Router] addAcademicEvent error:", err));

    const reminderReply = await handleReminderAction(userId, {
        task: parsed?.task?.startsWith("مراجعة")
            ? parsed.task
            : `مراجعة واستعداد لـ: ${cleanTitle}`,
        date: eventDate,
        time: parsed?.time || "09:00",
        action: "CREATE",
        category: "COLLEGE_STUDY",
        priority: "Critical",
        course_keyword: parsed?.course_keyword || null
    });

    return `🎓 تم تسجيل **${cleanTitle}** في الأحداث الأكاديمية (${formatDateToArabicFriendly(eventDate)}) وعملتلك تذكير تلقائي:\n\n${reminderReply}`;
}

// ==========================================
// Core Text Intent Processor
// ==========================================

export async function processTextIntent(ctx: any, text: string, userId: string) {
    if (!isAuthorizedAdmin(userId)) {
        return ctx.reply(
            "عذراً، هذا البوت مبرمج ليكون المساعد الشخصي لدكتور ماركو فقط ولا يمكن للآخرين استخدامه."
        );
    }

    const cleanText = text?.trim();
    if (!cleanText) return;

    let intent = detectDeterministicIntent(cleanText);

    if (!intent) {
        const aiIntent = await analyzeIntent(cleanText);
        intent = aiIntent.intent;

        if (
            EXPENSE_SIGNAL_REGEX.test(cleanText) &&
            (intent === "CREATE_REMINDER" || intent === "ACADEMIC_EVENT")
        ) {
            intent = "COMPOUND_EXPENSE_AND_REMINDER";
        }
    }

    // 1. Medical Emergency
    if (intent === "MEDICAL_EMERGENCY") {
        aiQuotaMesh.recordLocalZeroTokenHit();
        return ctx.reply("🚨 هذه حالة طوارئ! يرجى التوجه لأقرب مستشفى أو الاتصال بالطبيب فوراً.");
    }

    // 1.2 Executive Daily Command Center Briefing (Layer-0 — 0 tokens)
    if (intent === "EXECUTIVE_TODAY") {
        aiQuotaMesh.recordLocalZeroTokenHit();
        await ctx.replyWithChatAction("typing").catch(() => {});
        const briefing = await fetchExecutiveTodayBriefing(userId);
        return ctx.reply(briefing, { parse_mode: "Markdown" });
    }

    // 1.3 Flexible Diet & Hydration Layer-0 Routing (0 tokens for water/targets/summary/local dictionary meals)
    if (
        intent === "DIET_LOG_WATER" ||
        intent === "DIET_SET_TARGETS" ||
        intent === "DIET_SHOW" ||
        intent === "DIET_LOG_MEAL"
    ) {
        await ctx.replyWithChatAction("typing").catch(() => {});
        const dietIntent = parseEgyptianDietIntent(cleanText);

        if (dietIntent?.kind === "LOG_WATER") {
            aiQuotaMesh.recordLocalZeroTokenHit();
            const saved = await logWaterIntake(userId, dietIntent.waterMl);
            const summary = await getTodayDietSummary(userId);
            const row: Array<{ text: string; callback_data: string }> = [
                { text: "💧 +250ml", callback_data: "water_250" }
            ];
            if (saved?.id) {
                row.push({ text: "🗑️ مسح", callback_data: `deldiet_${saved.id}` });
            }
            return ctx.reply(
                `💧 تم تسجيل **${dietIntent.waterMl} ml** ميه!\n• إجمالي النهارده: **${summary.consumedWaterMl} / ${summary.profile.daily_water_ml_target} ml** (${summary.waterPercentage}%) — متبقي **${Math.max(0, summary.remainingWaterMl)} ml**`,
                {
                    parse_mode: "Markdown",
                    reply_markup: { inline_keyboard: [row] }
                }
            );
        }

        if (dietIntent?.kind === "SET_TARGETS") {
            aiQuotaMesh.recordLocalZeroTokenHit();
            await updateDietTargets(userId, {
                goalMode: dietIntent.goalMode,
                calories: dietIntent.calories,
                proteinG: dietIntent.proteinG,
                waterMl: dietIntent.waterMl
            });
            const summary = await getTodayDietSummary(userId);
            return ctx.reply(`✅ تم تحديث أهدافك الغذائية بنجاح!\n\n${formatTodayDietMessage(summary)}`, {
                parse_mode: "Markdown"
            });
        }

        if (dietIntent?.kind === "SHOW_DIET") {
            aiQuotaMesh.recordLocalZeroTokenHit();
            const summary = await getTodayDietSummary(userId);
            return ctx.reply(formatTodayDietMessage(summary), { parse_mode: "Markdown" });
        }

        if (dietIntent?.kind === "LOG_MEAL") {
            const estimate = await estimateMealMacrosWithFallback(dietIntent.mealText);
            if (estimate.source === "local_dictionary" || estimate.source === "heuristic_fallback") {
                aiQuotaMesh.recordLocalZeroTokenHit();
            }
            const saved = await logMealEntry(userId, {
                mealTitle: estimate.mealTitle,
                calories: estimate.calories,
                proteinG: estimate.proteinG,
                carbsG: estimate.carbsG,
                fatG: estimate.fatG,
                mealType: dietIntent.mealType || "meal",
                source: "chat"
            });
            const summary = await getTodayDietSummary(userId);
            const buttons: Array<Array<{ text: string; callback_data: string }>> = [];
            if (saved?.id) {
                buttons.push([
                    { text: "🗑️ مسح الوجبة", callback_data: `deldiet_${saved.id}` }
                ]);
            }
            return ctx.reply(
                `🥗 تم تسجيل الوجبة: **${estimate.mealTitle}**\n🔥 ${estimate.calories} kcal | 🍗 ${estimate.proteinG}g بروتين | 🍚 ${estimate.carbsG}g كارب | 🥑 ${estimate.fatG}g دهون\n\n• المتبقي النهارده: **${summary.remainingCalories} kcal** و **${summary.remainingProteinG}g بروتين**`,
                {
                    parse_mode: "Markdown",
                    reply_markup: buttons.length > 0 ? { inline_keyboard: buttons } : undefined
                }
            );
        }
    }

    // 1.4 Smart CFO Budget & Recurring Bills Layer-0 Routing (0 tokens)
    if (intent === "BUDGET_SET" || intent === "BUDGET_ADD_BILL" || intent === "BUDGET_SHOW") {
        aiQuotaMesh.recordLocalZeroTokenHit();
        await ctx.replyWithChatAction("typing").catch(() => {});
        const budgetIntent = parseEgyptianBudgetIntent(cleanText);

        if (budgetIntent?.kind === "SET_BUDGET") {
            const saved = await setMonthlyBudget(
                userId,
                budgetIntent.monthlyLimit,
                budgetIntent.category
            );
            if (!saved) {
                return ctx.reply("⚠️ تعذّر حفظ الميزانية حالياً. جرب تاني يا دكتور.");
            }
            const overview = await getBudgetOverview(userId);
            const label =
                saved.category === "TOTAL"
                    ? "الميزانية الشهرية الكلية"
                    : `ميزانية ${saved.category}`;
            return ctx.reply(
                `✅ تم ضبط **${label}** على **${saved.monthly_limit} EGP**!\n🟢 المصروف اليومي الآمن الآن: **${overview.safeDailySpend} EGP/يوم** (باقي ${overview.daysLeftInMonth} يوم)`,
                { parse_mode: "Markdown" }
            );
        }

        if (budgetIntent?.kind === "ADD_BILL") {
            const saved = await addRecurringCommitment(userId, {
                title: budgetIntent.title,
                amount: budgetIntent.amount,
                category: budgetIntent.category,
                dueDay: budgetIntent.dueDay
            });
            if (!saved) {
                return ctx.reply("⚠️ تعذّر حفظ الالتزام الشهري حالياً. جرب تاني يا دكتور.");
            }
            return ctx.reply(
                `✅ تم تسجيل التزام شهري جديد:\n• **${saved.title}** — **${saved.amount} EGP** (يوم ${saved.due_day} من كل شهر)`,
                {
                    parse_mode: "Markdown",
                    reply_markup: saved.id
                        ? {
                              inline_keyboard: [
                                  [
                                      {
                                          text: `✅ تم الدفع هذا الشهر (${saved.amount} ج)`,
                                          callback_data: `paybill_${saved.id}`
                                      }
                                  ]
                              ]
                          }
                        : undefined
                }
            );
        }

        const overview = await getBudgetOverview(userId);
        return ctx.reply(formatBudgetOverviewMessage(overview), { parse_mode: "Markdown" });
    }

    // 1.5 Cognitive Long-Term Memory Save / Recall (Layer 1 — 0ms)
    if (intent === "SAVE_MEMORY") {
        aiQuotaMesh.recordLocalZeroTokenHit();
        await ctx.replyWithChatAction("typing").catch(() => {});
        const extracted = extractMemoryFromEgyptianText(cleanText);
        if (extracted) {
            const saved = await saveMemory(
                userId,
                extracted.memoryType,
                extracted.memoryValue,
                "chat"
            );
            if (saved) {
                return ctx.reply(
                    `🧠 تمام يا دكتور، حفظتها في ذاكرتي الدائمة:\n• ${saved.memory_value}`,
                    saved.id
                        ? {
                              reply_markup: {
                                  inline_keyboard: [
                                      [{ text: "🗑️ مسح", callback_data: `delmem_${saved.id}` }]
                                  ]
                              }
                          }
                        : undefined
                );
            }
            return ctx.reply("⚠️ تعذّر حفظ المعلومة في الذاكرة حالياً. جرب تاني يا دكتور.");
        }
    }

    if (intent === "RECALL_MEMORIES") {
        aiQuotaMesh.recordLocalZeroTokenHit();
        await ctx.replyWithChatAction("typing").catch(() => {});
        const memories = await getActiveMemories(userId, 15);
        if (memories.length === 0) {
            return ctx.reply(
                "🧠 ذاكرتي الدائمة فاضية حالياً يا دكتور!\nتقدر تحفظ أي معلومة بـ /remember أو تكتبلي «افتكر إن ...»."
            );
        }

        const lines = ["🧠 **ذاكرتي الدائمة المحفوظة عنك:**", ""];
        memories.forEach((m, idx) => {
            lines.push(`${idx + 1}. [${m.memory_type}] ${m.memory_value}`);
        });

        const inlineRows = memories
            .filter((m) => Boolean(m.id))
            .map((m, idx) => [
                {
                    text: `🗑️ مسح #${idx + 1}`,
                    callback_data: `delmem_${m.id}`
                }
            ]);

        return ctx.reply(lines.join("\n"), {
            reply_markup: inlineRows.length > 0 ? { inline_keyboard: inlineRows } : undefined
        });
    }

    // 2. Expense Summary Query ("صرفت كام النهارده / الشهر ده؟")
    if (intent === "EXPENSE_SUMMARY") {
        aiQuotaMesh.recordLocalZeroTokenHit();
        await ctx.replyWithChatAction("typing").catch(() => {});
        const isToday = /(?:النهارده|اليوم)/i.test(cleanText);
        const isWeek = /(?:الاسبوع|الأسبوع)/i.test(cleanText);
        const period = isToday ? "today" : isWeek ? "week" : "month";

        const summary = await getExpensesSummary(period, userId);
        return ctx.reply(summary.formattedSummary, { parse_mode: "Markdown" });
    }

    // 3. Compound Message (Expense + Reminder / Academic Event in one message)
    if (intent === "COMPOUND_EXPENSE_AND_REMINDER") {
        await ctx.replyWithChatAction("typing").catch(() => {});

        const [expenseRes, reminderReply] = await Promise.all([
            executeExpenseFlow(cleanText, userId).catch(() => null),
            ACADEMIC_EVENT_REGEX.test(cleanText)
                ? executeAcademicEventFlow(cleanText, userId).catch(() => null)
                : executeReminderFlow(cleanText, userId, "CREATE").catch(() => null)
        ]);

        const combinedParts = [expenseRes?.replyText, reminderReply].filter(Boolean);
        if (combinedParts.length > 0) {
            return ctx.reply(combinedParts.join("\n\n"), {
                reply_markup: buildExpenseUndoKeyboard(
                    expenseRes?.savedExpense?.id,
                    expenseRes?.savedExpense
                )
            });
        }
        intent = "EXPENSE";
    }

    // 4. Expense Flow (With [🗑️ مسح المصروف] + optional [🥗 سجّلها كوجبة في الدايت] buttons)
    if (intent === "EXPENSE") {
        await ctx.replyWithChatAction("typing").catch(() => {});
        const expenseRes = await executeExpenseFlow(cleanText, userId);

        if (expenseRes) {
            return ctx.reply(expenseRes.replyText, {
                reply_markup: buildExpenseUndoKeyboard(
                    expenseRes.savedExpense.id,
                    expenseRes.savedExpense
                )
            });
        }
        return ctx.reply(
            "🤔 فهمت إنك صرفت مبلغ، بس مقدرتش ألقط الرقم بالظبط. دفعت كام وفي إيه؟"
        );
    }

    // 5. Article Summary
    if (intent === "ARTICLE_SUMMARY") {
        await ctx.replyWithChatAction("typing").catch(() => {});
        const { text: formattedSummary, articleId } = await processAndFormatArticle(
            userId,
            cleanText
        );

        return ctx.reply(formattedSummary, {
            parse_mode: "Markdown",
            reply_markup: {
                inline_keyboard: [
                    [
                        { text: "✅ قرأته (+30 XP)", callback_data: `read_${articleId}` },
                        { text: "❌ مش هقرأه", callback_data: `skip_${articleId}` }
                    ]
                ]
            }
        });
    }

    // 6. College Schedule Flow
    if (intent === "COLLEGE_SCHEDULE") {
        await ctx.replyWithChatAction("typing").catch(() => {});
        const schedule = await parseCollegeSchedule(cleanText);
        if (schedule && schedule.sessions && schedule.sessions.length > 0) {
            const result = await diffAndApplySchedule(userId, schedule.sessions as any[]);
            return ctx.reply(
                `✅ تم تحديث جدول الكلية!\n➕ أُضيف: ${result.added} مواعيد\n➖ حُذف: ${result.removed} مواعيد ملغاة`
            );
        }
        return ctx.reply(
            "❌ مقدرتش أطلع المواعيد من النص ده. اتأكد إن الجدول فيه اسم المادة واليوم والوقت."
        );
    }

    // 7. Proactive Academic Event (Exam / Quiz / Assignment)
    if (intent === "ACADEMIC_EVENT") {
        await ctx.replyWithChatAction("typing").catch(() => {});
        const academicReply = await executeAcademicEventFlow(cleanText, userId);
        return ctx.reply(academicReply);
    }

    // 8. Tasks & Reminders (CREATE / RESCHEDULE / CANCEL)
    if (
        intent === "CREATE_REMINDER" ||
        intent === "RESCHEDULE_TASK" ||
        intent === "CANCEL_TASK"
    ) {
        await ctx.replyWithChatAction("typing").catch(() => {});

        const forcedAction =
            intent === "CANCEL_TASK"
                ? "CANCEL"
                : intent === "RESCHEDULE_TASK"
                ? "RESCHEDULE"
                : undefined;

        const reply = await executeReminderFlow(cleanText, userId, forcedAction);
        if (reply) {
            return ctx.reply(reply);
        }
        return ctx.reply(
            "❌ مقدرتش أحدد تفاصيل التذكير بالظبط. قولي مثلاً: «فكرني بمراجعة الـ anatomy بكره الساعة 9 الصبح»."
        );
    }

    // 9. Statistics & Today's Tasks ("مهامي إيه النهارده")
    if (intent === "STATISTICS") {
        await ctx.replyWithChatAction("typing").catch(() => {});

        const todayStr = getCurrentDateStr();
        const [tasks, xp] = await Promise.all([
            getTodaysTasks(userId, todayStr),
            getTotalXp(userId)
        ]);

        const statsData = {
            today_tasks: tasks.map((t: any) => ({
                id: t.id,
                title: t.title,
                status: t.status,
                time: t.time || null
            })),
            total_xp: xp
        };

        const reply = await generateStatsReply(cleanText, statsData);
        return ctx.reply(reply);
    }

    // 10. Complex Analysis
    if (intent === "COMPLEX_ANALYSIS") {
        await ctx.replyWithChatAction("typing").catch(() => {});
        try {
            const history = await getChatContext(userId, 8);
            const proReply = await chatProGemini(cleanText, history);

            await Promise.all([
                addChatContext(userId, "user", cleanText),
                addChatContext(userId, "model", proReply)
            ]);

            return ctx.reply(proReply);
        } catch (error) {
            console.error("[Router] Complex Analysis fallback triggered:", error);
            const history = await getChatContext(userId, 8);
            const fallbackReply = await chatGemini(cleanText, history);

            await Promise.all([
                addChatContext(userId, "user", cleanText),
                addChatContext(userId, "model", fallbackReply)
            ]);

            return ctx.reply(fallbackReply);
        }
    }

    // 11. General Egyptian Chat
    await ctx.replyWithChatAction("typing").catch(() => {});
    const history = await getChatContext(userId, 8);
    const reply = await chatGemini(cleanText, history);

    await Promise.all([
        addChatContext(userId, "user", cleanText),
        addChatContext(userId, "model", reply)
    ]);

    return ctx.reply(reply);
}

// ==========================================
// Bot Middleware & Message Handlers Setup
// ==========================================

export function setupMessageHandlers(bot: Bot) {
    // 1. Unified Central Security Middleware
    bot.use(async (ctx, next) => {
        const userId = ctx.from?.id ? String(ctx.from.id) : null;
        if (!userId || !isAuthorizedAdmin(userId)) {
            if (ctx.message || ctx.callbackQuery) {
                await ctx
                    .reply(
                        "عذراً، هذا البوت مبرمج ليكون المساعد الشخصي لدكتور ماركو فقط ولا يمكن للآخرين استخدامه."
                    )
                    .catch(() => {});
            }
            return;
        }
        await next();
    });

    // 2. Callback Handler for Expense Undo Button ([🗑️ مسح المصروف])
    bot.callbackQuery(/^delexp_(.+)$/, async (ctx) => {
        const userId = String(ctx.from?.id || "");
        const expenseId = ctx.match[1];

        try {
            const deleted = await deleteExpenseById(expenseId, userId);
            await ctx
                .editMessageReplyMarkup({ reply_markup: { inline_keyboard: [] } })
                .catch(() => {});

            if (deleted) {
                await ctx
                    .answerCallbackQuery({ text: "🗑️ تم مسح المصروف بنجاح." })
                    .catch(() => {});
                await ctx
                    .editMessageText(
                        `🗑️ ~~تم مسح المصروف: ${deleted.amount} ${deleted.currency || "EGP"} - ${deleted.category}~~`,
                        { parse_mode: "Markdown" }
                    )
                    .catch(() => {});
            } else {
                await ctx
                    .answerCallbackQuery({ text: "المصروف ده ممسوح بالفعل." })
                    .catch(() => {});
            }
        } catch (err) {
            console.error("[Router] delexp callback error:", err);
            await ctx
                .answerCallbackQuery({ text: "⚠️ تعذر مسح المصروف، جرب تاني." })
                .catch(() => {});
        }
    });

    // 3. Text Messages Handler
    bot.on("message:text", async (ctx) => {
        await ctx.replyWithChatAction("typing").catch(() => {});
        await processTextIntent(ctx, ctx.message.text, String(ctx.from?.id));
    });

    // 4. Voice Messages Handler
    bot.on("message:voice", async (ctx) => {
        try {
            await ctx.replyWithChatAction("typing").catch(() => {});

            const voice = ctx.msg.voice;
            if (voice.duration > 120) {
                return await ctx.reply(
                    "معلش يا دكتور، الفويس طويل شوية (أقصى حاجة دقيقتين عشان أرد عليك بسرعة)."
                );
            }

            const file = await ctx.getFile();
            if (!file.file_path) throw new Error("Voice file_path missing");

            const fileUrl = `https://api.telegram.org/file/bot${ctx.api.token}/${file.file_path}`;
            const response = await fetch(fileUrl);
            if (!response.ok) throw new Error("Failed to download voice from Telegram");

            const arrayBuffer = await response.arrayBuffer();
            const audioBase64String = Buffer.from(arrayBuffer).toString("base64");

            const transcribedText = await transcribeAudio(audioBase64String, "audio/ogg");
            if (!transcribedText || !transcribedText.trim()) {
                return await ctx.reply("❌ مش قادر أفهم الصوت، ممكن تكتب؟");
            }

            await processTextIntent(ctx, transcribedText, String(ctx.from?.id));
        } catch (error) {
            console.error("[Router] Voice handler error:", error);
            return await ctx.reply("❌ مش قادر أفهم الصوت، ممكن تكتب؟");
        }
    });

    // 5. Photo / Receipt Image Handler (Includes caption context & [🗑️ مسح المصروف] button)
    bot.on("message:photo", async (ctx) => {
        try {
            await ctx.replyWithChatAction("typing").catch(() => {});
            const userId = String(ctx.from?.id);
            const caption = ctx.message.caption?.trim() || "";

            const photo = ctx.message.photo[ctx.message.photo.length - 1];
            const file = await ctx.api.getFile(photo.file_id);
            if (!file.file_path) throw new Error("Photo file_path missing");

            const fileUrl = `https://api.telegram.org/file/bot${ctx.api.token}/${file.file_path}`;
            const response = await fetch(fileUrl);
            if (!response.ok) throw new Error("Failed to download photo from Telegram");

            const arrayBuffer = await response.arrayBuffer();
            const imageBase64String = Buffer.from(arrayBuffer).toString("base64");

            const extractedText = await processReceiptImage(imageBase64String, "image/jpeg");

            const combinedExpenseInput = caption
                ? `وصف المستخدم للصورة: "${caption}"\nتفاصيل الفاتورة المستخرجة: ${extractedText}`
                : extractedText;

            const expenseDetails = await parseExpense(combinedExpenseInput);

            if (expenseDetails && expenseDetails.amount) {
                const savedExpense = await addExpense({
                    telegram_id: userId,
                    amount: expenseDetails.amount,
                    currency: expenseDetails.currency || "EGP",
                    category: expenseDetails.category || "عام",
                    description: expenseDetails.description?.trim() || caption || null,
                    merchant: (expenseDetails as any).merchant || null,
                    payment_method: (expenseDetails as any).payment_method || null,
                    expense_date: (expenseDetails as any).expense_date || getCurrentDateStr()
                });

                let photoReply = formatBriefExpenseReply(savedExpense);
                try {
                    const budgetAlert = await evaluateBudgetAlertAfterExpense(userId, savedExpense);
                    if (budgetAlert) {
                        photoReply = `${photoReply}\n\n${budgetAlert}`;
                    }
                } catch (alertErr) {
                    console.warn("[Router] Photo budget alert check skipped:", alertErr);
                }

                return ctx.reply(photoReply, {
                    reply_markup: buildExpenseUndoKeyboard(savedExpense.id, savedExpense)
                });
            } else {
                return ctx.reply(
                    `🤔 قريت الصورة بس مقدرتش أحدد المبلغ بالظبط:\n${extractedText}\n\nقولي دفعت كام وفي إيه عشان أسجلها؟`
                );
            }
        } catch (error) {
            console.error("[Router] Photo handler error:", error);
            return ctx.reply(
                "❌ مقدرتش أقرأ صورة الفاتورة، ممكن تصورها أوضح أو تكتبلي دفعت كام؟"
            );
        }
    });
}