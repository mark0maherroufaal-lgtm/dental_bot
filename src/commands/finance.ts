// src/commands/finance.ts
// Telegram Commands & Callbacks for Smart CFO Financial Manager (/budget, /bills, paybill_)

import { Bot } from "grammy";
import { isAuthorizedAdmin } from "../core/config";
import {
    BudgetOverview,
    RecurringCommitmentRow,
    addRecurringCommitment,
    evaluateBudgetAlertAfterExpense,
    getBudgetOverview,
    listRecurringCommitments,
    markCommitmentPaid,
    normalizeArabicDigits,
    parseEgyptianBudgetIntent,
    setMonthlyBudget
} from "../db/finance";

function renderProgressBar(percentage: number, length = 10): string {
    const clamped = Math.max(0, Math.min(100, Math.round(percentage)));
    const filled = Math.round((clamped / 100) * length);
    return "█".repeat(filled) + "░".repeat(Math.max(0, length - filled));
}

export function formatBudgetOverviewMessage(overview: BudgetOverview): string {
    if (overview.totalLimit <= 0 && overview.categoryStatuses.length === 0) {
        const lines = [
            "💼 **لوحة Smart CFO — الميزانية الشهرية**",
            "",
            "لسه محددتش سقف لميزانيتك الشهرية يا دكتور!",
            `• صرفت لحد دلوقتي الشهر ده: **${overview.totalSpent} EGP**`,
            `• 🦷 أدوات أسنان: **${overview.dentalSpent} EGP** | 👤 شخصي: **${overview.personalSpent} EGP**`,
            "",
            "ابدأ بتحديد ميزانيتك بأمر مثل:",
            "• `/budget 4000`",
            "• أو اكتب: `ميزانيتي ٤٠٠٠` أو `ميزانية أدوات الأسنان ١٥٠٠`"
        ];
        return lines.join("\n");
    }

    const statusIcon =
        overview.usedPercentage >= 100 ? "🚨" : overview.usedPercentage >= 80 ? "⚠️" : "✅";
    const bar = renderProgressBar(overview.usedPercentage);

    const lines: string[] = [
        `💼 **لوحة Smart CFO — ميزانية ${overview.monthKey}**`,
        "",
        `${statusIcon} **الإجمالي الشهري:** ${overview.totalSpent} / ${overview.totalLimit} EGP (${overview.usedPercentage}%)`,
        `[${bar}]`,
        `• المتبقي في الميزانية: **${overview.remainingBudget} EGP**`,
        `• التزامات غير مدفوعة: **${overview.unpaidCommitmentsTotal} EGP** (${overview.unpaidCommitments.length} التزام)`,
        `• الصافي الحر للصرف: **${overview.uncommittedRemaining} EGP**`,
        `• 🟢 **المتاح تصرفه النهارده بأمان:** **${overview.safeDailySpend} EGP/يوم** (باقي ${overview.daysLeftInMonth} يوم)`,
        "",
        `• 🦷 أدوات أسنان: **${overview.dentalSpent} EGP** | 👤 شخصي: **${overview.personalSpent} EGP**`
    ];

    if (overview.categoryStatuses.length > 0) {
        lines.push("", "📂 **ميزانيات الأقسام:**");
        for (const cat of overview.categoryStatuses) {
            const icon = cat.usedPercentage >= 100 ? "🚨" : cat.usedPercentage >= 80 ? "⚠️" : "▪️";
            lines.push(
                `${icon} ${cat.category}: **${cat.spent} / ${cat.monthlyLimit} EGP** (${cat.usedPercentage}%)`
            );
        }
    }

    return lines.join("\n");
}

export function formatBillsMessage(
    commitments: RecurringCommitmentRow[],
    monthKey: string
): string {
    if (commitments.length === 0) {
        return [
            "🧾 **التزاماتك وفواتيرك الشهرية**",
            "",
            "مفيش التزامات شهرية متسجلة لسه يا دكتور.",
            "أضف أول التزام بأمر مثل:",
            "• `/bills نت البيت 350 يوم 5`",
            "• أو اكتب: `اشتراك جيم 600 يوم 1`"
        ].join("\n");
    }

    const totalMonthly = commitments.reduce((sum, c) => sum + c.amount, 0);
    const unpaidTotal = commitments
        .filter((c) => c.last_paid_month !== monthKey)
        .reduce((sum, c) => sum + c.amount, 0);

    const lines: string[] = [
        `🧾 **التزاماتك الشهرية (${monthKey})**`,
        `• الإجمالي الشهري: **${totalMonthly} EGP** | غير مدفوع: **${unpaidTotal} EGP**`,
        ""
    ];

    commitments.forEach((bill, idx) => {
        const isPaid = bill.last_paid_month === monthKey;
        const badge = isPaid ? "✅ مدفوع" : `⏳ يوم ${bill.due_day}`;
        lines.push(`${idx + 1}. **${bill.title}** — ${bill.amount} EGP (${badge})`);
    });

    return lines.join("\n");
}

export function setupFinanceCommands(bot: Bot) {
    bot.command("budget", async (ctx) => {
        const userId = String(ctx.from?.id || "");
        if (!isAuthorizedAdmin(userId)) return;

        await ctx.replyWithChatAction("typing").catch(() => {});

        const rawArg = typeof ctx.match === "string" ? ctx.match.trim() : "";
        if (rawArg) {
            const normArg = normalizeArabicDigits(rawArg).trim();

            // Support "/budget 4000" or "/budget أدوات الأسنان 1500"
            const directNumMatch = normArg.match(/^(\d+(?:\.\d+)?)\s*(?:جنيه|ج|egp)?$/i);
            const parsedIntent = directNumMatch
                ? {
                      kind: "SET_BUDGET" as const,
                      category: "TOTAL",
                      monthlyLimit: Number(directNumMatch[1])
                  }
                : parseEgyptianBudgetIntent(
                      /^(?:ميزانية|ميزانيه|ميزانيتي)/u.test(normArg)
                          ? normArg
                          : `ميزانية ${normArg}`
                  );

            if (parsedIntent && parsedIntent.kind === "SET_BUDGET") {
                const saved = await setMonthlyBudget(
                    userId,
                    parsedIntent.monthlyLimit,
                    parsedIntent.category
                );
                if (!saved) {
                    return await ctx.reply("⚠️ تعذّر حفظ الميزانية حالياً. جرب تاني يا دكتور.");
                }
                const overview = await getBudgetOverview(userId);
                const label =
                    saved.category === "TOTAL"
                        ? "الميزانية الشهرية الكلية"
                        : `ميزانية ${saved.category}`;
                return await ctx.reply(
                    `✅ تم تحديث **${label}** إلى **${saved.monthly_limit} EGP**!\n\n${formatBudgetOverviewMessage(overview)}`,
                    { parse_mode: "Markdown" }
                );
            }
        }

        const overview = await getBudgetOverview(userId);
        const unpaidButtons = overview.unpaidCommitments
            .filter((b) => Boolean(b.id))
            .slice(0, 4)
            .map((b) => [
                {
                    text: `✅ دفع: ${b.title} (${b.amount} ج)`,
                    callback_data: `paybill_${b.id}`
                }
            ]);

        return await ctx.reply(formatBudgetOverviewMessage(overview), {
            parse_mode: "Markdown",
            reply_markup:
                unpaidButtons.length > 0 ? { inline_keyboard: unpaidButtons } : undefined
        });
    });

    bot.command("bills", async (ctx) => {
        const userId = String(ctx.from?.id || "");
        if (!isAuthorizedAdmin(userId)) return;

        await ctx.replyWithChatAction("typing").catch(() => {});

        const rawArg = typeof ctx.match === "string" ? ctx.match.trim() : "";
        if (rawArg) {
            const parsed = parseEgyptianBudgetIntent(
                /^(?:التزام|اشتراك|فاتورة|فاتوره|إيجار|ايجار|قسط)/u.test(rawArg)
                    ? rawArg
                    : `التزام شهري ${rawArg}`
            );
            if (parsed && parsed.kind === "ADD_BILL") {
                const saved = await addRecurringCommitment(userId, {
                    title: parsed.title,
                    amount: parsed.amount,
                    category: parsed.category,
                    dueDay: parsed.dueDay
                });
                if (!saved) {
                    return await ctx.reply("⚠️ تعذّر إضافة الالتزام الشهري. جرب تاني يا دكتور.");
                }
                return await ctx.reply(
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
        }

        const overview = await getBudgetOverview(userId);
        const bills = await listRecurringCommitments(userId);
        const unpaidButtons = bills
            .filter((b) => Boolean(b.id) && b.last_paid_month !== overview.monthKey)
            .map((b) => [
                {
                    text: `✅ تم الدفع: ${b.title} (${b.amount} ج)`,
                    callback_data: `paybill_${b.id}`
                }
            ]);

        return await ctx.reply(formatBillsMessage(bills, overview.monthKey), {
            parse_mode: "Markdown",
            reply_markup:
                unpaidButtons.length > 0 ? { inline_keyboard: unpaidButtons } : undefined
        });
    });

    bot.callbackQuery(/^paybill_(.+)$/, async (ctx) => {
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

        const commitmentId = ctx.match[1];
        const res = await markCommitmentPaid(commitmentId, userId);

        if (!res.commitment) {
            await ctx
                .answerCallbackQuery({ text: "الالتزام ده غير موجود أو ممسوح." })
                .catch(() => {});
            return;
        }

        if (res.alreadyPaid) {
            await ctx
                .answerCallbackQuery({ text: "الالتزام ده متسجل مدفوع بالفعل الشهر ده ✅" })
                .catch(() => {});
            return;
        }

        await ctx
            .answerCallbackQuery({
                text: `✅ تم دفع ${res.commitment.title} وتسجيله كمصروف!`
            })
            .catch(() => {});

        const existingRows =
            (ctx.callbackQuery?.message as any)?.reply_markup?.inline_keyboard || [];
        const remainingRows = existingRows
            .map((row: any[]) =>
                row.filter((btn: any) => btn?.callback_data !== `paybill_${commitmentId}`)
            )
            .filter((row: any[]) => row.length > 0);

        await ctx
            .editMessageReplyMarkup({
                reply_markup: { inline_keyboard: remainingRows }
            })
            .catch(() => {});

        const alertMsg = await evaluateBudgetAlertAfterExpense(userId, {
            amount: res.commitment.amount,
            category: res.commitment.category,
            description: res.commitment.title
        });

        const confirmLines = [
            `✅ تم تأكيد دفع **${res.commitment.title}** (${res.commitment.amount} EGP) وتسجيله تلقائياً في مصاريف الشهر.`
        ];
        if (alertMsg) {
            confirmLines.push("", alertMsg);
        }

        await ctx
            .reply(confirmLines.join("\n"), { parse_mode: "Markdown" })
            .catch(() => {});
    });
}
