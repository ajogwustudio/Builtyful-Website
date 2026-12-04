// Paystack: card, bank and USSD payments. Talks to Paystack from the server only.
//
// The customer is sent to Paystack's own payment page, so card details never touch this site.
// A payment only counts after we ask Paystack "did this succeed, and for how much?"
const crypto = require("crypto");
const config = require("./config");

class PaystackError extends Error {}

function enabled() {
    return /^sk_(test|live)_[A-Za-z0-9]+$/.test(config.paystack.secret);
}

async function call(pathname, options = {}) {
    let res;
    try {
        res = await fetch(config.paystack.apiBase + pathname, {
            ...options,
            headers: {
                Authorization: `Bearer ${config.paystack.secret}`,
                "Content-Type": "application/json",
            },
            signal: AbortSignal.timeout(15000),
        });
    } catch {
        throw new PaystackError("We could not reach Paystack. Please try again in a moment.");
    }
    let body = null;
    try { body = await res.json(); } catch { /* not JSON */ }
    if (!res.ok || !body || body.status !== true) {
        throw new PaystackError((body && body.message) || `Paystack answered with an error (${res.status}).`);
    }
    return body.data;
}

// amountKobo is the order total times 100 (Paystack counts in kobo). Always built on the server from the saved order.
function initialize({ email, amountKobo, reference, callbackUrl, metadata }) {
    return call("/transaction/initialize", {
        method: "POST",
        body: JSON.stringify({ email, amount: amountKobo, currency: "NGN", reference, callback_url: callbackUrl, metadata }),
    });
}

function verify(reference) {
    return call("/transaction/verify/" + encodeURIComponent(reference));
}

// ---- webhook signatures ----
// Paystack signs every webhook so we know it really came from them. Two formats exist:
//  - current: header "paystack-signature" = "t=<time>,v1=<id>:<hex>", signed with the webhook signing secret (whsec_...)
//  - older:   header "x-paystack-signature" = HMAC-SHA512 of the body, signed with the secret key
const TOLERANCE_SECONDS = 300;

function safeEqualHex(a, b) {
    if (!/^[0-9a-f]+$/i.test(a) || a.length !== b.length) return false;
    return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

function verifyWebhook(rawBody, headers, now = Math.floor(Date.now() / 1000)) {
    if (!Buffer.isBuffer(rawBody)) return false;

    const modern = headers["paystack-signature"];
    if (modern && config.paystack.webhookSecret) {
        let t = null;
        const sigs = [];
        for (const part of String(modern).split(",")) {
            const i = part.indexOf("=");
            if (i === -1) continue;
            const key = part.slice(0, i).trim();
            const value = part.slice(i + 1).trim();
            if (key === "t") {
                if (t !== null || !/^[0-9]+$/.test(value)) return false;
                t = Number(value);
            } else if (key === "v1") {
                const j = value.indexOf(":");
                if (j !== -1) sigs.push(value.slice(j + 1));
            }
        }
        if (t === null || !sigs.length || Math.abs(now - t) > TOLERANCE_SECONDS) return false;
        const expected = crypto.createHmac("sha512", config.paystack.webhookSecret).update(`${t}.`).update(rawBody).digest("hex");
        return sigs.some((hex) => safeEqualHex(hex, expected));
    }

    const legacy = headers["x-paystack-signature"];
    if (legacy && config.paystack.secret) {
        const expected = crypto.createHmac("sha512", config.paystack.secret).update(rawBody).digest("hex");
        return safeEqualHex(String(legacy), expected);
    }
    return false;
}

module.exports = { enabled, initialize, verify, verifyWebhook, PaystackError };
