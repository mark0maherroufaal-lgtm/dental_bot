// src/services/notifications.ts (notifications_service.ts)
// Stage 4: Real-Time Due Notifications Processor with Direct Query Fallback & Interactive Buttons

import { bot } from "../bot";
import { supabase } from "../supabase";
import { formatTimeToArabic12h, getCurrentTimeStr } from "../core/timezone";
import { isWithinQuietHoursCairo, triggerPhoneRing, RingMode } from "./ringEngine";

interface DueNotificationClaim {
    id: string;
    task_id: string | null;
    telegram_id: string;
    scheduled_at: string;
    ring_mode?: RingMode | string | null;
}

/**
 * Enriches RPC-claimed notifications with `ring_mode` when the RPC signature
 * doesn't project `ring_mode` yet (gracefully ignoring missing column errors).
 */
async function enrichClaimsWithRingMode(
    claims: DueNotificationClaim[]
): Promise<DueNotificationClaim[]> {
    if (claims.length === 0 || claims.every((c) => c.ring_mode !== undefined)) {
        return claims;
    }

    try {
        const ids = claims.map((c) => c.id);
        const { data, error } = await supabase
            .from("notifications")
            .select("id, ring_mode")
            .in("id", ids);

        if (error || !Array.isArray(data)) {
            return claims;
        }

        const modeById = new Map<string, string | null>();
        for (const row of data as Array<{ id: string; ring_mode?: string | null }>) {
            modeById.set(row.id, row.ring_mode ?? null);
        }

        return claims.map((c) => ({
            ...c,
            ring_mode: modeById.has(c.id) ? modeById.get(c.id) : c.ring_mode ?? "NONE"
        }));
    } catch {
        return claims;
    }
}

/**
 * Fetches due notifications using the atomic RPC if available,
 * or falls back seamlessly to a direct query on `notifications` where status='PENDING' and scheduled_at <= now().
 */
async function fetchDueNotificationClaims(maxClaims = 20): Promise<DueNotificationClaim[]> {
    try {
        const { data: claims, error: claimErr } = await supabase.rpc(
            "claim_due_notifications",
            { max_claims: maxClaims }
        );

        if (!claimErr && Array.isArray(claims)) {
            return await enrichClaimsWithRingMode(claims as DueNotificationClaim[]);
        }
    } catch (rpcErr) {
        console.warn("[Notifications] RPC claim_due_notifications unavailable, using direct query fallback.");
    }

    // Fallback: Direct query on notifications table (gracefully handling pre-migration DB)
    const nowIso = new Date().toISOString();
    const { data, error } = await supabase
        .from("notifications")
        .select("id, task_id, telegram_id, scheduled_at, ring_mode")
        .eq("status", "PENDING")
        .lte("scheduled_at", nowIso)
        .order("scheduled_at", { ascending: true })
        .limit(maxClaims);

    if (error && /ring_mode|column|schema cache/i.test(String(error.message || ""))) {
        const fallback = await supabase
            .from("notifications")
            .select("id, task_id, telegram_id, scheduled_at")
            .eq("status", "PENDING")
            .lte("scheduled_at", nowIso)
            .order("scheduled_at", { ascending: true })
            .limit(maxClaims);

        if (fallback.error || !fallback.data) {
            if (fallback.error) console.error("[Notifications] Direct query error:", fallback.error);
            return [];
        }
        return fallback.data as DueNotificationClaim[];
    }

    if (error || !data) {
        if (error) console.error("[Notifications] Direct query error:", error);
        return [];
    }

    return data as DueNotificationClaim[];
}

export function buildReminderInlineKeyboard(taskId: string, xpReward = 10) {
    return {
        inline_keyboard: [
            [
                {
                    text: `✅ خلصت (+${xpReward} XP)`,
                    callback_data: `tdo_${taskId}`
                },
                {
                    text: "⏰ أجل ساعة",
                    callback_data: `snz1h_${taskId}`
                }
            ],
            [
                {
                    text: "📅 لبكره",
                    callback_data: `snz1d_${taskId}`
                },
                {
                    text: "❌ إلغاء",
                    callback_data: `cancel_${taskId}`
                }
            ]
        ]
    };
}

/**
 * Escalates unacknowledged AUTO_ESCALATE notifications that were sent 10–25 minutes ago
 * whose linked task is still `pending`, respecting Cairo quiet hours (23:30–06:00).
 */
export async function processUnacknowledgedEscalations(options?: {
    now?: Date;
    quietStart?: string;
    quietEnd?: string;
}): Promise<{
    checked: number;
    escalated: number;
    skippedQuietHours: number;
}> {
    const now = options?.now ?? new Date();
    const minSentIso = new Date(now.getTime() - 25 * 60_000).toISOString();
    const maxSentIso = new Date(now.getTime() - 10 * 60_000).toISOString();

    try {
        const { data: candidates, error } = await supabase
            .from("notifications")
            .select("id, task_id, telegram_id, sent_at, ring_mode, escalated_at")
            .eq("status", "SENT")
            .eq("ring_mode", "AUTO_ESCALATE")
            .is("escalated_at", null)
            .gte("sent_at", minSentIso)
            .lte("sent_at", maxSentIso)
            .limit(20);

        if (error) {
            if (/ring_mode|escalated_at|column|schema cache/i.test(String(error.message || ""))) {
                return { checked: 0, escalated: 0, skippedQuietHours: 0 };
            }
            console.warn("[Notifications] Escalation query error:", error);
            return { checked: 0, escalated: 0, skippedQuietHours: 0 };
        }

        if (!candidates || candidates.length === 0) {
            return { checked: 0, escalated: 0, skippedQuietHours: 0 };
        }

        const currentCairoHHMM = getCurrentTimeStr(now).slice(0, 5);
        if (isWithinQuietHoursCairo(currentCairoHHMM, options?.quietStart, options?.quietEnd)) {
            return {
                checked: candidates.length,
                escalated: 0,
                skippedQuietHours: candidates.length
            };
        }

        let escalated = 0;

        for (const item of candidates as Array<{
            id: string;
            task_id: string | null;
            telegram_id: string;
        }>) {
            if (!item.task_id) continue;

            const { data: taskData } = await supabase
                .from("tasks")
                .select("id, title, status, xp_reward")
                .eq("id", item.task_id)
                .maybeSingle();

            if (!taskData || taskData.status !== "pending") {
                continue;
            }

            await triggerPhoneRing({
                title: taskData.title,
                urgencyLabel: "تصعيد تذكير مهم"
            });

            await bot.api.sendMessage(
                item.telegram_id,
                `📞 **تصعيد تذكير مهم يا دكتور ماركو!**\n\nفات أكتر من 10 دقايق ولسه مأكّدتش المهمة:\n📌 ${taskData.title}`,
                {
                    parse_mode: "Markdown",
                    reply_markup: buildReminderInlineKeyboard(taskData.id, taskData.xp_reward || 10)
                }
            );

            await supabase
                .from("notifications")
                .update({ escalated_at: now.toISOString() })
                .eq("id", item.id);

            escalated++;
        }

        return { checked: candidates.length, escalated, skippedQuietHours: 0 };
    } catch (err) {
        console.error("[Notifications] processUnacknowledgedEscalations error:", err);
        return { checked: 0, escalated: 0, skippedQuietHours: 0 };
    }
}

export async function processDueNotifications(): Promise<{
    processed: number;
    sent: number;
    failed: number;
    escalated?: number;
}> {
    let sent = 0;
    let failed = 0;
    let processed = 0;

    try {
        const claims = await fetchDueNotificationClaims(20);
        processed = claims?.length || 0;

        for (const claim of claims || []) {
            try {
                if (!claim.task_id) {
                    await supabase
                        .from("notifications")
                        .update({ status: "CANCELLED" })
                        .eq("id", claim.id);
                    continue;
                }

                // Fetch task details (skip if task was already completed or cancelled)
                const { data: taskData, error: taskErr } = await supabase
                    .from("tasks")
                    .select("id, title, time, status, xp_reward")
                    .eq("id", claim.task_id)
                    .maybeSingle();

                if (taskErr || !taskData) {
                    throw new Error("Task not found");
                }

                if (taskData.status === "completed" || taskData.status === "cancelled") {
                    await supabase
                        .from("notifications")
                        .update({ status: "CANCELLED" })
                        .eq("id", claim.id);
                    continue;
                }

                const timeLabel = taskData.time
                    ? `\n🕒 الميعاد: الساعة ${formatTimeToArabic12h(taskData.time)}`
                    : "";
                const xpReward = taskData.xp_reward || 10;

                const messageText = `🔔 **تذكير يا دكتور ماركو!**\n\n📌 المهمة: ${taskData.title}${timeLabel}`;

                // Send via Telegram with interactive action buttons
                await bot.api.sendMessage(claim.telegram_id, messageText, {
                    parse_mode: "Markdown",
                    reply_markup: buildReminderInlineKeyboard(taskData.id, xpReward)
                });

                // Fire immediate phone ring if CALL_IMMEDIATE was requested
                if (claim.ring_mode === "CALL_IMMEDIATE") {
                    await triggerPhoneRing({
                        title: taskData.title,
                        urgencyLabel: "تذكير فوري"
                    });
                }

                // Mark SENT
                await supabase
                    .from("notifications")
                    .update({
                        status: "SENT",
                        sent_at: new Date().toISOString()
                    })
                    .eq("id", claim.id);

                sent++;
            } catch (err: any) {
                failed++;
                console.error(`[Notifications] Failed to send notification ${claim.id}:`, err);
                await supabase
                    .from("notifications")
                    .update({
                        status: "FAILED",
                        last_error: String(err?.message || err).slice(0, 500)
                    })
                    .eq("id", claim.id);
            }
        }

        const escalationStats = await processUnacknowledgedEscalations();
        return { processed, sent, failed, escalated: escalationStats.escalated };
    } catch (e) {
        console.error("[Notifications] processDueNotifications error:", e);
        return { processed, sent, failed, escalated: 0 };
    }
}