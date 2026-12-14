import { Bot } from "grammy";
import { ErrorRegistry } from "../core/ErrorRegistry";
import { supabase } from "../supabase";
import { config, isAuthorizedAdmin } from "../core/config";
import { getTodaysTasks } from "../db/tasks";
import { getCurrentDateStr } from "../core/timezone";
import { aiQuotaMesh, ALL_PROVIDERS } from "../core/quotaMesh";
import { getRingSetupStatus } from "../services/ringEngine";

export async function performHealthCheck(bot: Bot) {
    const status = {
        telegram: "OK",
        database: "OK",
        gemini: "OK",
        groq: "OK",
        tasks: "OK",
        runtime: "OK",
        health: 100,
        issues: [] as string[]
    };

    // Telegram Check
    try {
        await bot.api.getMe();
    } catch (e: any) {
        status.telegram = "FAIL";
        status.issues.push("Telegram: " + e.message);
        status.health -= 15;
    }

    // DB Check (queries core `tasks` table)
    try {
        const { error } = await supabase.from("tasks").select("id").limit(1);
        if (error) {
            throw new Error(error.message);
        }
    } catch (e: any) {
        status.database = "FAIL";
        status.issues.push("Database: " + e.message);
        status.health -= 30;
    }

    // Tasks & Notifications check
    try {
        const { count, error } = await supabase
            .from("tasks")
            .select("id", { count: "exact", head: true })
            .eq("status", "pending");
        if (!error) (status as any).pendingTasks = count || 0;

        const { count: notifCount, error: notifErr } = await supabase
            .from("notifications")
            .select("id", { count: "exact", head: true })
            .eq("status", "PENDING");
        if (!notifErr) (status as any).pendingNotifs = notifCount || 0;

        const { count: failCount, error: failErr } = await supabase
            .from("notifications")
            .select("id", { count: "exact", head: true })
            .eq("status", "FAILED");
        if (!failErr) (status as any).failedNotifs = failCount || 0;

        await getTodaysTasks(config.ADMIN_ID, getCurrentDateStr());
    } catch (e: any) {
        status.tasks = "FAIL";
        status.issues.push("Tasks DB: " + e.message);
        status.health -= 20;
    }

    // API Keys Check (Gemini + Groq)
    if (!config.GEMINI_API_KEY) {
        status.gemini = "MISSING";
        status.issues.push("Gemini: Missing GEMINI_API_KEY");
        status.health -= 15;
    }

    if (!config.GROQ_API_KEY) {
        status.groq = "MISSING";
        status.issues.push("Groq: Missing GROQ_API_KEY");
        status.health -= 10;
    }

    // Runtime Check
    try {
        const mem = process.memoryUsage();
        if (mem.rss > 500 * 1024 * 1024) {
            throw new Error("High Memory Usage");
        }
    } catch (e: any) {
        status.runtime = "FAIL";
        status.issues.push("Runtime: " + e.message);
        status.health -= 10;
    }

    status.health = Math.max(0, status.health);
    return status;
}

export function setupAuditCommands(bot: Bot) {
    bot.command("status", async (ctx) => {
        const userId = String(ctx.from?.id || "");
        if (!isAuthorizedAdmin(userId)) return;

        await ctx.replyWithChatAction("typing").catch(() => {});
        const health = await performHealthCheck(bot);

        const registry = ErrorRegistry.getInstance();
        const activeErrors = registry.getActiveErrors();
        const allErrors = registry.getAllErrors();
        const openCount = activeErrors.length;
        const totalCount = allErrors.length;

        let reply = `📊 BOT STATUS\n\n`;
        reply += `${health.telegram === "OK" ? "🟢" : "🔴"} Telegram: ${health.telegram}\n`;
        reply += `${health.database === "OK" ? "🟢" : "🔴"} Database: ${health.database}\n`;
        reply += `${health.gemini === "OK" ? "🟢" : "🔴"} Gemini Key: ${health.gemini}\n`;
        reply += `${health.groq === "OK" ? "🟢" : "🟡"} Groq Key: ${health.groq}\n`;
        reply += `${health.tasks === "OK" ? "🟢" : "🔴"} Tasks: ${health.tasks}\n`;
        reply += `${health.runtime === "OK" ? "🟢" : "🔴"} Runtime: ${health.runtime}\n\n`;

        if (health.issues.length > 0) {
            reply += `⚠️ DETECTED ISSUES:\n`;
            for (const issue of health.issues) {
                reply += `• ${issue.slice(0, 150)}\n`;
            }
            reply += `\n`;
        }

        reply += `⚙️ WORKLOAD\n`;
        reply += `⏳ Pending Tasks: ${(health as any).pendingTasks || 0}\n`;
        reply += `🔔 Pending Notifs: ${(health as any).pendingNotifs || 0}\n`;
        reply += `❌ Failed Notifs: ${(health as any).failedNotifs || 0}\n\n`;

        if (activeErrors.length > 0) {
            reply += `🚨 ACTIVE ERRORS (${openCount})\n\n`;
            for (const err of activeErrors.slice(0, 3)) { // Show top 3
                const icon = err.severity === 'CRITICAL' ? '🔴' : err.severity === 'HIGH' ? '🟠' : '🟡';
                reply += `${icon} ${err.id}\n`;
                reply += `📦 ${err.component}\n`;
                const msg = err.originalError.split('\n')[0];
                reply += `❌ ${msg.substring(0, 100)}\n\n`;
            }
        } else {
            reply += `✅ No active errors\n\n`;
        }

        reply += `📚 HISTORY (Total: ${totalCount})\n`;
        const fixedCount = allErrors.filter(e => e.status === 'FIXED' || e.status === 'VERIFIED').length;
        reply += `Open: ${openCount}\n`;
        reply += `Fixed: ${fixedCount}\n\n`;

        const mesh = aiQuotaMesh.getMeshStatusSnapshot();
        reply += `🧠 AI QUOTA MESH (5 Free Providers)\n`;
        for (const provider of ALL_PROVIDERS) {
            const p = mesh.providers[provider];
            const dot = p.configuredKeys === 0 ? "⚪" : p.healthyKeys > 0 ? "🟢" : "🟡";
            reply += `${dot} ${provider}: ${p.healthyKeys}/${p.configuredKeys} keys healthy (calls: ${p.calls})\n`;
        }
        reply += `• AI Calls: ${mesh.totalAiCalls} | Cache Hits: ${mesh.cacheHits} | 0-Token Local Hits: ${mesh.localZeroTokenHits}\n\n`;

        const ring = getRingSetupStatus();
        reply += `📞 PHONE RING STATUS\n`;
        reply += `• CallMeBot: ${ring.callMeBotConfigured ? "🟢 Ready" : "⚪ Not Configured"}\n`;
        reply += `• ntfy.sh: ${ring.ntfyConfigured ? "🟢 Ready" : "⚪ Not Configured"}\n`;
        if (!ring.anyConfigured) {
            reply += `• Hint: Run /calltest for 10-second free setup\n`;
        }
        reply += `\n`;

        reply += `📊 HEALTH: ${health.health}%`;

        return ctx.reply(reply);
    });

    bot.command("errors", async (ctx) => {
        const userId = String(ctx.from?.id || "");
        if (!isAuthorizedAdmin(userId)) return;

        const registry = ErrorRegistry.getInstance();
        const allErrors = registry.getAllErrors().slice(0, 20); // last 20

        if (allErrors.length === 0) {
            return ctx.reply("لا توجد مشاكل مسجلة.");
        }

        let reply = `📋 LAST 20 ERRORS\n\n`;
        for (const err of allErrors) {
            let icon = '🟢'; // Fixed/Verified
            if (err.status === 'OPEN' || err.status === 'INVESTIGATING') {
                icon = err.severity === 'CRITICAL' ? '🔴' : err.severity === 'HIGH' ? '🟠' : '🟡';
            }
            reply += `${icon} ${err.id} — ${err.component} (${err.status})\n`;
        }
        
        reply += `\nللتفاصيل: /error ERR-ID`;
        return ctx.reply(reply);
    });

    bot.command("error", async (ctx) => {
        const userId = String(ctx.from?.id || "");
        if (!isAuthorizedAdmin(userId)) return;

        const id = ctx.message?.text?.split(' ')[1];
        if (!id) return ctx.reply("الرجاء إدخال ID: /error ERR-YYYY-XXXXXX");

        const registry = ErrorRegistry.getInstance();
        const err = registry.getError(id.trim());

        if (!err) return ctx.reply("❌ Error ID غير موجود.");

        let reply = `🔎 ERROR DETAILS\n\n`;
        reply += `ID: ${err.id}\n`;
        reply += `Status: ${err.status}\n`;
        reply += `Severity: ${err.severity}\n`;
        reply += `Occurrences: ${err.occurrences}\n`;
        reply += `Last Seen: ${err.lastSeen}\n\n`;

        reply += `Component: ${err.component}\n`;
        reply += `Function: ${err.functionName}\n`;
        reply += `Location: ${err.file.split(/[\\/]/).pop()}:${err.line}\n\n`;

        reply += `Source: ${err.source || 'Unknown'}\n\n`;

        reply += `Root Cause:\n${err.rootCause}\n\n`;
        
        if (err.fix) {
            reply += `Fix:\n${err.fix}\n\n`;
        }
        if (err.verification) {
            reply += `Verification:\n${err.verification}\n\n`;
        }

        return ctx.reply(reply);
    });
    
    bot.command("audit", async (ctx) => {
        const userId = String(ctx.from?.id || "");
        if (!isAuthorizedAdmin(userId)) return;

        await ctx.replyWithChatAction("typing").catch(() => {});
        const health = await performHealthCheck(bot);
        const registry = ErrorRegistry.getInstance();
        const activeErrors = registry.getActiveErrors();
        
        let reply = `🔎 BOT SELF-AUDIT\n\n`;
        reply += `🟢 HEALTHY\n`;
        if (health.health === 100) reply += `- All systems operational.\n`;
        
        if (health.issues.length > 0) {
            reply += `\n🔴 ERRORS\n`;
            for (const issue of health.issues) {
                reply += `- ${issue}\n`;
            }
        }
        
        reply += `\n📦 TASKS\n- Status: ${health.tasks}\n`;
        reply += `\n🤖 TELEGRAM\n- Status: ${health.telegram}\n`;
        reply += `\n🔗 APIs\n- Status: ${health.gemini}\n`;
        reply += `\n🗄 DATABASE\n- Status: ${health.database}\n`;
        
        reply += `\n📊 HEALTH SCORE\n- ${health.health}%\n`;
        
        if (activeErrors.length > 0) {
            reply += `\n⚠️ Active Errors in Registry: ${activeErrors.length}. Use /status to view.\n`;
        }
        
        return ctx.reply(reply);
    });
}
