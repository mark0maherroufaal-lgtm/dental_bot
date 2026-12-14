// src/db/idempotency.ts
// Telegram Webhook Idempotency Guard backed by Supabase `processed_updates` table.
// Fails open on timeout or non-duplicate errors so legitimate user messages are never dropped.

export interface IdempotencyInsertResult {
    error?: {
        code?: string;
        message?: string;
        details?: string;
    } | null;
}

export interface IdempotencyDbClient {
    from(table: string): {
        insert(
            values: Array<{ update_id: number }>
        ): PromiseLike<IdempotencyInsertResult>;
    };
}

function getDefaultClient(): IdempotencyDbClient {
    // Lazy require avoids eager Supabase env validation in pure unit tests and circular imports.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require("../supabase") as { supabase: IdempotencyDbClient };
    return mod.supabase;
}

function raceWithTimeout<T>(
    promise: PromiseLike<T>,
    timeoutMs: number,
    label: string
): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(
            () => reject(new Error(`Timeout after ${timeoutMs}ms (${label})`)),
            timeoutMs
        );
    });
    return Promise.race([Promise.resolve(promise), timeoutPromise]).finally(() => {
        if (timer !== undefined) {
            clearTimeout(timer);
        }
    });
}

function isDuplicateKeyError(error: { code?: string; message?: string; details?: string }): boolean {
    const code = String(error.code || "").trim();
    if (code === "23505") return true;

    const message = String(error.message || "").toLowerCase();
    if (message.includes("duplicate key")) return true;

    const details = String(error.details || "").toLowerCase();
    return details.includes("already exists") && message.includes("unique");
}

/**
 * Atomically claims a Telegram `update_id` in `processed_updates`.
 * - Returns `true` if this is a fresh update (or fails open on timeout/transient DB failure).
 * - Returns `false` if Postgres reports a unique constraint violation (duplicate webhook retry).
 */
export async function claimProcessedUpdate(
    updateId: number,
    client?: IdempotencyDbClient,
    timeoutMs = 2000
): Promise<boolean> {
    if (!Number.isFinite(updateId)) {
        return true;
    }

    try {
        const db = client ?? getDefaultClient();
        const result = await raceWithTimeout(
            db.from("processed_updates").insert([{ update_id: updateId }]),
            timeoutMs,
            `claimProcessedUpdate:${updateId}`
        );

        const error = result?.error;
        if (!error) {
            return true;
        }

        if (isDuplicateKeyError(error)) {
            return false;
        }

        console.warn(
            `[Idempotency] Non-duplicate DB error for update_id=${updateId}; failing open:`,
            error.code || "",
            error.message || error
        );
        return true;
    } catch (err: any) {
        console.warn(
            `[Idempotency] Failed/timed out claiming update_id=${updateId}; failing open:`,
            err?.message || err
        );
        return true;
    }
}
