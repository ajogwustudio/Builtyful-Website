// Loads settings from the .env file (see .env.example)
require("dotenv").config({ quiet: true });
const path = require("path");

const root = path.join(__dirname, "..");

module.exports = {
    root,
    port: Number(process.env.PORT) || 3000,
    isProd: process.env.NODE_ENV === "production",
    trustProxy: process.env.TRUST_PROXY ? Number(process.env.TRUST_PROXY) : 0,
    dbPath: process.env.DB_PATH || path.join(root, "data", "builtyful.db"),
    uploadsDir: process.env.UPLOADS_DIR || path.join(root, "public", "uploads"),
    sessionDays: Number(process.env.SESSION_DAYS) || 14,
    // The public address of the site, used for links inside emails (no slash at the end)
    siteUrl: (process.env.SITE_URL || "http://localhost:" + (Number(process.env.PORT) || 3000)).replace(/\/+$/, ""),
    // Email (optional). Without these, the site simply does not send emails.
    smtp: {
        host: process.env.SMTP_HOST || "",
        port: Number(process.env.SMTP_PORT) || 587,
        user: process.env.SMTP_USER || "",
        pass: process.env.SMTP_PASS || "",
        from: process.env.MAIL_FROM || process.env.SMTP_USER || "",
    },
    // Paystack (optional). Keys live ONLY in the .env file on the server, never in the code or the database.
    paystack: {
        secret: (process.env.PAYSTACK_SECRET_KEY || "").trim(),
        webhookSecret: (process.env.PAYSTACK_WEBHOOK_SECRET || "").trim(), // whsec_..., from the Paystack dashboard
        apiBase: (process.env.PAYSTACK_API_BASE || "https://api.paystack.co").replace(/\/+$/, ""),
    },
    notifyEmail: (process.env.NOTIFY_EMAIL || "").trim(),
    // Google Analytics: leave empty to keep it switched off. Looks like G-ABC123XYZ4
    gaId: /^G-[A-Z0-9]{6,14}$/.test((process.env.GA_MEASUREMENT_ID || "").trim())
        ? process.env.GA_MEASUREMENT_ID.trim()
        : "",
};
