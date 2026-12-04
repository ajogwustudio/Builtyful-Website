// Owner login: scrypt password hashing + server-side sessions in the database.
const crypto = require("crypto");
const db = require("./db");
const config = require("./config");

const COOKIE = "bf_admin";

// ---------- passwords ----------
function hashPassword(password) {
    const salt = crypto.randomBytes(16);
    const hash = crypto.scryptSync(password, salt, 64);
    return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

function verifyPassword(password, stored) {
    const [scheme, saltHex, hashHex] = String(stored).split("$");
    if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
    const expected = Buffer.from(hashHex, "hex");
    const actual = crypto.scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
    return crypto.timingSafeEqual(actual, expected);
}

// A fake hash so that a wrong email takes as long as a wrong password
const DUMMY_HASH = hashPassword(crypto.randomBytes(8).toString("hex"));

// ---------- cookies ----------
function readCookie(req, name) {
    const header = req.headers.cookie || "";
    for (const part of header.split(";")) {
        const i = part.indexOf("=");
        if (i > -1 && part.slice(0, i).trim() === name) {
            try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return ""; }
        }
    }
    return "";
}

function sha256(s) {
    return crypto.createHash("sha256").update(s).digest("hex");
}

// ---------- sessions ----------
function startSession(res, userId) {
    const token = crypto.randomBytes(32).toString("hex");
    const csrf = crypto.randomBytes(24).toString("hex");
    const maxAge = config.sessionDays * 24 * 60 * 60;
    db.prepare("INSERT INTO sessions (token_hash, user_id, csrf, expires_at) VALUES (?, ?, ?, ?)")
        .run(sha256(token), userId, csrf, Math.floor(Date.now() / 1000) + maxAge);

    res.cookie(COOKIE, token, {
        httpOnly: true,
        sameSite: "lax",
        secure: config.isProd,
        maxAge: maxAge * 1000,
        path: "/",
    });
}

function endSession(req, res) {
    const token = readCookie(req, COOKIE);
    if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
    res.clearCookie(COOKIE, { path: "/" });
}

// Fills req.admin = { id, email, csrf } when a valid session cookie is present
function loadAdmin(req, res, next) {
    const token = readCookie(req, COOKIE);
    if (token) {
        const row = db.prepare(`
            SELECT u.id, u.email, s.csrf
            FROM sessions s JOIN users u ON u.id = s.user_id
            WHERE s.token_hash = ? AND s.expires_at > ?
        `).get(sha256(token), Math.floor(Date.now() / 1000));
        if (row) req.admin = row;
    }
    next();
}

function requireAdmin(req, res, next) {
    if (!req.admin) return res.redirect("/admin/login");
    res.locals.admin = req.admin;
    res.locals.csrf = req.admin.csrf;
    next();
}

// Forms must send the hidden _csrf field that matches the session
function checkCsrf(req, res, next) {
    const sent = String((req.body && req.body._csrf) || "");
    const want = req.admin ? req.admin.csrf : "";
    const a = Buffer.from(sent);
    const b = Buffer.from(want);
    if (!want || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return res.status(403).type("text").send("Security check failed. Go back, refresh the page and try again.");
    }
    next();
}

function cleanExpiredSessions() {
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(Math.floor(Date.now() / 1000));
}

module.exports = {
    readCookie,
    hashPassword, verifyPassword, DUMMY_HASH,
    startSession, endSession, loadAdmin, requireAdmin, checkCsrf, cleanExpiredSessions,
};
