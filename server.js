// Builtyful website server
const path = require("path");
const express = require("express");
const helmet = require("helmet");
const compression = require("compression");
const config = require("./src/config");
const auth = require("./src/auth");
const { router: publicRouter } = require("./src/routes/public");
const adminRouter = require("./src/routes/admin");
const shopRouter = require("./src/routes/shop");
const webhookRouter = require("./src/routes/webhooks");
const { cartCount } = require("./src/cart");
const { expireOverdue } = require("./src/orders");
const { naira, formatDate } = require("./src/text");

const app = express();

if (config.trustProxy) app.set("trust proxy", config.trustProxy);
app.disable("x-powered-by");
app.set("view engine", "ejs");
app.set("views", path.join(config.root, "views"));

// Google Analytics needs these extra addresses allowed (only when it is switched on)
const ga = config.gaId ? {
    script: ["https://*.googletagmanager.com"],
    img: ["https://*.google-analytics.com", "https://*.googletagmanager.com"],
    connect: ["https://*.google-analytics.com", "https://*.analytics.google.com", "https://*.googletagmanager.com"],
} : { script: [], img: [], connect: [] };
app.locals.gaId = config.gaId;
app.locals.naira = naira;
app.locals.formatDate = formatDate;

app.use(compression()); // smaller pages download faster

app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'", ...ga.script],
            styleSrc: ["'self'", "https://fonts.googleapis.com"],
            fontSrc: ["https://fonts.gstatic.com"],
            imgSrc: ["'self'", "data:", ...ga.img],
            connectSrc: ["'self'", ...ga.connect],
            objectSrc: ["'none'"],
            baseUri: ["'self'"],
            formAction: ["'self'"],
            frameAncestors: ["'none'"],
            upgradeInsecureRequests: config.isProd ? [] : null,
        },
    },
    crossOriginEmbedderPolicy: false,
}));

// Files: photos the owner uploads never change once saved, so they can be cached for a long time
app.use("/uploads", express.static(config.uploadsDir, { maxAge: "365d", immutable: true, index: false }));
// Brand pictures change rarely, so browsers may keep them for a week
app.use("/pictures", express.static(path.join(config.root, "public", "pictures"), { maxAge: config.isProd ? "7d" : 0, index: false }));
app.use(express.static(path.join(config.root, "public"), { maxAge: config.isProd ? "1h" : 0, index: false }));

app.get("/healthz", (req, res) => res.type("text").send("ok"));

app.use(webhookRouter); // Paystack messages: raw body, no cookies
app.use(auth.loadAdmin);
app.use("/admin", adminRouter);

// Public pages know how many items are in the cart (shown next to "Cart" in the menu)
app.use((req, res, next) => {
    res.locals.cartCount = cartCount(req);
    next();
});
app.use(shopRouter);
app.use(publicRouter);

app.use((req, res) => res.status(404).render("pages/not-found"));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
    console.error(err);
    res.status(500).type("text").send("Something went wrong on our side. Please try again in a moment.");
});

auth.cleanExpiredSessions();
setInterval(auth.cleanExpiredSessions, 60 * 60 * 1000).unref();

// Unpaid orders past their deadline give their stock back
expireOverdue();
setInterval(expireOverdue, 5 * 60 * 1000).unref();

if (require.main === module) {
    app.listen(config.port, () => {
        console.log(`Builtyful is running on http://localhost:${config.port}`);
    });
}

module.exports = app;
