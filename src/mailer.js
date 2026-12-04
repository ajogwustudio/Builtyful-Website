// Sends emails (invoice copies for customers, new-order alerts for the owner).
// Off until SMTP_HOST, SMTP_USER and SMTP_PASS are set in .env.
const nodemailer = require("nodemailer");
const config = require("./config");
const { escapeHtml, naira, formatDate } = require("./text");

let transport; // undefined = not set up yet, false = email is off
const sent = []; // only filled in test mode

function getTransport() {
    if (transport !== undefined) return transport || null;
    if (process.env.MAIL_TRANSPORT === "json") {
        transport = nodemailer.createTransport({ jsonTransport: true });
    } else if (config.smtp.host && config.smtp.user && config.smtp.pass) {
        transport = nodemailer.createTransport({
            host: config.smtp.host,
            port: config.smtp.port,
            secure: config.smtp.port === 465,
            auth: { user: config.smtp.user, pass: config.smtp.pass },
        });
    } else {
        transport = false;
    }
    return transport || null;
}

function emailEnabled() {
    return !!getTransport();
}

async function sendMail({ to, subject, text, html }) {
    const t = getTransport();
    if (!t || !to) return false;
    try {
        const info = await t.sendMail({ from: config.smtp.from || "no-reply@localhost", to, subject, text, html });
        if (process.env.MAIL_TRANSPORT === "json") sent.push(JSON.parse(info.message));
        return true;
    } catch (e) {
        console.error("Email could not be sent:", e.message);
        return false;
    }
}

// The invoice a customer gets by email
function invoiceEmail({ order, items, settings, link }) {
    const lines = items.map((i) => `${i.qty} x ${i.name}${i.size ? " (size " + i.size + ")" : ""}  ${naira(i.price * i.qty)}`);
    const text = [
        `Hello ${order.name},`,
        "",
        `Thank you for your order. Your invoice number is ${order.reference}.`,
        "",
        ...lines,
        order.delivery_fee > 0 ? `Delivery  ${naira(order.delivery_fee)}` : "",
        `Total to pay: ${naira(order.total)}`,
        "",
        "Pay by bank transfer to:",
        `Bank: ${settings.bank_name}`,
        `Account name: ${settings.account_name}`,
        `Account number: ${settings.account_number}`,
        `Use this as the transfer narration: ${order.reference}`,
        `Please pay by ${formatDate(order.expires_at)}.`,
        "",
        settings.instagram ? `After paying, send your receipt to us on Instagram: https://ig.me/m/${settings.instagram}` : "",
        `Your invoice: ${link}`,
        "",
        "Builtyful",
    ].filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n");

    const rows = items.map((i) =>
        `<tr><td style="padding:6px 0">${i.qty} &times; ${escapeHtml(i.name)}${i.size ? " (size " + escapeHtml(i.size) + ")" : ""}</td><td style="padding:6px 0;text-align:right">${naira(i.price * i.qty)}</td></tr>`).join("");
    const html = `<div style="font-family:Arial,sans-serif;color:#1d1d1f;max-width:520px">
<h2 style="margin:0 0 8px">Invoice ${escapeHtml(order.reference)}</h2>
<p>Hello ${escapeHtml(order.name)}, thank you for your order.</p>
<table style="width:100%;border-collapse:collapse">${rows}
${order.delivery_fee > 0 ? `<tr><td style="padding:6px 0">Delivery</td><td style="text-align:right">${naira(order.delivery_fee)}</td></tr>` : ""}
<tr><td style="padding:10px 0;border-top:1px solid #d2d2d7"><strong>Total to pay</strong></td><td style="text-align:right;border-top:1px solid #d2d2d7"><strong>${naira(order.total)}</strong></td></tr></table>
<div style="background:#fff7f7;border-radius:16px;padding:16px;margin:16px 0">
<p style="margin:0 0 6px"><strong>Pay by bank transfer</strong></p>
<p style="margin:0">Bank: ${escapeHtml(settings.bank_name)}<br>Account name: ${escapeHtml(settings.account_name)}<br>Account number: <strong>${escapeHtml(settings.account_number)}</strong><br>Narration: <strong>${escapeHtml(order.reference)}</strong><br>Pay by ${escapeHtml(formatDate(order.expires_at))}</p></div>
${settings.instagram ? `<p>After paying, send your receipt on Instagram: <a href="https://ig.me/m/${encodeURIComponent(settings.instagram)}">@${escapeHtml(settings.instagram)}</a></p>` : ""}
<p><a href="${escapeHtml(link)}" style="color:#ae482b">Open your invoice</a></p></div>`;
    return { subject: `Your Builtyful invoice ${order.reference}`, text, html };
}

// Sent to the customer when their payment is confirmed
function receiptEmail({ order, items, link }) {
    const lines = items.map((i) => `${i.qty} x ${i.name}${i.size ? " (size " + i.size + ")" : ""}  ${naira(i.price * i.qty)}`);
    const text = [
        `Hello ${order.name},`,
        "",
        `We have received your payment of ${naira(order.total)} for order ${order.reference}. Thank you.`,
        "",
        ...lines,
        "",
        `We will message you when it ships. Your order page: ${link}`,
        "",
        "Builtyful",
    ].join("\n");
    const html = `<div style="font-family:Arial,sans-serif;color:#1d1d1f;max-width:520px"><h2 style="margin:0 0 8px">Payment received</h2><p>Hello ${escapeHtml(order.name)}, we have received <strong>${naira(order.total)}</strong> for order <strong>${escapeHtml(order.reference)}</strong>. Thank you.</p><p>${items.map((i) => `${i.qty} &times; ${escapeHtml(i.name)}${i.size ? " (size " + escapeHtml(i.size) + ")" : ""}`).join("<br>")}</p><p><a href="${escapeHtml(link)}" style="color:#ae482b">Open your order</a></p></div>`;
    return { subject: `Payment received for ${order.reference}`, text, html };
}

module.exports = { sendMail, emailEnabled, invoiceEmail, receiptEmail, sent };
