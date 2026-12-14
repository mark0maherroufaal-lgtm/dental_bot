// src/commands/diet.ts
// Telegram Commands & Callbacks for Flexible Diet Coach (/diet, water_, dietmode_, deldiet_, expdiet_)

import { Bot } from "grammy";
import { isAuthorizedAdmin } from "../core/config";
import {
    DietGoalMode,
    TodayDietSummary,
    deleteDietLogById,
    estimateMealMacrosWithFallback,
    getTodayDietSummary,
    logMealEntry,
    logWaterIntake,
    parseEgyptianDietIntent,
    updateDietTargets
} from "../db/diet";

const MODE_LABELS_AR: Record<DietGoalMode, string> = {
    flexible: "🥗 مرن (Flexible)",
    cut: "🔥 تنشيف (Cut)",
    bulk: "💪 تضخيم (Bulk)",
    maintain: "⚖️ تثبيت (Maintain)"
};

function renderProgressBar(percentage: number, length = 10): string {
    const clamped = Math.max(0, Math.min(100, Math.round(percentage)));
    const filled = Math.round((clamped / 100) * length);
    return "█".repeat(filled) + "░".repeat(Math.max(0, length - filled));
}

export function formatTodayDietMessage(summary: TodayDietSummary): string {
    const p = summary.profile;
    const modeLabel = MODE_LABELS_AR[p.goal_mode] || MODE_LABELS_AR.flexible;
    const calBar = renderProgressBar(summary.caloriesPercentage);
    const protBar = renderProgressBar(summary.proteinPercentage);
    const waterBar = renderProgressBar(summary.waterPercentage);

    const lines: string[] = [
        `🥗 **مدرب التغذية المرن — ${summary.dateStr}**`,
        `النظام الحالي: **${modeLabel}**`,
        "",
        `🔥 **السعرات:** ${summary.consumedCalories} / ${p.daily_calories_target} kcal (${summary.caloriesPercentage}%)`,
        `[${calBar}] • متبقي: **${summary.remainingCalories} kcal**`,
        "",
        `🍗 **البروتين:** ${summary.consumedProteinG} / ${p.daily_protein_g_target}g (${summary.proteinPercentage}%)`,
        `[${protBar}] • متبقي: **${summary.remainingProteinG}g**`,
        "",
        `🍚 كارب: **${summary.consumedCarbsG}/${p.daily_carbs_g_target}g** | 🥑 دهون: **${summary.consumedFatG}/${p.daily_fat_g_target}g**`,
        "",
        `💧 **المياه:** ${summary.consumedWaterMl} / ${p.daily_water_ml_target} ml (${summary.waterPercentage}%)`,
        `[${waterBar}]`
    ];

    const mealLogs = summary.logs.filter((l) => l.meal_type !== "water");
    if (mealLogs.length > 0) {
        lines.push("", "🍽️ **وجبات النهارده:**");
        mealLogs.slice(-6).forEach((m, idx) => {
            lines.push(
                `${idx + 1}. ${m.meal_title} — **${m.calories} kcal** (${m.protein_g}g P)`
            );
        });
    } else {
        lines.push(
            "",
            "🍽️ لسه مسجلتش وجبات النهارده — اكتبلي ببساطة: «فطرت ٣ بيضات ورغيف بلدي وجبنة قريش»!"
        );
    }

    return lines.join("\n");
}

function buildDietKeyboard(summary: TodayDietSummary) {
    const rows: Array<Array<{ text: string; callback_data: string }>> = [
        [
            { text: "💧 +250ml", callback_data: "water_250" },
            { text: "💧 +500ml", callback_data: "water_500" }
        ],
        [
            { text: "🔥 تنشيف", callback_data: "dietmode_cut" },
            { text: "💪 تضخيم", callback_data: "dietmode_bulk" },
            { text: "⚖️ تثبيت", callback_data: "dietmode_maintain" }
        ]
    ];

    const latestMeals = summary.logs
        .filter((l) => l.meal_type !== "water" && Boolean(l.id))
        .slice(-2);

    for (const meal of latestMeals) {
        const shortTitle =
            meal.meal_title.length > 22
                ? `${meal.meal_title.slice(0, 22)}…`
                : meal.meal_title;
        rows.push([
            {
                text: `🗑️ مسح: ${shortTitle}`,
                callback_data: `deldiet_${meal.id}`
            }
        ]);
    }

    return { inline_keyboard: rows };
}

export function setupDietCommands(bot: Bot) {
    bot.command("diet", async (ctx) => {
        const userId = String(ctx.from?.id || "");
        if (!isAuthorizedAdmin(userId)) return;

        await ctx.replyWithChatAction("typing").catch(() => {});

        const rawArg = typeof ctx.match === "string" ? ctx.match.trim() : "";
        if (rawArg) {
            // Direct mode shortcut: /diet cut | bulk | maintain | flexible
            if (/^(flexible|cut|bulk|maintain)$/i.test(rawArg)) {
                const mode = rawArg.toLowerCase() as DietGoalMode;
                await updateDietTargets(userId, { goalMode: mode });
                const summary = await getTodayDietSummary(userId);
                return await ctx.reply(
                    `✅ تم تفعيل نظام **${MODE_LABELS_AR[mode]}**!\n\n${formatTodayDietMessage(summary)}`,
                    {
                        parse_mode: "Markdown",
                        reply_markup: buildDietKeyboard(summary)
                    }
                );
            }

            const intent = parseEgyptianDietIntent(rawArg);
            if (intent?.kind === "LOG_WATER") {
                await logWaterIntake(userId, intent.waterMl);
                const summary = await getTodayDietSummary(userId);
                return await ctx.reply(
                    `💧 تم تسجيل **${intent.waterMl} ml** ميه!\n\n${formatTodayDietMessage(summary)}`,
                    {
                        parse_mode: "Markdown",
                        reply_markup: buildDietKeyboard(summary)
                    }
                );
            }

            if (intent?.kind === "SET_TARGETS") {
                await updateDietTargets(userId, {
                    goalMode: intent.goalMode,
                    calories: intent.calories,
                    proteinG: intent.proteinG,
                    waterMl: intent.waterMl
                });
                const summary = await getTodayDietSummary(userId);
                return await ctx.reply(
                    `✅ تم تحديث أهدافك الغذائية!\n\n${formatTodayDietMessage(summary)}`,
                    {
                        parse_mode: "Markdown",
                        reply_markup: buildDietKeyboard(summary)
                    }
                );
            }

            if (!intent || intent.kind === "LOG_MEAL") {
                const mealText = intent?.kind === "LOG_MEAL" ? intent.mealText : rawArg;
                const est = await estimateMealMacrosWithFallback(mealText);
                const saved = await logMealEntry(userId, {
                    mealTitle: est.mealTitle,
                    calories: est.calories,
                    proteinG: est.proteinG,
                    carbsG: est.carbsG,
                    fatG: est.fatG,
                    mealType: intent?.kind === "LOG_MEAL" ? intent.mealType : "meal",
                    source: "command"
                });
                const summary = await getTodayDietSummary(userId);
                const buttons: Array<Array<{ text: string; callback_data: string }>> = [
                    [
                        { text: "💧 +250ml", callback_data: "water_250" },
                        { text: "💧 +500ml", callback_data: "water_500" }
                    ]
                ];
                if (saved?.id) {
                    buttons.push([
                        { text: "🗑️ مسح الوجبة", callback_data: `deldiet_${saved.id}` }
                    ]);
                }
                return await ctx.reply(
                    `✅ تم تسجيل الوجبة: **${est.mealTitle}**\n🔥 ${est.calories} kcal | 🍗 ${est.proteinG}g بروتين | 🍚 ${est.carbsG}g كارب | 🥑 ${est.fatG}g دهون\n\n• المتبقي النهارده: **${summary.remainingCalories} kcal** و **${summary.remainingProteinG}g بروتين**`,
                    {
                        parse_mode: "Markdown",
                        reply_markup: { inline_keyboard: buttons }
                    }
                );
            }
        }

        const summary = await getTodayDietSummary(userId);
        return await ctx.reply(formatTodayDietMessage(summary), {
            parse_mode: "Markdown",
            reply_markup: buildDietKeyboard(summary)
        });
    });

    // Quick water buttons: water_250, water_500
    bot.callbackQuery(/^water_(\d+)$/, async (ctx) => {
        const userId = String(ctx.from?.id || "");
        if (!isAuthorizedAdmin(userId)) {
            await ctx
                .answerCallbackQuery({
                    text: "عذراً، هذا البوت خاص بدكتور ماركو فقط.",
                    show_alert: true
                })
                .catch(() => {});
            return;
        }

        const ml = parseInt(ctx.match[1], 10);
        if (!ml || ml <= 0) {
            await ctx.answerCallbackQuery({ text: "كمية مياه غير صالحة." }).catch(() => {});
            return;
        }

        await logWaterIntake(userId, ml);
        const summary = await getTodayDietSummary(userId);

        await ctx
            .answerCallbackQuery({
                text: `💧 +${ml}ml! إجمالي اليوم: ${summary.consumedWaterMl}/${summary.profile.daily_water_ml_target}ml`
            })
            .catch(() => {});

        await ctx
            .editMessageText(formatTodayDietMessage(summary), {
                parse_mode: "Markdown",
                reply_markup: buildDietKeyboard(summary)
            })
            .catch(() => {});
    });

    // Goal preset switching: dietmode_cut, dietmode_bulk, dietmode_maintain, dietmode_flexible
    bot.callbackQuery(/^dietmode_(flexible|cut|bulk|maintain)$/, async (ctx) => {
        const userId = String(ctx.from?.id || "");
        if (!isAuthorizedAdmin(userId)) {
            await ctx
                .answerCallbackQuery({
                    text: "عذراً، هذا البوت خاص بدكتور ماركو فقط.",
                    show_alert: true
                })
                .catch(() => {});
            return;
        }

        const mode = ctx.match[1] as DietGoalMode;
        await updateDietTargets(userId, { goalMode: mode });
        const summary = await getTodayDietSummary(userId);

        await ctx
            .answerCallbackQuery({
                text: `✅ تم التحويل إلى نظام ${MODE_LABELS_AR[mode]}`
            })
            .catch(() => {});

        await ctx
            .editMessageText(formatTodayDietMessage(summary), {
                parse_mode: "Markdown",
                reply_markup: buildDietKeyboard(summary)
            })
            .catch(() => {});
    });

    // Delete diet log: deldiet_<logId>
    bot.callbackQuery(/^deldiet_(.+)$/, async (ctx) => {
        const userId = String(ctx.from?.id || "");
        if (!isAuthorizedAdmin(userId)) {
            await ctx
                .answerCallbackQuery({
                    text: "عذراً، هذا البوت خاص بدكتور ماركو فقط.",
                    show_alert: true
                })
                .catch(() => {});
            return;
        }

        const logId = ctx.match[1];
        const deleted = await deleteDietLogById(logId, userId);

        if (!deleted) {
            await ctx
                .answerCallbackQuery({ text: "الوجبة دي ممسوحة بالفعل." })
                .catch(() => {});
            return;
        }

        await ctx
            .answerCallbackQuery({ text: "🗑️ تم مسح الوجبة من سجل النهارده." })
            .catch(() => {});

        const summary = await getTodayDietSummary(userId);
        await ctx
            .editMessageText(formatTodayDietMessage(summary), {
                parse_mode: "Markdown",
                reply_markup: buildDietKeyboard(summary)
            })
            .catch(() => {});
    });

    // Expense -> Diet Bridge: expdiet_<expenseId>
    bot.callbackQuery(/^expdiet_(.+)$/, async (ctx) => {
        const userId = String(ctx.from?.id || "");
        if (!isAuthorizedAdmin(userId)) {
            await ctx
                .answerCallbackQuery({
                    text: "عذراً، هذا البوت خاص بدكتور ماركو فقط.",
                    show_alert: true
                })
                .catch(() => {});
            return;
        }

        const expenseId = ctx.match[1];
        try {
            // Lazy require keeps unit tests zero-env / zero-network.
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { supabase } = require("../supabase") as { supabase: any };

            const { data: exp, error } = await supabase
                .from("expenses")
                .select("*")
                .eq("id", expenseId)
                .eq("telegram_id", userId)
                .maybeSingle();

            if (error || !exp) {
                await ctx
                    .answerCallbackQuery({ text: "المصروف ده غير موجود حالياً." })
                    .catch(() => {});
                return;
            }

            const mealDesc = [exp.description, exp.merchant]
                .filter((v) => Boolean(v && String(v).trim()))
                .join(" — ") || String(exp.category || "وجبة");

            const estimate = await estimateMealMacrosWithFallback(mealDesc);
            const saved = await logMealEntry(userId, {
                mealTitle: estimate.mealTitle,
                calories: estimate.calories,
                proteinG: estimate.proteinG,
                carbsG: estimate.carbsG,
                fatG: estimate.fatG,
                source: "expense_bridge"
            });

            await ctx
                .answerCallbackQuery({
                    text: `🥗 تم تسجيلها في الدايت (${estimate.calories} kcal)!`
                })
                .catch(() => {});

            const existingRows =
                (ctx.callbackQuery?.message as any)?.reply_markup?.inline_keyboard || [];
            const remainingRows = existingRows
                .map((row: any[]) =>
                    row.filter((btn: any) => btn?.callback_data !== `expdiet_${expenseId}`)
                )
                .filter((row: any[]) => row.length > 0);

            await ctx
                .editMessageReplyMarkup({
                    reply_markup: { inline_keyboard: remainingRows }
                })
                .catch(() => {});

            const summary = await getTodayDietSummary(userId);
            const replyButtons: Array<Array<{ text: string; callback_data: string }>> = [];
            if (saved?.id) {
                replyButtons.push([
                    { text: "🗑️ مسح الوجبة", callback_data: `deldiet_${saved.id}` },
                    { text: "💧 +250ml", callback_data: "water_250" }
                ]);
            }

            await ctx
                .reply(
                    `🥗 **تم ربط المصروف بسجل التغذية تلقائياً!**\n• الوجبة: **${estimate.mealTitle}**\n• 🔥 ${estimate.calories} kcal | 🍗 ${estimate.proteinG}g بروتين | 🍚 ${estimate.carbsG}g كارب | 🥑 ${estimate.fatG}g دهون\n• المتبقي النهارده: **${summary.remainingCalories} kcal** و **${summary.remainingProteinG}g بروتين**`,
                    {
                        parse_mode: "Markdown",
                        reply_markup:
                            replyButtons.length > 0
                                ? { inline_keyboard: replyButtons }
                                : undefined
                    }
                )
                .catch(() => {});
        } catch (err: any) {
            console.error("[diet] expdiet_ bridge error:", err?.message || err);
            await ctx
                .answerCallbackQuery({ text: "تعذّر ربط المصروف بالدايت حالياً." })
                .catch(() => {});
        }
    });
}
