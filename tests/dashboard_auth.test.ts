import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
    createSignedDashboardToken,
    verifySignedDashboardToken,
    verifyTelegramWebAppInitData,
    authorizeDashboardRequest
} from "../src/core/dashboardAuth";

const BOT_TOKEN = "123456789:TEST_BOT_TOKEN_FOR_DENTAL_OS_AUTH";
const ADMIN_ID = "5785296270";
const OTHER_USER_ID = "9988776655";
const BASE_NOW_SEC = 1_796_580_000;

function buildValidTelegramInitData(params: {
    botToken?: string;
    user?: Record<string, unknown>;
    authDate?: number;
    queryId?: string;
    overrideHash?: string;
}): string {
    const botToken = params.botToken ?? BOT_TOKEN;
    const authDate = params.authDate ?? BASE_NOW_SEC - 120;
    const userObj = params.user ?? {
        id: Number(ADMIN_ID),
        first_name: "Marko",
        last_name: "Maher",
        username: "dr_marko",
        language_code: "ar"
    };

    const entries: Array<[string, string]> = [
        ["auth_date", String(authDate)],
        ["query_id", params.queryId ?? "AAHdF6IQAAAAAN0XohDhrOrc"],
        ["user", JSON.stringify(userObj)]
    ];

    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join("\n");

    const secretKey = createHmac("sha256", "WebAppData")
        .update(botToken)
        .digest();
    const computedHash = createHmac("sha256", secretKey)
        .update(dataCheckString)
        .digest("hex");

    const search = new URLSearchParams();
    for (const [k, v] of entries) {
        search.set(k, v);
    }
    search.set("hash", params.overrideHash ?? computedHash);
    return search.toString();
}

describe("dashboardAuth — Signed Dashboard Tokens", () => {
    it("creates and verifies a valid non-expired signed token", () => {
        const token = createSignedDashboardToken(ADMIN_ID, BOT_TOKEN, BASE_NOW_SEC);
        const result = verifySignedDashboardToken(token, BOT_TOKEN, BASE_NOW_SEC + 300);

        assert.equal(result.valid, true);
        assert.equal(result.telegramId, ADMIN_ID);
    });

    it("rejects a token with a tampered signature", () => {
        const token = createSignedDashboardToken(ADMIN_ID, BOT_TOKEN, BASE_NOW_SEC);
        const [payload, sig] = token.split(".");
        const tamperedSig = (sig[0] === "A" ? "B" : "A") + sig.slice(1);
        const result = verifySignedDashboardToken(`${payload}.${tamperedSig}`, BOT_TOKEN, BASE_NOW_SEC + 10);

        assert.equal(result.valid, false);
        assert.ok(result.reason);
    });

    it("rejects a token with a tampered payload", () => {
        const token = createSignedDashboardToken(ADMIN_ID, BOT_TOKEN, BASE_NOW_SEC);
        const [, sig] = token.split(".");
        const forgedPayload = Buffer.from(`${OTHER_USER_ID}.${BASE_NOW_SEC}`, "utf8").toString("base64url");
        const result = verifySignedDashboardToken(`${forgedPayload}.${sig}`, BOT_TOKEN, BASE_NOW_SEC + 10);

        assert.equal(result.valid, false);
    });

    it("rejects a token signed with a different botToken", () => {
        const token = createSignedDashboardToken(ADMIN_ID, BOT_TOKEN, BASE_NOW_SEC);
        const result = verifySignedDashboardToken(token, "wrong:token", BASE_NOW_SEC + 10);

        assert.equal(result.valid, false);
    });

    it("rejects an expired token (> 24h)", () => {
        const token = createSignedDashboardToken(ADMIN_ID, BOT_TOKEN, BASE_NOW_SEC);
        const atBoundary = verifySignedDashboardToken(token, BOT_TOKEN, BASE_NOW_SEC + 86400);
        const pastBoundary = verifySignedDashboardToken(token, BOT_TOKEN, BASE_NOW_SEC + 86401);

        assert.equal(atBoundary.valid, true);
        assert.equal(pastBoundary.valid, false);
        assert.match(pastBoundary.reason || "", /expired/i);
    });

    it("allows 60s clock skew for future timestamps and rejects > 60s", () => {
        const token = createSignedDashboardToken(ADMIN_ID, BOT_TOKEN, BASE_NOW_SEC + 60);
        const withinSkew = verifySignedDashboardToken(token, BOT_TOKEN, BASE_NOW_SEC);
        assert.equal(withinSkew.valid, true);

        const futureToken = createSignedDashboardToken(ADMIN_ID, BOT_TOKEN, BASE_NOW_SEC + 61);
        const beyondSkew = verifySignedDashboardToken(futureToken, BOT_TOKEN, BASE_NOW_SEC);
        assert.equal(beyondSkew.valid, false);
    });

    it("rejects malformed or empty tokens without throwing", () => {
        for (const bad of ["", "not-a-token", "a.b.c", ".sig", "payload."]) {
            const res = verifySignedDashboardToken(bad, BOT_TOKEN, BASE_NOW_SEC);
            assert.equal(res.valid, false);
        }
    });
});

describe("dashboardAuth — Telegram WebApp initData", () => {
    it("verifies valid Telegram WebApp initData and extracts telegramId", () => {
        const initData = buildValidTelegramInitData({ authDate: BASE_NOW_SEC - 60 });
        const result = verifyTelegramWebAppInitData(initData, BOT_TOKEN, BASE_NOW_SEC);

        assert.equal(result.valid, true);
        assert.equal(result.telegramId, ADMIN_ID);
    });

    it("rejects initData with a tampered hash", () => {
        const initData = buildValidTelegramInitData({
            overrideHash: "0".repeat(64)
        });
        const result = verifyTelegramWebAppInitData(initData, BOT_TOKEN, BASE_NOW_SEC);

        assert.equal(result.valid, false);
    });

    it("rejects initData with a tampered user payload", () => {
        const validInitData = buildValidTelegramInitData({});
        const params = new URLSearchParams(validInitData);
        params.set("user", JSON.stringify({ id: Number(OTHER_USER_ID), first_name: "Attacker" }));

        const result = verifyTelegramWebAppInitData(params.toString(), BOT_TOKEN, BASE_NOW_SEC);
        assert.equal(result.valid, false);
    });

    it("rejects initData with an expired auth_date (> 24h)", () => {
        const initData = buildValidTelegramInitData({
            authDate: BASE_NOW_SEC - 86401
        });
        const result = verifyTelegramWebAppInitData(initData, BOT_TOKEN, BASE_NOW_SEC);

        assert.equal(result.valid, false);
        assert.match(result.reason || "", /expired/i);
    });

    it("rejects initData with future auth_date beyond 60s skew", () => {
        const initData = buildValidTelegramInitData({
            authDate: BASE_NOW_SEC + 120
        });
        const result = verifyTelegramWebAppInitData(initData, BOT_TOKEN, BASE_NOW_SEC);

        assert.equal(result.valid, false);
    });

    it("rejects initData missing hash or user JSON", () => {
        assert.equal(verifyTelegramWebAppInitData("", BOT_TOKEN, BASE_NOW_SEC).valid, false);
        assert.equal(
            verifyTelegramWebAppInitData(`auth_date=${BASE_NOW_SEC}`, BOT_TOKEN, BASE_NOW_SEC).valid,
            false
        );
    });
});

describe("dashboardAuth — authorizeDashboardRequest", () => {
    it("returns 200 for valid signed admin token", () => {
        const token = createSignedDashboardToken(ADMIN_ID, BOT_TOKEN, BASE_NOW_SEC);
        const res = authorizeDashboardRequest({
            token,
            botToken: BOT_TOKEN,
            adminId: ADMIN_ID,
            nowSec: BASE_NOW_SEC + 30
        });

        assert.equal(res.status, 200);
        assert.equal(res.telegramId, ADMIN_ID);
    });

    it("returns 401 for tampered signed token", () => {
        const token = createSignedDashboardToken(ADMIN_ID, BOT_TOKEN, BASE_NOW_SEC) + "x";
        const res = authorizeDashboardRequest({
            token,
            botToken: BOT_TOKEN,
            adminId: ADMIN_ID,
            nowSec: BASE_NOW_SEC + 30
        });

        assert.equal(res.status, 401);
    });

    it("returns 401 for expired signed token (> 24h)", () => {
        const token = createSignedDashboardToken(ADMIN_ID, BOT_TOKEN, BASE_NOW_SEC);
        const res = authorizeDashboardRequest({
            token,
            botToken: BOT_TOKEN,
            adminId: ADMIN_ID,
            nowSec: BASE_NOW_SEC + 90_000
        });

        assert.equal(res.status, 401);
    });

    it("returns 403 for valid signed non-admin token", () => {
        const token = createSignedDashboardToken(OTHER_USER_ID, BOT_TOKEN, BASE_NOW_SEC);
        const res = authorizeDashboardRequest({
            token,
            botToken: BOT_TOKEN,
            adminId: ADMIN_ID,
            nowSec: BASE_NOW_SEC + 30
        });

        assert.equal(res.status, 403);
        assert.equal(res.telegramId, OTHER_USER_ID);
        assert.match(res.reason || "", /not admin/i);
    });

    it("returns 200 for valid Telegram WebApp initData of admin", () => {
        const initData = buildValidTelegramInitData({ authDate: BASE_NOW_SEC - 10 });
        const res = authorizeDashboardRequest({
            initData,
            botToken: BOT_TOKEN,
            adminId: ADMIN_ID,
            nowSec: BASE_NOW_SEC
        });

        assert.equal(res.status, 200);
        assert.equal(res.telegramId, ADMIN_ID);
    });

    it("returns 401 for tampered Telegram WebApp initData hash", () => {
        const initData = buildValidTelegramInitData({
            overrideHash: "f".repeat(64)
        });
        const res = authorizeDashboardRequest({
            initData,
            botToken: BOT_TOKEN,
            adminId: ADMIN_ID,
            nowSec: BASE_NOW_SEC
        });

        assert.equal(res.status, 401);
    });

    it("returns 401 for expired Telegram WebApp initData auth_date", () => {
        const initData = buildValidTelegramInitData({
            authDate: BASE_NOW_SEC - 90_000
        });
        const res = authorizeDashboardRequest({
            initData,
            botToken: BOT_TOKEN,
            adminId: ADMIN_ID,
            nowSec: BASE_NOW_SEC
        });

        assert.equal(res.status, 401);
    });

    it("returns 403 for valid Telegram WebApp initData with non-admin user.id", () => {
        const initData = buildValidTelegramInitData({
            user: { id: Number(OTHER_USER_ID), first_name: "Guest" },
            authDate: BASE_NOW_SEC - 10
        });
        const res = authorizeDashboardRequest({
            initData,
            botToken: BOT_TOKEN,
            adminId: ADMIN_ID,
            nowSec: BASE_NOW_SEC
        });

        assert.equal(res.status, 403);
        assert.equal(res.telegramId, OTHER_USER_ID);
        assert.match(res.reason || "", /not admin/i);
    });

    it("returns 401 when neither token nor initData is supplied", () => {
        const res = authorizeDashboardRequest({
            token: null,
            initData: null,
            botToken: BOT_TOKEN,
            adminId: ADMIN_ID,
            nowSec: BASE_NOW_SEC
        });

        assert.equal(res.status, 401);
    });
});
