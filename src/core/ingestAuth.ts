// src/core/ingestAuth.ts
// HMAC-SHA256 signing and constant-time verification for the 24/7 Group Collector -> /api/ingest bridge

import { createHmac, timingSafeEqual } from "node:crypto";

export function signCollectorPayload(
    rawBody: string,
    secret: string,
    timestampSec?: number
): { timestamp: string; signature: string } {
    const ts = String(timestampSec ?? Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", secret)
        .update(`${ts}.${rawBody}`, "utf8")
        .digest("hex");

    return { timestamp: ts, signature };
}

function firstHeaderValue(val?: string | string[] | null): string {
    if (Array.isArray(val)) return String(val[0] || "").trim();
    return String(val || "").trim();
}

export function verifyCollectorSignature(params: {
    rawBody: string;
    timestampHeader?: string | string[] | null;
    signatureHeader?: string | string[] | null;
    secret?: string | null;
    nowSec?: number;
    maxSkewSec?: number;
}): { valid: boolean; reason?: string } {
    const secret = (params.secret || "").trim();
    if (!secret) {
        return { valid: false, reason: "Missing collector ingest secret" };
    }

    const tsRaw = firstHeaderValue(params.timestampHeader);
    const sigRaw = firstHeaderValue(params.signatureHeader);

    if (!tsRaw || !sigRaw) {
        return { valid: false, reason: "Missing timestamp or signature header" };
    }

    if (!/^\d+$/.test(tsRaw)) {
        return { valid: false, reason: "Malformed timestamp header" };
    }

    const ts = Number.parseInt(tsRaw, 10);
    const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
    const maxSkewSec = params.maxSkewSec ?? 300;

    if (Math.abs(nowSec - ts) > maxSkewSec) {
        return { valid: false, reason: "Timestamp outside allowed skew window (expired/replay)" };
    }

    const providedHex = sigRaw.replace(/^(?:v1=|sha256=)/i, "").trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(providedHex)) {
        return { valid: false, reason: "Malformed HMAC signature" };
    }

    const expectedHex = createHmac("sha256", secret)
        .update(`${tsRaw}.${params.rawBody}`, "utf8")
        .digest("hex");

    const providedBuf = Buffer.from(providedHex, "utf8");
    const expectedBuf = Buffer.from(expectedHex, "utf8");

    if (providedBuf.length !== expectedBuf.length) {
        return { valid: false, reason: "Signature length mismatch" };
    }

    if (!timingSafeEqual(providedBuf, expectedBuf)) {
        return { valid: false, reason: "Invalid HMAC signature" };
    }

    return { valid: true };
}
