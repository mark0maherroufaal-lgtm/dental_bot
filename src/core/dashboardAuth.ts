import { createHmac, timingSafeEqual } from "node:crypto";

const TOKEN_HMAC_PREFIX = "DentalOS-Dashboard:";
const DEFAULT_MAX_AGE_SEC = 86_400; // 24 hours
const MAX_FUTURE_SKEW_SEC = 60;

export interface DashboardAuthVerifyResult {
    valid: boolean;
    telegramId?: string;
    reason?: string;
}

export interface DashboardAuthorizationResult {
    status: 200 | 401 | 403;
    telegramId?: string;
    reason?: string;
}

function safeEqualBuffers(a: Buffer, b: Buffer): boolean {
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
}

function computeDashboardTokenSignature(payloadB64: string, botToken: string): string {
    return createHmac("sha256", `${TOKEN_HMAC_PREFIX}${botToken}`)
        .update(payloadB64)
        .digest("base64url");
}

/**
 * Mints a signed, time-bound URL-safe dashboard token for a Telegram user ID.
 * Format: base64url(`${telegramId}.${nowSec}`).base64url(HMAC_SHA256("DentalOS-Dashboard:" + botToken, payloadB64))
 */
export function createSignedDashboardToken(
    telegramId: string,
    botToken: string,
    nowSec = Math.floor(Date.now() / 1000)
): string {
    const cleanId = String(telegramId || "").trim();
    if (!cleanId) {
        throw new Error("telegramId is required to create a dashboard token");
    }
    if (!botToken) {
        throw new Error("botToken is required to create a dashboard token");
    }
    const issuedAt = Math.floor(nowSec);
    if (!Number.isFinite(issuedAt) || issuedAt < 0) {
        throw new Error("nowSec must be a valid non-negative timestamp");
    }

    const payloadB64 = Buffer.from(`${cleanId}.${issuedAt}`, "utf8").toString("base64url");
    const signature = computeDashboardTokenSignature(payloadB64, botToken);
    return `${payloadB64}.${signature}`;
}

/**
 * Verifies a signed dashboard token using constant-time HMAC comparison and expiry checks.
 */
export function verifySignedDashboardToken(
    token: string,
    botToken: string,
    nowSec = Math.floor(Date.now() / 1000),
    maxAgeSec = DEFAULT_MAX_AGE_SEC
): DashboardAuthVerifyResult {
    if (typeof token !== "string" || !token.trim()) {
        return { valid: false, reason: "Missing dashboard token" };
    }
    if (typeof botToken !== "string" || !botToken) {
        return { valid: false, reason: "Missing bot token for verification" };
    }

    const parts = token.trim().split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
        return { valid: false, reason: "Malformed dashboard token" };
    }

    const [payloadB64, providedSig] = parts;
    const expectedSig = computeDashboardTokenSignature(payloadB64, botToken);

    const providedBuf = Buffer.from(providedSig, "utf8");
    const expectedBuf = Buffer.from(expectedSig, "utf8");
    if (!safeEqualBuffers(providedBuf, expectedBuf)) {
        return { valid: false, reason: "Invalid dashboard token signature" };
    }

    let decoded: string;
    try {
        decoded = Buffer.from(payloadB64, "base64url").toString("utf8");
    } catch {
        return { valid: false, reason: "Invalid base64url token payload" };
    }

    const payloadParts = decoded.split(".");
    if (payloadParts.length !== 2 || !payloadParts[0] || !/^\d+$/.test(payloadParts[1])) {
        return { valid: false, reason: "Invalid token payload format" };
    }

    const [telegramId, issuedAtStr] = payloadParts;
    const issuedAt = Number(issuedAtStr);
    if (!Number.isSafeInteger(issuedAt)) {
        return { valid: false, reason: "Invalid token timestamp" };
    }

    if (issuedAt - nowSec > MAX_FUTURE_SKEW_SEC) {
        return { valid: false, reason: "Token timestamp is in the future" };
    }

    if (nowSec - issuedAt > maxAgeSec) {
        return { valid: false, reason: "Token expired" };
    }

    return { valid: true, telegramId };
}

/**
 * Verifies Telegram Mini App `window.Telegram.WebApp.initData` using the official
 * HMAC-SHA256 algorithm (secretKey = HMAC_SHA256("WebAppData", botToken)).
 */
export function verifyTelegramWebAppInitData(
    initData: string,
    botToken: string,
    nowSec = Math.floor(Date.now() / 1000),
    maxAgeSec = DEFAULT_MAX_AGE_SEC
): DashboardAuthVerifyResult {
    if (typeof initData !== "string" || !initData.trim()) {
        return { valid: false, reason: "Missing Telegram initData" };
    }
    if (typeof botToken !== "string" || !botToken) {
        return { valid: false, reason: "Missing bot token for verification" };
    }

    const params = new URLSearchParams(initData);
    const providedHash = params.get("hash");
    if (!providedHash || !/^[0-9a-f]{64}$/i.test(providedHash)) {
        return { valid: false, reason: "Missing or malformed Telegram initData hash" };
    }

    const pairs: Array<[string, string]> = [];
    params.forEach((value, key) => {
        if (key !== "hash") {
            pairs.push([key, value]);
        }
    });

    if (pairs.length === 0) {
        return { valid: false, reason: "Empty Telegram initData payload" };
    }

    pairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const dataCheckString = pairs.map(([key, value]) => `${key}=${value}`).join("\n");

    const secretKey = createHmac("sha256", "WebAppData")
        .update(botToken)
        .digest();
    const expectedHashHex = createHmac("sha256", secretKey)
        .update(dataCheckString)
        .digest("hex");

    const providedHashBuf = Buffer.from(providedHash, "hex");
    const expectedHashBuf = Buffer.from(expectedHashHex, "hex");
    if (!safeEqualBuffers(providedHashBuf, expectedHashBuf)) {
        return { valid: false, reason: "Invalid Telegram initData signature" };
    }

    const authDateStr = params.get("auth_date");
    if (!authDateStr || !/^\d+$/.test(authDateStr)) {
        return { valid: false, reason: "Missing or invalid Telegram auth_date" };
    }

    const authDate = Number(authDateStr);
    if (!Number.isSafeInteger(authDate)) {
        return { valid: false, reason: "Invalid Telegram auth_date value" };
    }

    if (authDate - nowSec > MAX_FUTURE_SKEW_SEC) {
        return { valid: false, reason: "Telegram auth_date is in the future" };
    }

    if (nowSec - authDate > maxAgeSec) {
        return { valid: false, reason: "Telegram initData expired" };
    }

    const userRaw = params.get("user");
    if (!userRaw) {
        return { valid: false, reason: "Missing Telegram user payload" };
    }

    try {
        const parsedUser = JSON.parse(userRaw) as { id?: number | string };
        if (
            !parsedUser ||
            typeof parsedUser !== "object" ||
            (typeof parsedUser.id !== "number" && typeof parsedUser.id !== "string") ||
            String(parsedUser.id).trim() === ""
        ) {
            return { valid: false, reason: "Invalid Telegram user id" };
        }
        return { valid: true, telegramId: String(parsedUser.id) };
    } catch {
        return { valid: false, reason: "Malformed Telegram user JSON" };
    }
}

/**
 * Authorizes an incoming dashboard API request via either Telegram WebApp initData
 * or a signed dashboard token, and enforces single-admin ownership (`telegramId === adminId`).
 */
export function authorizeDashboardRequest(params: {
    token?: string | null;
    initData?: string | null;
    botToken: string;
    adminId: string;
    nowSec?: number;
}): DashboardAuthorizationResult {
    const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
    const expectedAdminId = String(params.adminId || "").trim();

    if (!params.botToken || !expectedAdminId) {
        return { status: 401, reason: "Dashboard authentication is not configured" };
    }

    let lastReason = "Missing authentication credentials";

    if (params.initData && params.initData.trim()) {
        const initResult = verifyTelegramWebAppInitData(params.initData, params.botToken, nowSec);
        if (initResult.valid && initResult.telegramId) {
            if (initResult.telegramId !== expectedAdminId) {
                return {
                    status: 403,
                    telegramId: initResult.telegramId,
                    reason: "Forbidden: not admin"
                };
            }
            return { status: 200, telegramId: initResult.telegramId };
        }
        lastReason = initResult.reason || "Invalid Telegram initData";
    }

    if (params.token && params.token.trim()) {
        const tokenResult = verifySignedDashboardToken(params.token, params.botToken, nowSec);
        if (tokenResult.valid && tokenResult.telegramId) {
            if (tokenResult.telegramId !== expectedAdminId) {
                return {
                    status: 403,
                    telegramId: tokenResult.telegramId,
                    reason: "Forbidden: not admin"
                };
            }
            return { status: 200, telegramId: tokenResult.telegramId };
        }
        lastReason = tokenResult.reason || "Invalid dashboard token";
    }

    return { status: 401, reason: lastReason };
}
