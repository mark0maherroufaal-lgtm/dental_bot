// api/bot.ts (webhook_api.ts)
// Stage 8: Hardened Vercel Webhook Endpoint + Auto-Registration of Telegram Bot Commands Menu

import { VercelRequest, VercelResponse } from "@vercel/node";
import { BotError } from "grammy";
import { bot } from "../src/bot";
import { config } from "../src/core/config";
import { ErrorRegistry } from "../src/core/ErrorRegistry";
import { claimProcessedUpdate } from "../src/db/idempotency";

let initialized = false;

export const BOT_COMMANDS_MENU = [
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

export default async function handler(req: VercelRequest, res: VercelResponse) {
    if (req.method !== "POST") {
        return res.status(200).send("Dr. Marko Personal AI Assistant Bot is alive and ready!");
    }

    // 1. Validate Telegram Webhook Secret Token if configured
    const secret = config.WEBHOOK_SECRET;
    if (secret) {
        const headerSecret = req.headers["x-telegram-bot-api-secret-token"];
        if (headerSecret !== secret) {
            console.warn("[Webhook] Unauthorized webhook request rejected.");
            return res.status(401).send("Unauthorized");
        }
    }

    try {
        if (!initialized) {
            await bot.init();
            // Register Telegram's native "/" Commands Menu non-blockingly on cold start
            bot.api.setMyCommands(BOT_COMMANDS_MENU).catch(() => {});
            initialized = true;
        }

        const update = req.body;
        if (update && typeof update === "object") {
            if (typeof update.update_id === "number") {
                const claimed = await claimProcessedUpdate(update.update_id);
                if (!claimed) {
                    console.log(`[Webhook] Duplicate update_id=${update.update_id} skipped.`);
                    return res.status(200).send("OK");
                }
            }
            await bot.handleUpdate(update);
        }
    } catch (e) {
        console.error("[Webhook] Error handling Telegram update:", e);
        try {
            if (e instanceof BotError) {
                await bot.errorHandler(e);
            } else {
                const chatId =
                    req.body?.message?.chat?.id ||
                    req.body?.callback_query?.message?.chat?.id;
                if (chatId) {
                    const msg = String((e as any)?.message || e).split("\n")[0].slice(0, 200);
                    await bot.api
                        .sendMessage(chatId, `⚠️ حصل خطأ في السيرفر:\n❌ ${msg}`)
                        .catch(() => {});
                }
            }
        } catch (handlerErr) {
            console.error("[Webhook] Failed to run errorHandler:", handlerErr);
        }
    } finally {
        try {
            await ErrorRegistry.getInstance().flush();
        } catch (flushErr) {
            console.error("[Webhook] ErrorRegistry flush failed:", flushErr);
        }

        if (!res.writableEnded) {
            res.status(200).send("OK");
        }
    }
}
