// The shopping cart lives in a small cookie: only product numbers, sizes and quantities.
// Prices are always read from the database, so changing the cookie cannot change a price.
const db = require("./db");
const config = require("./config");
const { readCookie } = require("./auth");

const COOKIE = "bf_cart";
const MAX_LINES = 20;
const MAX_QTY = 10;
const SIZE_RE = /^[A-Za-z0-9.-]{1,10}$/;

function parseSizes(text) {
    const seen = new Set();
    for (const part of String(text || "").split(",")) {
        const s = part.trim();
        if (SIZE_RE.test(s)) seen.add(s);
    }
    return [...seen].slice(0, 20);
}

function parseCart(req) {
    const raw = readCookie(req, COOKIE);
    const lines = [];
    for (const part of raw.split("|").slice(0, MAX_LINES)) {
        const [idRaw, sizeRaw = "", qtyRaw] = part.split(":");
        const id = Number.parseInt(idRaw, 10);
        const qty = Number.parseInt(qtyRaw, 10);
        if (!Number.isSafeInteger(id) || id < 1 || !Number.isSafeInteger(qty) || qty < 1) continue;
        if (sizeRaw !== "" && !SIZE_RE.test(sizeRaw)) continue;
        const existing = lines.find((l) => l.id === id && l.size === sizeRaw);
        if (existing) existing.qty = Math.min(MAX_QTY, existing.qty + qty);
        else lines.push({ id, size: sizeRaw, qty: Math.min(MAX_QTY, qty) });
    }
    return lines;
}

function writeCart(res, lines) {
    if (!lines.length) {
        res.clearCookie(COOKIE, { path: "/" });
        return;
    }
    res.cookie(COOKIE, lines.map((l) => `${l.id}:${l.size}:${l.qty}`).join("|"), {
        httpOnly: true,
        sameSite: "lax",
        secure: config.isProd,
        maxAge: 30 * 24 * 60 * 60 * 1000,
        path: "/",
    });
}

function cartCount(req) {
    return parseCart(req).reduce((n, l) => n + l.qty, 0);
}

// Joins the cart lines with live product data and flags anything that cannot be bought
function detailCart(lines) {
    const items = [];
    const used = {}; // total quantity per product across sizes
    let subtotal = 0;
    let ok = true;

    lines.forEach((l, index) => {
        const p = db.prepare("SELECT * FROM products WHERE id = ? AND published = 1").get(l.id);
        let issue = "";
        if (!p || p.price <= 0) {
            issue = "This item is no longer available.";
        } else {
            used[p.id] = (used[p.id] || 0) + l.qty;
            if (p.stock <= 0) issue = "Sold out.";
            else if (used[p.id] > p.stock) issue = `Only ${p.stock} left.`;
        }
        const price = p ? p.price : 0;
        const lineTotal = issue ? 0 : price * l.qty;
        if (issue) ok = false;
        else subtotal += lineTotal;
        items.push({ index, ...l, product: p || null, name: p ? p.name : "Unavailable item", price, lineTotal, issue });
    });

    return { items, subtotal, ok: ok && items.length > 0 };
}

module.exports = { parseCart, writeCart, cartCount, detailCart, parseSizes, MAX_QTY };
