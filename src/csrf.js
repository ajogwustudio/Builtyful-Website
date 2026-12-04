// Security token for forms that visitors (not just the owner) submit.
// A random value is set as a cookie and also placed in a hidden field; the two must match.
const crypto = require("crypto");
const config = require("./config");
const { readCookie } = require("./auth");

const COOKIE = "bf_csrf";

function publicCsrf(req, res, next) {
    let token = readCookie(req, COOKIE);
    if (!/^[a-f0-9]{48}$/.test(token)) {
        token = crypto.randomBytes(24).toString("hex");
        res.cookie(COOKIE, token, {
            httpOnly: true, sameSite: "lax", secure: config.isProd, maxAge: 12 * 60 * 60 * 1000, path: "/",
        });
    }
    req.pcsrf = token;
    res.locals.pcsrf = token;
    next();
}

function checkPublicCsrf(req, res, next) {
    const sent = Buffer.from(String((req.body && req.body._csrf) || ""));
    const want = Buffer.from(req.pcsrf || "");
    if (!want.length || sent.length !== want.length || !crypto.timingSafeEqual(sent, want)) {
        return res.status(403).type("text").send("Security check failed. Go back, refresh the page and try again.");
    }
    next();
}

module.exports = { publicCsrf, checkPublicCsrf };
