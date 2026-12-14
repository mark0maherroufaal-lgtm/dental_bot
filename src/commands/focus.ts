// src/commands/focus.ts
// Pomodoro / Focus Sprint timer (/focus) & Free Phone-Ring Test/Setup command (/calltest)

import { Bot } from "grammy";
import { isAuthorizedAdmin } from "../core/config";
import {
    formatTimeToArabic12h,
    getCurrentDateStr,
    getCurrentTimeStr
} from "../core/timezone";
import { createDailyTasks } from "../db/tasks";
import { supabase } from "../supabase";
import { getRingSetupStatus, triggerPhoneRing, RingMode } from "../services/ringEngine";

const DEFAULT_FOCUS_MINUTES = 25;
const MIN_FOCUS_MINUTES = 5;
const MAX_FOCUS_MINUTES = 180;
const DEFAULT_FOCUS_TOPIC = "جلسة تركيز ومذاكرة";

const FOCUS_RING_REGEX = /(?:^|\s)(?:رن\s*عليا|رن\s*علي|رن|اتصل\s*بيا|اتصل|منبه|ring\s*me|call\s*me|ring|call)(?=\s|$|[،,.!?])/i;

export function parseFocusCommandArgs(rawText: string): {
    minutes: number;
    topic: string;
    ringOnDone: boolean;
} {
    const withoutCmd = String(rawText || "")
        .replace(/^\/focus(?:@[A-Za-z0-9_]+)?/i, "")
        .trim();

    if (!withoutCmd) {
        return {
            minutes: DEFAULT_FOCUS_MINUTES,
            topic: DEFAULT_FOCUS_TOPIC,
            ringOnDone: false
        };
    }

    const ringOnDone = FOCUS_RING_REGEX.test(withoutCmd);

    let minutes = DEFAULT_FOCUS_MINUTES;
    let working = withoutCmd;

    const numMatch = working.match(/(?:^|\s)(\d{1,4})(?:\s*(?:دقيقة|دقايق|دقائق|د|min|mins|minutes|m))?(?=\s|$|[،,.!?])/i);
    if (numMatch) {
        const parsed = parseInt(numMatch[1], 10);
        if (!Number.isNaN(parsed)) {
            minutes = Math.min(MAX_FOCUS_MINUTES, Math.max(MIN_FOCUS_MINUTES, parsed));
            working = working.replace(numMatch[0], " ");
        }
    }

    const cleanedTopic = working
        .replace(
            /(?:^|\s)(?:رن\s*عليا|رن\s*علي|رن|اتصل\s*بيا|اتصل|منبه|ring\s*me|call\s*me|ring|call)(?=\s|$|[،,.!?])/gi,
            " "
        )
        .replace(/\s+/g, " ")
        .trim();

    return {
        minutes,
        topic: cleanedTopic || DEFAULT_FOCUS_TOPIC,
        ringOnDone
    };
}

async function scheduleFocusNotification(params: {
    taskId: string;
    telegramId: string;
    scheduledAtIso: string;
    ringMode: RingMode;
}): Promise<void> {
    const { error } = await supabase.from("notifications").insert([
        {
            task_id: params.taskId,
            telegram_id: params.telegramId,
            scheduled_at: params.scheduledAtIso,
            status: "PENDING",
            ring_mode: params.ringMode
        }
    ]);

    if (error && /ring_mode|column|schema cache/i.test(String(error.message || ""))) {
        await supabase.from("notifications").insert([
            {
                task_id: params.taskId,
                telegram_id: params.telegramId,
                scheduled_at: params.scheduledAtIso,
                status: "PENDING"
            }
        ]);
    }
}

export function setupFocusCommands(bot: Bot): void {
    bot.command("focus", async (ctx) => {
        const userId = String(ctx.from?.id || "");
        if (!isAuthorizedAdmin(userId)) {
            return ctx.reply("عذراً، هذا البوت مخصص لدكتور ماركو فقط.");
        }

        const { minutes, topic, ringOnDone } = parseFocusCommandArgs(ctx.message?.text || "");
        const targetDate = new Date(Date.now() + minutes * 60_000);
        const dueDate = getCurrentDateStr(targetDate);
        const dueTime = `${getCurrentTimeStr(targetDate).slice(0, 5)}:00`;
        const friendlyEnd = formatTimeToArabic12h(dueTime);

        const tasks = await createDailyTasks(userId, [
            {
                title: `🎯 جلسة تركيز: ${topic} (${minutes} د)`,
                due_date: dueDate,
                time: dueTime,
                category: "FOCUS_SPRINT",
                priority: ringOnDone ? "High" : "Medium",
                duration_minutes: minutes,
                xp_reward: 20,
                source: "FOCUS_TIMER"
            }
        ]);

        const task = tasks[0];
        if (!task) {
            return ctx.reply("⚠️ حصلت مشكلة في بدء جلسة التركيز، جرب تاني.");
        }

        await scheduleFocusNotification({
            taskId: task.id,
            telegramId: userId,
            scheduledAtIso: targetDate.toISOString(),
            ringMode: ringOnDone ? "CALL_IMMEDIATE" : "NONE"
        });

        const ringLine = ringOnDone
            ? "\n📞 تم تفعيل الرن التلقائي (مكالمة/منبّه) أول ما الجلسة تخلص!"
            : "";

        return ctx.reply(
            `🎯 **بدأت جلسة التركيز يا دكتور!**\n\n📚 الموضوع: ${topic}\n⏱️ المدة: ${minutes} دقيقة (تخلص الساعة ${friendlyEnd})\n⭐ المكافأة: +20 XP${ringLine}\n\nاقفل المشتتات وابدأ دلوقتي! 💪`,
            {
                parse_mode: "Markdown",
                reply_markup: {
                    inline_keyboard: [
                        [
                            {
                                text: "✅ خلصت الجلسة (+20 XP)",
                                callback_data: `tdo_${task.id}`
                            }
                        ]
                    ]
                }
            }
        );
    });

    bot.command("calltest", async (ctx) => {
        const userId = String(ctx.from?.id || "");
        if (!isAuthorizedAdmin(userId)) {
            return ctx.reply("عذراً، هذا البوت مخصص لدكتور ماركو فقط.");
        }

        const status = getRingSetupStatus();
        if (!status.anyConfigured) {
            return ctx.reply(
                [
                    "📞 **تفعيل الرن المجاني 100% في 10 ثواني:**",
                    "",
                    "1️⃣ **مكالمة تليجرام مجانية (CallMeBot):**",
                    "• افتح البوت `@CallMeBot_txtbot` على تليجرام واضغط `/start` لتفعيل المكالمات.",
                    "• ضيف المتغير `CALLMEBOT_USER` في إعدادات Vercel بقيمة يوزرك (مثال: `@dr_marko`).",
                    "",
                    "2️⃣ **منبّه طوارئ اختياري (ntfy — مجاني):**",
                    "• نزّل تطبيق `ntfy` على موبايلك واشترك في Topic خاص بيك.",
                    "• ضيف المتغير `NTFY_TOPIC` في Vercel بنفس اسم الـ Topic.",
                    "",
                    "بعدها ابعت `/calltest` تاني وهيرن عليك فوراً! 🔔"
                ].join("\n"),
                { parse_mode: "Markdown" }
            );
        }

        await ctx.reply("📞 جاري إرسال رن اختباري على موبايلك الآن...");

        const result = await triggerPhoneRing({
            title: "اختبار الرن من مساعدك الشخصي دكتور ماركو",
            urgencyLabel: "اختبار الرن"
        });

        const lines: string[] = ["📊 **نتيجة اختبار الرن:**"];
        lines.push(
            `• مكالمة تليجرام (CallMeBot): ${
                status.callMeBotConfigured
                    ? result.calledTelegram
                        ? "✅ تم الإرسال بنجاح"
                        : "❌ فشل الإرسال"
                    : "⚪ غير مُفعّل"
            }`
        );
        lines.push(
            `• منبّه الطوارئ (ntfy.sh): ${
                status.ntfyConfigured
                    ? result.pushedNtfy
                        ? "✅ تم الإرسال بنجاح"
                        : "❌ فشل الإرسال"
                    : "⚪ غير مُفعّل"
            }`
        );

        if (result.errors.length > 0) {
            lines.push(`\n⚠️ تفاصيل الأخطاء:\n${result.errors.map((e) => `- ${e}`).join("\n")}`);
        }

        return ctx.reply(lines.join("\n"), { parse_mode: "Markdown" });
    });
}
