// Orders: creating them, reserving stock, and moving them through their statuses.
//
//   awaiting_payment --(customer says "I've paid")--> payment_reported
//   awaiting_payment / payment_reported --(owner confirms in bank app)--> paid
//   paid --> shipped --> delivered
//   anything not finished can be cancelled; unpaid orders expire after the deadline
//
// Stock is reserved when the order is placed and given back if it is cancelled or expires.
const crypto = require("crypto");
const db = require("./db");

class OrderError extends Error {}

const STATUS_LABELS = {
    awaiting_payment: "Waiting for payment",
    payment_reported: "Payment reported, being checked",
    paid: "Paid",
    shipped: "On its way",
    delivered: "Delivered",
    cancelled: "Cancelled",
    expired: "Expired",
};

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no I, L, O, 0 or 1, so nothing gets misread

function randomChars(n) {
    const bytes = crypto.randomBytes(n);
    let out = "";
    for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
    return out;
}

function newReference() {
    for (;;) {
        const ref = "BF-" + randomChars(6);
        if (!db.prepare("SELECT 1 FROM orders WHERE reference = ?").get(ref)) return ref;
    }
}

const nowIso = () => new Date().toISOString();

// customer: { name, phone, email, address, city, notes, marketing }
// lines: [{ id, size, qty }]   settings: from getSettings()
function createOrder({ customer, lines, settings }) {
    return db.tx(() => {
        const open = db.prepare(
            "SELECT COUNT(*) n FROM orders WHERE phone = ? AND status = 'awaiting_payment'"
        ).get(customer.phone).n;
        if (open >= 3) {
            throw new OrderError("You already have orders waiting for payment. Please pay for them, or wait until they expire.");
        }

        let subtotal = 0;
        const items = [];
        for (const l of lines) {
            const p = db.prepare("SELECT * FROM products WHERE id = ? AND published = 1").get(l.id);
            if (!p || p.price <= 0) throw new OrderError("One of the items in your cart is no longer available.");
            if (p.stock < l.qty) {
                throw new OrderError(p.stock > 0 ? `Only ${p.stock} of ${p.name} left.` : `${p.name} is sold out.`);
            }
            db.prepare("UPDATE products SET stock = stock - ? WHERE id = ?").run(l.qty, p.id);
            subtotal += p.price * l.qty;
            items.push({ product: p, size: l.size, qty: l.qty });
        }

        const deliveryFee = Math.max(0, Number.parseInt(settings.delivery_fee, 10) || 0);
        const total = subtotal + deliveryFee;
        const hours = Math.min(168, Math.max(1, Number.parseInt(settings.deadline_hours, 10) || 24));
        const expires = new Date(Date.now() + hours * 3600 * 1000).toISOString();
        const reference = newReference();
        const token = crypto.randomBytes(16).toString("hex");

        const result = db.prepare(`
            INSERT INTO orders (reference, token, name, phone, email, address, city, notes, marketing,
                                subtotal, delivery_fee, total, expires_at, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(reference, token, customer.name, customer.phone, customer.email, customer.address,
            customer.city, customer.notes, customer.marketing ? 1 : 0, subtotal, deliveryFee, total, expires, nowIso());
        const orderId = Number(result.lastInsertRowid);

        const ins = db.prepare(
            "INSERT INTO order_items (order_id, product_id, name, size, price, qty, image) VALUES (?, ?, ?, ?, ?, ?, ?)"
        );
        for (const it of items) ins.run(orderId, it.product.id, it.product.name, it.size, it.product.price, it.qty, it.product.image);

        return { id: orderId, reference, token, total };
    });
}

function restock(orderId) {
    const items = db.prepare("SELECT product_id, qty FROM order_items WHERE order_id = ?").all(orderId);
    const stmt = db.prepare("UPDATE products SET stock = stock + ? WHERE id = ?");
    for (const it of items) if (it.product_id) stmt.run(it.qty, it.product_id);
}

// Sets stock aside again for an order. Checks every item first, so nothing is half-reserved.
function reserve(orderId) {
    const items = db.prepare("SELECT product_id, name, qty FROM order_items WHERE order_id = ?").all(orderId);
    const need = {};
    for (const it of items) if (it.product_id) need[it.product_id] = (need[it.product_id] || 0) + it.qty;
    for (const it of items) {
        const p = it.product_id ? db.prepare("SELECT stock FROM products WHERE id = ?").get(it.product_id) : null;
        if (!p || p.stock < need[it.product_id]) {
            throw new OrderError(`Not enough stock of ${it.name} to reopen this order. Add stock first, or refund the customer.`);
        }
    }
    const stmt = db.prepare("UPDATE products SET stock = stock - ? WHERE id = ?");
    for (const [productId, qty] of Object.entries(need)) stmt.run(qty, Number(productId));
}

// Moves an order to a new status if that move is allowed. Safe to call twice: the second call changes nothing.
function transition(id, action, extra = {}) {
    return db.tx(() => {
        const o = db.prepare("SELECT * FROM orders WHERE id = ?").get(id);
        if (!o) throw new OrderError("Order not found.");
        const now = nowIso();
        const st = o.status;
        const set = (sql, ...args) => db.prepare(`UPDATE orders SET ${sql} WHERE id = ?`).run(...args, id);

        switch (action) {
            case "report":
                if (st !== "awaiting_payment") throw new OrderError("This order is no longer waiting for payment.");
                set("status = 'payment_reported', reported_at = ?, payer_name = ?, payer_note = ?",
                    now, extra.payerName || "", extra.payerNote || "");
                break;
            case "paid":
                if (!["awaiting_payment", "payment_reported"].includes(st)) throw new OrderError("This order cannot be marked paid now.");
                set("status = 'paid', paid_at = ?, paid_via = CASE WHEN paid_via = '' THEN 'transfer' ELSE paid_via END", now);
                break;
            case "shipped":
                if (st !== "paid") throw new OrderError("Only paid orders can be marked shipped.");
                set("status = 'shipped', shipped_at = ?", now);
                break;
            case "delivered":
                if (!["paid", "shipped"].includes(st)) throw new OrderError("Only paid or shipped orders can be marked delivered.");
                set("status = 'delivered', delivered_at = ?", now);
                break;
            case "cancel":
                if (!["awaiting_payment", "payment_reported", "paid"].includes(st)) throw new OrderError("This order cannot be cancelled now.");
                set("status = 'cancelled', cancelled_at = ?", now);
                restock(id);
                break;
            case "expire":
                if (st !== "awaiting_payment") return o;
                set("status = 'expired', cancelled_at = ?", now);
                restock(id);
                break;
            case "reopen": {
                if (st !== "expired") throw new OrderError("Only expired orders can be reopened.");
                reserve(id);
                const hours = Math.min(168, Math.max(1, Number.parseInt(extra.hours, 10) || 24));
                set("status = 'awaiting_payment', cancelled_at = NULL, expires_at = ?", new Date(Date.now() + hours * 3600 * 1000).toISOString());
                break;
            }
            default:
                throw new OrderError("Unknown action.");
        }
        return db.prepare("SELECT * FROM orders WHERE id = ?").get(id);
    });
}

function addNote(id, text) {
    const o = db.prepare("SELECT admin_note FROM orders WHERE id = ?").get(id);
    const note = o.admin_note ? o.admin_note + "\n" + text : text;
    db.prepare("UPDATE orders SET admin_note = ? WHERE id = ?").run(note.slice(0, 1000), id);
}

// Remembers the reference of a Paystack payment attempt, so we can recognise it when it comes back
function setPaystackRef(id, reference) {
    db.prepare("UPDATE orders SET paystack_ref = ? WHERE id = ?").run(reference, id);
}

// Called only after Paystack itself has confirmed a successful payment of `amountKobo`.
// Safe to call many times for the same payment (the redirect back and the webhook can both arrive).
//   result: "paid"   the order is now paid
//           "already" it was already paid, nothing changed
//           "review" money arrived but the owner must look (amount differs, or the stock ran out)
function markPaidOnline(id, reference, amountKobo) {
    return db.tx(() => {
        const o = db.prepare("SELECT * FROM orders WHERE id = ?").get(id);
        if (!o) throw new OrderError("Order not found.");
        if (["paid", "shipped", "delivered"].includes(o.status)) return { result: "already", order: o };

        const now = nowIso();
        const review = (note) => {
            db.prepare("UPDATE orders SET status = 'payment_reported', reported_at = ?, paid_via = 'paystack', paystack_ref = ? WHERE id = ?")
                .run(now, reference, id);
            addNote(id, note);
            return { result: "review", order: db.prepare("SELECT * FROM orders WHERE id = ?").get(id) };
        };

        const paidNaira = amountKobo / 100;
        if (amountKobo !== o.total * 100) {
            return review(`PAID ONLINE (Paystack ${reference}) but the amount was ₦${paidNaira.toLocaleString("en-NG")} and this order is ₦${o.total.toLocaleString("en-NG")}. Check it, then refund or mark paid.`);
        }
        if (["expired", "cancelled"].includes(o.status)) {
            try {
                reserve(id); // the customer paid after the deadline: take the stock again if we still have it
            } catch (e) {
                if (!(e instanceof OrderError)) throw e;
                return review(`PAID ONLINE (Paystack ${reference}) after this order ${o.status === "expired" ? "expired" : "was cancelled"}, and the stock has run out. Refund the customer or restock and mark paid.`);
            }
            db.prepare("UPDATE orders SET cancelled_at = NULL WHERE id = ?").run(id);
        }
        db.prepare("UPDATE orders SET status = 'paid', paid_at = ?, paid_via = 'paystack', paystack_ref = ? WHERE id = ?")
            .run(now, reference, id);
        return { result: "paid", order: db.prepare("SELECT * FROM orders WHERE id = ?").get(id) };
    });
}

function setDeliveryFee(id, fee) {
    return db.tx(() => {
        const o = db.prepare("SELECT * FROM orders WHERE id = ?").get(id);
        if (!o) throw new OrderError("Order not found.");
        if (!["awaiting_payment", "payment_reported"].includes(o.status)) {
            throw new OrderError("The delivery fee can only change before the order is paid.");
        }
        db.prepare("UPDATE orders SET delivery_fee = ?, total = subtotal + ? WHERE id = ?").run(fee, fee, id);
    });
}

// Gives stock back for unpaid orders that ran past their deadline
function expireOverdue() {
    const rows = db.prepare(
        "SELECT id FROM orders WHERE status = 'awaiting_payment' AND expires_at < ?"
    ).all(nowIso());
    for (const r of rows) transition(r.id, "expire");
    return rows.length;
}

module.exports = { OrderError, STATUS_LABELS, createOrder, transition, setDeliveryFee, expireOverdue, markPaidOnline, setPaystackRef };
