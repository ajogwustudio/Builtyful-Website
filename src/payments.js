// Turns a confirmed Paystack payment into a paid order (used by the return page, the webhook and the admin button)
const db = require("./db");
const config = require("./config");
const paystack = require("./paystack");
const { markPaidOnline } = require("./orders");
const { sendMail, receiptEmail } = require("./mailer");
const { naira } = require("./text");

function tellOwner(subject, text) {
    if (config.notifyEmail) sendMail({ to: config.notifyEmail, subject, text });
}

// `data` is what Paystack says about the payment (from its verify call or a signed webhook).
// Returns { state } where state is "paid", "already", "review", "failed", "pending" or "mismatch".
async function settle(order, data) {
    if (!data || !order.paystack_ref || data.reference !== order.paystack_ref) return { state: "mismatch" };
    if (data.status !== "success") {
        return { state: data.status === "abandoned" || data.status === "failed" ? "failed" : "pending" };
    }
    if (data.currency && data.currency !== "NGN") return { state: "mismatch" };

    const r = markPaidOnline(order.id, data.reference, Number(data.amount));
    if (r.result === "paid") {
        const items = db.prepare("SELECT * FROM order_items WHERE order_id = ? ORDER BY id").all(order.id);
        if (order.email) {
            sendMail({ to: order.email, ...receiptEmail({ order: r.order, items, link: `${config.siteUrl}/order/${order.reference}/${order.token}` }) });
        }
        tellOwner(`Paid online: ${order.reference} (${naira(order.total)})`, `${order.name} paid ${naira(order.total)} on Paystack for order ${order.reference}. It is marked paid. Open it: ${config.siteUrl}/admin/orders/${order.id}`);
    } else if (r.result === "review") {
        tellOwner(`Check this payment: ${order.reference}`, `Money arrived on Paystack for order ${order.reference}, but it needs your attention. Open it: ${config.siteUrl}/admin/orders/${order.id}`);
    }
    return { state: r.result };
}

// Asks Paystack about the order's latest payment attempt, then settles it
async function confirmOnline(order) {
    if (!order.paystack_ref) return { state: "none" };
    const data = await paystack.verify(order.paystack_ref);
    return settle(order, data);
}

module.exports = { settle, confirmOnline };
