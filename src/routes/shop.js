// Buying: product page, cart, checkout, invoice, order tracking
const express = require("express");
const rateLimit = require("express-rate-limit");
const crypto = require("crypto");
const db = require("../db");
const config = require("../config");
const { readCookie } = require("../auth");
const { publicCsrf, checkPublicCsrf } = require("../csrf");
const { parseCart, writeCart, detailCart, parseSizes, MAX_QTY } = require("../cart");
const { getSettings, paymentReady } = require("../settings");
const { createOrder, transition, OrderError, STATUS_LABELS, expireOverdue } = require("../orders");
const { sendMail, emailEnabled, invoiceEmail } = require("../mailer");
const { renderBody, naira, normalizePhone, phoneKey, waLink, escapeHtml } = require("../text");
const { CATEGORIES } = require("./public");
const paystack = require("../paystack");
const { confirmOnline } = require("../payments");
const orderModule = require("../orders");

const router = express.Router();
router.use(express.urlencoded({ extended: false, limit: "50kb" }));
router.use(publicCsrf);

const int = (v) => Number.parseInt(v, 10);
const clean = (v, max) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);

const checkoutLimiter = rateLimit({
    windowMs: 60 * 60 * 1000, limit: 15, standardHeaders: true, legacyHeaders: false,
    handler: (req, res) => res.status(429).type("text").send("Too many orders from this connection. Please try again later."),
});
const trackLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false,
    handler: (req, res) => res.status(429).render("pages/track", { error: "Too many tries. Please wait a few minutes.", values: {} }),
});

const COOKIE_OPTS = () => ({ httpOnly: true, sameSite: "lax", secure: config.isProd, path: "/" });

// ---------- product page ----------
function renderProduct(res, product, error, status = 200) {
    res.status(status).render("pages/product", {
        product,
        cat: CATEGORIES[product.category] || null,
        sizes: parseSizes(product.sizes),
        detailsHtml: renderBody(product.details),
        maxQty: Math.min(MAX_QTY, Math.max(1, product.stock)),
        error: error || "",
    });
}

router.get("/product/:slug", (req, res, next) => {
    const product = db.prepare("SELECT * FROM products WHERE slug = ? AND published = 1").get(req.params.slug);
    if (!product) return next();
    renderProduct(res, product, "");
});

// ---------- cart ----------
router.post("/cart/add", checkPublicCsrf, (req, res, next) => {
    const product = db.prepare("SELECT * FROM products WHERE id = ? AND published = 1").get(int(req.body.product_id));
    if (!product) return next();

    const fail = (msg) => renderProduct(res, product, msg, 400);
    if (product.price <= 0 || product.stock <= 0) return fail("This item is not available to order right now.");

    const sizes = parseSizes(product.sizes);
    const size = sizes.length ? clean(req.body.size, 10) : "";
    if (sizes.length && !sizes.includes(size)) return fail("Please choose a size.");

    const qty = Math.min(MAX_QTY, Math.max(1, int(req.body.qty) || 1));
    const lines = parseCart(req);
    const inCart = lines.filter((l) => l.id === product.id).reduce((n, l) => n + l.qty, 0);
    if (inCart + qty > product.stock) {
        return fail(product.stock - inCart > 0 ? `Only ${product.stock - inCart} more available.` : `You already have all ${product.stock} that we have in your cart.`);
    }

    const existing = lines.find((l) => l.id === product.id && l.size === size);
    if (existing) existing.qty = Math.min(MAX_QTY, existing.qty + qty);
    else lines.push({ id: product.id, size, qty });
    writeCart(res, lines);
    res.redirect("/cart");
});

router.get("/cart", (req, res) => {
    const cart = detailCart(parseCart(req));
    res.render("pages/cart", { cart, delivery: Math.max(0, int(getSettings().delivery_fee) || 0) });
});

router.post("/cart/update", checkPublicCsrf, (req, res) => {
    const lines = parseCart(req);
    const i = int(req.body.i);
    if (Number.isSafeInteger(i) && lines[i]) {
        const qty = req.body.action === "remove" ? 0 : Math.min(MAX_QTY, int(req.body.qty) || 0);
        if (qty < 1) lines.splice(i, 1);
        else lines[i].qty = qty;
    }
    writeCart(res, lines);
    res.redirect("/cart");
});

// ---------- checkout ----------
function readCustomerCookie(req) {
    try {
        const c = JSON.parse(readCookie(req, "bf_cust") || "{}");
        return {
            name: clean(c.name, 80), phone: clean(c.phone, 20), email: clean(c.email, 120),
            address: clean(c.address, 250), city: clean(c.city, 60),
        };
    } catch {
        return {};
    }
}

function renderCheckout(res, req, values, errors, status = 200) {
    const cart = detailCart(parseCart(req));
    const settings = getSettings();
    res.status(status).render("pages/checkout", {
        cart, errors, values,
        delivery: Math.max(0, int(settings.delivery_fee) || 0),
        open: paymentReady(settings),
        hours: Math.min(168, Math.max(1, int(settings.deadline_hours) || 24)),
    });
}

router.get("/checkout", (req, res) => {
    if (!parseCart(req).length) return res.redirect("/cart");
    renderCheckout(res, req, readCustomerCookie(req), []);
});

router.post("/checkout", checkoutLimiter, checkPublicCsrf, async (req, res) => {
    const settings = getSettings();
    const lines = parseCart(req);
    if (!lines.length) return res.redirect("/cart");

    const values = {
        name: clean(req.body.name, 80), phone: clean(req.body.phone, 25), email: clean(req.body.email, 120),
        address: clean(req.body.address, 250), city: clean(req.body.city, 60), notes: clean(req.body.notes, 300),
        marketing: req.body.marketing === "1", remember: req.body.remember === "1",
    };
    const errors = [];
    const phone = normalizePhone(values.phone);
    if (!paymentReady(settings)) errors.push("Checkout is not open yet. Please check back soon.");
    if (values.name.length < 2) errors.push("Please enter your name.");
    if (!phone) errors.push("Please enter a phone number we can reach you on, like 0801 234 5678.");
    if (values.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(values.email)) errors.push("That email address does not look right. You can leave it empty.");
    if (values.address.length < 5) errors.push("Please enter your delivery address.");
    if (values.city.length < 2) errors.push("Please enter your city or state.");
    if (errors.length) return renderCheckout(res, req, values, errors, 400);

    let order;
    try {
        order = createOrder({
            customer: { ...values, phone, marketing: values.marketing },
            lines: lines.map((l) => ({ id: l.id, size: l.size, qty: l.qty })),
            settings,
        });
    } catch (e) {
        if (e instanceof OrderError) return renderCheckout(res, req, values, [e.message], 400);
        throw e;
    }

    writeCart(res, []);
    if (values.remember) {
        res.cookie("bf_cust", JSON.stringify({ name: values.name, phone: values.phone, email: values.email, address: values.address, city: values.city }),
            { ...COOKIE_OPTS(), maxAge: 90 * 24 * 60 * 60 * 1000 });
    } else {
        res.clearCookie("bf_cust", { path: "/" });
    }

    // Emails go out in the background, so the customer never waits for them
    const full = loadOrder(order.reference, order.token);
    const link = `${config.siteUrl}/order/${order.reference}/${order.token}`;
    if (values.email && emailEnabled()) {
        sendMail({ to: values.email, ...invoiceEmail({ order: full.order, items: full.items, settings, link }) });
    }
    if (config.notifyEmail) {
        sendMail({
            to: config.notifyEmail,
            subject: `New order ${order.reference} (${naira(order.total)})`,
            text: `${values.name} (${phone}) placed order ${order.reference} for ${naira(order.total)}.\nOpen the admin to see it: ${config.siteUrl}/admin/orders`,
        });
    }

    res.redirect(`/order/${order.reference}/${order.token}?new=1`);
});

// ---------- invoice ----------
function loadOrder(reference, token) {
    const order = db.prepare("SELECT * FROM orders WHERE reference = ?").get(String(reference || ""));
    if (!order) return null;
    const a = Buffer.from(String(token || ""));
    const b = Buffer.from(order.token);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const items = db.prepare("SELECT * FROM order_items WHERE order_id = ? ORDER BY id").all(order.id);
    return { order, items };
}

function renderOrder(res, data, extra = {}) {
    const { order, items } = data;
    const settings = getSettings();
    const total = naira(order.total);
    const igMessage = `Hello Builtyful, I have paid ${total} for order ${order.reference}. My name is ${order.name}.`;
    const link = `${config.siteUrl}/order/${order.reference}/${order.token}`;
    const lines = items.map((i) => `${i.qty} x ${i.name}${i.size ? " (size " + i.size + ")" : ""} ${naira(i.price * i.qty)}`);
    const waSelf = waLink(order.phone, [
        `Builtyful invoice ${order.reference}`, ...lines, `Total ${total}`,
        `Pay to ${settings.bank_name}, ${settings.account_name}, ${settings.account_number}`,
        `Narration: ${order.reference}`, link,
    ].join("\n"));
    res.status(extra.status || 200).render("pages/order", {
        order, items, settings, link, igMessage, waSelf,
        statusLabel: STATUS_LABELS[order.status] || order.status,
        isNew: !!extra.isNew,
        error: extra.error || "",
        igLink: settings.instagram ? `https://ig.me/m/${encodeURIComponent(settings.instagram)}` : "",
        waShop: settings.whatsapp ? waLink(settings.whatsapp, igMessage) : "",
        emailed: !!extra.emailed,
        mailOn: emailEnabled(),
        paystackOn: paystack.enabled(),
        banner: extra.banner || "",
    });
}

router.get("/order/:reference/:token", (req, res, next) => {
    expireOverdue();
    const data = loadOrder(req.params.reference, req.params.token);
    if (!data) return next();
    const banners = {
        failed: "Your payment was not completed, so you have not been charged. You can try again below.",
        pending: "We could not confirm your payment yet. If you were charged, it will show here within a few minutes.",
    };
    renderOrder(res, data, {
        isNew: req.query.new === "1" && data.order.status === "awaiting_payment",
        emailed: !!data.order.email,
        banner: banners[req.query.pay] || "",
    });
});

router.post("/order/:reference/:token/paid", checkPublicCsrf, (req, res, next) => {
    const data = loadOrder(req.params.reference, req.params.token);
    if (!data) return next();
    try {
        transition(data.order.id, "report", { payerName: clean(req.body.payer_name, 80), payerNote: clean(req.body.payer_note, 200) });
    } catch (e) {
        if (!(e instanceof OrderError)) throw e;
        return renderOrder(res, loadOrder(req.params.reference, req.params.token), { error: e.message, status: 400 });
    }
    if (config.notifyEmail) {
        sendMail({
            to: config.notifyEmail,
            subject: `Payment reported for ${data.order.reference} (${naira(data.order.total)})`,
            text: `${data.order.name} says they have paid for ${data.order.reference}. Check your bank app, then mark it paid: ${config.siteUrl}/admin/orders/${data.order.id}`,
        });
    }
    res.redirect(`/order/${data.order.reference}/${data.order.token}`);
});

// ---------- pay online with Paystack (card, bank, USSD) ----------
router.post("/order/:reference/:token/pay-online", checkPublicCsrf, async (req, res, next) => {
    const data = loadOrder(req.params.reference, req.params.token);
    if (!data) return next();
    const { order } = data;
    const back = (message, status = 400) => renderOrder(res, loadOrder(req.params.reference, req.params.token), { error: message, status });

    if (!paystack.enabled()) return back("Online payment is not available right now. Please pay by bank transfer.");
    if (order.status !== "awaiting_payment") return back("This order is not waiting for payment.");

    // Paystack needs an email address. Use the one on the order, or the one typed here.
    let email = order.email;
    if (!email) {
        email = clean(req.body.email, 120);
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return back("Please enter your email address. Paystack needs it to send your receipt.");
        db.prepare("UPDATE orders SET email = ? WHERE id = ?").run(email, order.id);
    }

    // A new reference for every attempt (Paystack will not accept the same one twice)
    const reference = `${order.reference}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    orderModule.setPaystackRef(order.id, reference);
    try {
        const init = await paystack.initialize({
            email,
            amountKobo: order.total * 100, // the amount comes from our saved order, never from the browser
            reference,
            callbackUrl: `${config.siteUrl}/order/${order.reference}/${order.token}/verify`,
            metadata: { order_reference: order.reference },
        });
        const url = new URL(init.authorization_url);
        if (!/^https?:$/.test(url.protocol)) throw new Error("bad address");
        // A small page that moves the customer on. (A direct redirect after a form can be blocked by browsers' security rules.)
        res.render("pages/redirecting", { url: url.toString(), headExtra: `<meta http-equiv="refresh" content="0;url=${escapeHtml(url.toString())}">` });
    } catch (e) {
        back(e instanceof paystack.PaystackError ? e.message : "We could not start the payment. Please try again, or pay by bank transfer.", 502);
    }
});

// Paystack sends the customer back here. We never trust the address itself: we ask Paystack what happened.
router.get("/order/:reference/:token/verify", async (req, res, next) => {
    const data = loadOrder(req.params.reference, req.params.token);
    if (!data) return next();
    const base = `/order/${data.order.reference}/${data.order.token}`;
    const reference = String(req.query.reference || req.query.trxref || "");
    if (!reference || reference !== data.order.paystack_ref) return res.redirect(base);
    try {
        const { state } = await confirmOnline(data.order);
        if (state === "failed") return res.redirect(base + "?pay=failed");
        if (state === "pending" || state === "mismatch") return res.redirect(base + "?pay=pending");
        return res.redirect(base);
    } catch (e) {
        if (!(e instanceof paystack.PaystackError)) console.error(e);
        return res.redirect(base + "?pay=pending");
    }
});

// ---------- track an order (no account: reference + phone number) ----------
router.get("/track", (req, res) => res.render("pages/track", { error: "", values: {} }));

router.post("/track", trackLimiter, checkPublicCsrf, (req, res) => {
    const reference = clean(req.body.reference, 20).toUpperCase();
    const phone = clean(req.body.phone, 25);
    const order = db.prepare("SELECT reference, token, phone FROM orders WHERE reference = ?").get(reference);
    if (!order || !phoneKey(phone) || phoneKey(phone) !== phoneKey(order.phone)) {
        return res.status(404).render("pages/track", {
            error: "We could not find that order. Check the reference and the phone number you used.",
            values: { reference, phone },
        });
    }
    res.redirect(`/order/${order.reference}/${order.token}`);
});

module.exports = router;
