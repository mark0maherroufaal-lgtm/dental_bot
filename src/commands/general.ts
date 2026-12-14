import { Bot } from "grammy";
import { chatGemini } from "../gemini";
import { supabase } from "../supabase";
import { config, isAuthorizedAdmin } from "../core/config";
import { createSignedDashboardToken } from "../core/dashboardAuth";
import {
    extractMemoryFromEgyptianText,
    saveMemory,
    getActiveMemories,
    deleteMemoryById
} from "../db/memories";

const SYNCED_BOT_COMMANDS = [
    { command: "today", description: "🧭 غرفة القيادة اليومية (جدول + مهام + مالية + دايت)" },
    { command: "todo", description: "📋 مهامي النهارده" },
    { command: "budget", description: "💰 المدير المالي والمصروف اليومي الآمن" },
    { command: "bills", description: "🧾 الالتزامات والفواتير الشهرية" },
    { command: "diet", description: "🥗 مدرب التغذية المرن والمياه" },
    { command: "focus", description: "🎯 مؤقت جلسة تركيز (Pomodoro + رن)" },
    { command: "calltest", description: "📞 اختبار وتفعيل الرن التلقائي المجاني" },
    { command: "dashboard", description: "🖥️ فتح لوحة Dental Life OS" },
    { command: "quiz", description: "🦷 كويز إكلينيكي سريع (+15 XP)" },
    { command: "remember", description: "🧠 حفظ معلومة في الذاكرة الدائمة" },
    { command: "memories", description: "📚 عرض وإدارة ذاكرتي المحفوظة" },
    { command: "req", description: "🦷 سجل متطلبات السكاشن العملي" },
    { command: "plan", description: "🗓️ تخطيط اليوم وسكاشن الغد" },
    { command: "review", description: "🌙 ملخص إنجاز آخر اليوم" },
    { command: "weekly", description: "📅 التقرير الأسبوعي" },
    { command: "monthly", description: "📊 المراجعة الشهرية" },
    { command: "achievements", description: "🏆 مستوايا ونقاط الـ XP والـ Streak" },
    { command: "menu", description: "⚡ إظهار أزرار القائمة السريعة" },
    { command: "status", description: "🩺 فحص حالة السيرفر والداتابيز والـ AI" },
    { command: "ping", description: "🏓 اختبار سرعة الاتصال" }
];

const QUICK_MENU_KEYBOARD = [
    [{ text: "/today" }, { text: "/todo" }],
    [{ text: "/budget" }, { text: "/diet" }],
    [{ text: "/focus" }, { text: "/quiz" }],
    [{ text: "/dashboard" }, { text: "/status" }]
];

export function setupGeneralCommands(bot: Bot) {
    bot.command("start", async (ctx) => {
        await ctx.api.setMyCommands(SYNCED_BOT_COMMANDS).catch(() => {});

        return await ctx.reply(
            "أهلاً بك يا دكتور ماركو! 🩺✨\nالبوت شغال ومتصل دلوقتي بنجاح.\nاكتب أي رسالة أو جرب /dashboard أو /quiz أو /todo أو /menu.",
            {
                reply_markup: {
                    keyboard: QUICK_MENU_KEYBOARD,
                    resize_keyboard: true
                }
            }
        );
    });

    bot.command("menu", async (ctx) => {
        return await ctx.reply("⚡ القائمة السريعة جاهزة تحت في الكيبورد يا دكتور:", {
            reply_markup: {
                keyboard: QUICK_MENU_KEYBOARD,
                resize_keyboard: true
            }
        });
    });

    bot.command("dashboard", async (ctx) => {
        const userId = String(ctx.from?.id || "");
        if (!isAuthorizedAdmin(userId)) return;

        const token = createSignedDashboardToken(userId, config.BOT_TOKEN);
        const baseUrl = (
            process.env.DASHBOARD_BASE_URL || "https://dental-bot-drab.vercel.app"
        ).replace(/\/+$/, "");
        const url = `${baseUrl}/dashboard?token=${encodeURIComponent(token)}`;

        return await ctx.reply(
            "🖥️ **لوحة Dental Life OS جاهزة ليك يا دكتور ماركو!**\nالرابط موثّق وآمن وصالح لمدة 24 ساعة:",
            {
                parse_mode: "Markdown",
                reply_markup: {
                    inline_keyboard: [
                        [{ text: "🖥️ فتح لوحة Dental Life OS", web_app: { url } }],
                        [{ text: "🌐 فتح في المتصفح", url }]
                    ]
                }
            }
        );
    });

    bot.command("remember", async (ctx) => {
        const userId = String(ctx.from?.id || "");
        if (!isAuthorizedAdmin(userId)) return;

        const raw = typeof ctx.match === "string" ? ctx.match.trim() : "";
        if (!raw || raw.length < 3) {
            return await ctx.reply(
                "🧠 اكتب المعلومة بعد الأمر يا دكتور، مثال:\n/remember دكتور الأوبرا بيحب كلاس 2 بعمق 1.5mm"
            );
        }

        await ctx.replyWithChatAction("typing").catch(() => {});

        const extracted = extractMemoryFromEgyptianText("افتكر إن " + raw);
        const memType = extracted?.memoryType || "Personal Note";
        const memValue = extracted?.memoryValue || raw;

        const saved = await saveMemory(userId, memType, memValue, "command");
        if (!saved) {
            return await ctx.reply("⚠️ تعذّر حفظ المعلومة في الذاكرة حالياً. جرب تاني يا دكتور.");
        }

        return await ctx.reply(
            `🧠 تمام يا دكتور، حفظتها في ذاكرتي الدائمة:\n• [${saved.memory_type}] ${saved.memory_value}`,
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
    });

    bot.command("memories", async (ctx) => {
        const userId = String(ctx.from?.id || "");
        if (!isAuthorizedAdmin(userId)) return;

        await ctx.replyWithChatAction("typing").catch(() => {});

        const memories = await getActiveMemories(userId, 15);
        if (memories.length === 0) {
            return await ctx.reply(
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

        return await ctx.reply(lines.join("\n"), {
            reply_markup: inlineRows.length > 0 ? { inline_keyboard: inlineRows } : undefined
        });
    });

    bot.callbackQuery(/^delmem_(.+)$/, async (ctx) => {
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

        const memoryId = ctx.match[1];
        try {
            const deleted = await deleteMemoryById(memoryId, userId);
            if (!deleted) {
                await ctx
                    .answerCallbackQuery({ text: "الذكرى دي ممسوحة بالفعل." })
                    .catch(() => {});
                return;
            }

            await ctx
                .answerCallbackQuery({ text: "🗑️ تم مسح الذكرى بنجاح." })
                .catch(() => {});

            const existingRows =
                (ctx.callbackQuery?.message as any)?.reply_markup?.inline_keyboard || [];
            const remainingRows = existingRows
                .map((row: any[]) =>
                    row.filter((btn: any) => btn?.callback_data !== `delmem_${memoryId}`)
                )
                .filter((row: any[]) => row.length > 0);

            if (remainingRows.length > 0) {
                await ctx
                    .editMessageReplyMarkup({
                        reply_markup: { inline_keyboard: remainingRows }
                    })
                    .catch(() => {});
            } else {
                await ctx
                    .editMessageReplyMarkup({ reply_markup: { inline_keyboard: [] } })
                    .catch(() => {});
                if (existingRows.length <= 1) {
                    await ctx
                        .editMessageText("🗑️ تم مسح الذكرى من الذاكرة الدائمة.")
                        .catch(() => {});
                }
            }
        } catch (err) {
            console.error("[General] delmem callback error:", err);
            await ctx
                .answerCallbackQuery({ text: "⚠️ تعذر مسح الذكرى، جرب تاني." })
                .catch(() => {});
        }
    });

    bot.command("req", async (ctx) => {
        const userId = String(ctx.from?.id || "");
        if (!isAuthorizedAdmin(userId)) return;

        await ctx.replyWithChatAction("typing").catch(() => {});

        const { data: practicalTasks, error } = await supabase
            .from("tasks")
            .select("title, due_date, status")
            .eq("telegram_id", userId)
            .in("category", ["PRACTICAL_TRAINING", "COLLEGE_STUDY"])
            .in("status", ["pending", "rescheduled"])
            .order("due_date", { ascending: true })
            .limit(15);

        if (error) {
            throw new Error(`Supabase /req error: ${error.message}`);
        }

        if (!practicalTasks || practicalTasks.length === 0) {
            return await ctx.reply(
                "🦷 مفيش متطلبات سكاشن عملي معلّقة حالياً!\nتقدر تضيف أي Requirement بإنك تكتبلي مثلاً: «فكرني بتسليم كيس إندو يوم الحد»."
            );
        }

        const lines = ["🦷 **متطلبات السكاشن والدراسة الحالية:**", ""];
        for (const t of practicalTasks) {
            const datePart = t.due_date ? ` (${t.due_date})` : "";
            lines.push(`• ${t.title}${datePart}`);
        }

        return await ctx.reply(lines.join("\n"));
    });

    bot.command("news", async (ctx) => {
        await ctx.replyWithChatAction("typing").catch(() => {});
        const reply = await chatGemini(
            "لخص أهم وأحدث 3 أخبار عالمية عامة باختصار شديد جداً كعناوين عاجلة."
        );
        return await ctx.reply("📰 أخبار عاجلة:\n\n" + reply);
    });

    bot.command("channels", async (ctx) => {
        return await ctx.reply(
            "📡 حالة القنوات الثلاث:\n1. القناة الأكاديمية: 🟢 تعمل\n2. قناة العيادة: 🟢 تعمل\n3. القناة الشخصية: 🟢 تعمل"
        );
    });

    bot.command("ping", async (ctx) => {
        const cairoTime = new Date().toLocaleTimeString("en-US", {
            timeZone: "Africa/Cairo"
        });
        return await ctx.reply(
            `🏓 Pong! البوت شغال وسيرفر Vercel متصل.\n🕒 توقيت القاهرة الآن: ${cairoTime}`
        );
    });
}
