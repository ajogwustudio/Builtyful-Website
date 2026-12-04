// The owner's admin: products and journal posts
const express = require("express");
const rateLimit = require("express-rate-limit");
const db = require("../db");
const auth = require("../auth");
const { upload, saveImage, removeImage, UploadError } = require("../uploads");
const { uniqueSlug, naira, normalizePhone, waLink } = require("../text");
const { parseSizes } = require("../cart");
const { getSettings, saveSettings } = require("../settings");
const orders = require("../orders");
const paystack = require("../paystack");
const { confirmOnline } = require("../payments");
const { CATEGORIES } = require("./public");

const router = express.Router();
const { requireAdmin, checkCsrf } = auth;

// Photo rules shown in the admin forms and checked when a photo is uploaded
const PRODUCT_PHOTO = { maxSide: 1600, minWidth: 800, minHeight: 800 };
const COVER_PHOTO = { maxSide: 2000, minWidth: 1000, minHeight: 500 };

const FOCUS = {
    top: "Top", upper: "Upper", center: "Centre", lower: "Lower", bottom: "Bottom",
};
const NOTICES = {
    created: "Created.",
    saved: "Saved.",
    deleted: "Deleted.",
    password: "Password changed.",
};

router.use((req, res, next) => {
    res.set("X-Robots-Tag", "noindex, nofollow");
    res.set("Cache-Control", "no-store");
    res.locals.notice = NOTICES[req.query.notice] || "";
    res.locals.categories = CATEGORIES;
    res.locals.focusOptions = FOCUS;
    next();
});
router.use(express.urlencoded({ extended: false, limit: "200kb" }));

// ---------- helpers ----------
function idOf(req) {
    const id = Number.parseInt(req.params.id, 10);
    return Number.isSafeInteger(id) ? id : null;
}

function whole(value, min, max, fallback) {
    const raw = String(value == null ? "" : value).replace(/[,\s₦]/g, "");
    if (raw === "") return fallback;
    if (!/^-?\d+$/.test(raw)) return NaN;
    const n = Number(raw);
    return n >= min && n <= max ? n : NaN;
}

// Reads a photo upload step: returns the new URL path or null; pushes problems into errors
async function handleUpload(req, errors, options) {
    if (req.uploadError) { errors.push(req.uploadError); return null; }
    if (!req.file) return null;
    try {
        return await saveImage(req.file.buffer, options);
    } catch (e) {
        if (e instanceof UploadError) { errors.push(e.message); return null; }
        throw e;
    }
}

const withUpload = (field) => (req, res, next) =>
    upload.single(field)(req, res, (err) => {
        if (err) {
            req.uploadError = err.code === "LIMIT_FILE_SIZE"
                ? "That photo is too big. Keep it under 5 MB."
                : "The upload did not work. Try again.";
        }
        next();
    });

// ---------- login / logout ----------
const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) =>
        res.status(429).render("admin/login", { error: "Too many tries. Wait 15 minutes, then try again.", email: "" }),
});

router.get("/login", (req, res) => {
    if (req.admin) return res.redirect("/admin");
    res.render("admin/login", { error: "", email: "" });
});

router.post("/login", loginLimiter, (req, res) => {
    const email = String(req.body.email || "").trim().toLowerCase().slice(0, 200);
    const password = String(req.body.password || "").slice(0, 500);
    const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email);
    const ok = auth.verifyPassword(password, user ? user.password_hash : auth.DUMMY_HASH) && !!user;
    if (!ok) {
        return res.status(401).render("admin/login", { error: "Email or password is wrong.", email });
    }
    auth.startSession(res, user.id);
    res.redirect("/admin");
});

router.post("/logout", requireAdmin, checkCsrf, (req, res) => {
    auth.endSession(req, res);
    res.redirect("/admin/login");
});

// ---------- dashboard ----------
router.get("/", requireAdmin, (req, res) => {
    orders.expireOverdue();
    const count = (sql) => db.prepare(sql).get().n;
    res.render("admin/dashboard", {
        stats: {
            products: count("SELECT COUNT(*) n FROM products"),
            hidden: count("SELECT COUNT(*) n FROM products WHERE published = 0"),
            soldOut: count("SELECT COUNT(*) n FROM products WHERE stock <= 0"),
            noPrice: count("SELECT COUNT(*) n FROM products WHERE price <= 0"),
            posts: count("SELECT COUNT(*) n FROM posts WHERE published = 1"),
            drafts: count("SELECT COUNT(*) n FROM posts WHERE published = 0"),
            awaiting: count("SELECT COUNT(*) n FROM orders WHERE status = 'awaiting_payment'"),
            reported: count("SELECT COUNT(*) n FROM orders WHERE status = 'payment_reported'"),
            toShip: count("SELECT COUNT(*) n FROM orders WHERE status = 'paid'"),
            orders: count("SELECT COUNT(*) n FROM orders"),
        },
    });
});

// ---------- products ----------
function readProduct(body) {
    const errors = [];
    const v = {
        category: String(body.category || ""),
        name: String(body.name || "").trim(),
        description: String(body.description || "").trim(),
        price: whole(body.price, 0, 100000000, 0),
        stock: whole(body.stock, 0, 100000, 0),
        sort_order: whole(body.sort_order, -9999, 9999, 100),
        image_alt: String(body.image_alt || "").trim(),
        image_focus: String(body.image_focus || "center"),
        sizes: parseSizes(body.sizes).join(", "),
        details: String(body.details || "").replace(/\r\n?/g, "\n").trim(),
        published: body.published === "1" ? 1 : 0,
    };
    if (v.details.length > 3000) errors.push("Keep the longer description under 3,000 letters.");
    if (!CATEGORIES[v.category]) errors.push("Choose a category.");
    if (!v.name || v.name.length > 80) errors.push("Give the product a name (80 letters at most).");
    if (v.description.length > 140) errors.push("Keep the short description under 140 letters.");
    if (Number.isNaN(v.price)) errors.push("Price must be a whole number, like 45000.");
    if (Number.isNaN(v.stock)) errors.push("Stock must be a whole number.");
    if (Number.isNaN(v.sort_order)) errors.push("Position must be a whole number.");
    if (!FOCUS[v.image_focus]) v.image_focus = "center";
    if (v.image_alt.length > 160) errors.push("Keep the photo description under 160 letters.");
    return { v, errors };
}

function productForm(res, status, product, errors, isNew) {
    res.status(status).render("admin/product-form", { product, errors, isNew });
}

router.get("/products", requireAdmin, (req, res) => {
    const rows = db.prepare("SELECT * FROM products ORDER BY category, sort_order, id").all();
    const groups = Object.values(CATEGORIES).map((c) => ({ cat: c, items: rows.filter((r) => r.category === c.key) }));
    res.render("admin/products", { groups });
});

router.get("/products/new", requireAdmin, (req, res) => {
    const category = CATEGORIES[req.query.category] ? req.query.category : "shoes";
    productForm(res, 200, {
        category, name: "", description: "", price: 0, stock: 0, sort_order: 100,
        image: "", image_alt: "", image_focus: "center", published: 1, sizes: "", details: "",
    }, [], true);
});

router.post("/products", requireAdmin, withUpload("image"), checkCsrf, async (req, res) => {
    const { v, errors } = readProduct(req.body);
    const image = await handleUpload(req, errors, PRODUCT_PHOTO);
    if (!image && !errors.length) errors.push("Add a photo of the product.");
    if (errors.length) {
        if (image) removeImage(image);
        return productForm(res, 400, { ...v, image: "" }, errors, true);
    }
    const slug = uniqueSlug(db, "products", v.name);
    db.prepare(`
        INSERT INTO products (category, name, slug, description, price, stock, image, image_alt, image_focus, sort_order, published, sizes, details)
        VALUES (@category, @name, @slug, @description, @price, @stock, @image, @image_alt, @image_focus, @sort_order, @published, @sizes, @details)
    `).run({ ...v, slug, image, image_alt: v.image_alt || v.name });
    res.redirect("/admin/products?notice=created");
});

router.get("/products/:id/edit", requireAdmin, (req, res, next) => {
    const product = db.prepare("SELECT * FROM products WHERE id = ?").get(idOf(req));
    if (!product) return next();
    productForm(res, 200, product, [], false);
});

router.post("/products/:id", requireAdmin, withUpload("image"), checkCsrf, async (req, res, next) => {
    const id = idOf(req);
    const existing = db.prepare("SELECT * FROM products WHERE id = ?").get(id);
    if (!existing) return next();

    const { v, errors } = readProduct(req.body);
    const image = await handleUpload(req, errors, PRODUCT_PHOTO);
    if (errors.length) {
        if (image) removeImage(image);
        return productForm(res, 400, { ...v, id, image: existing.image }, errors, false);
    }
    db.prepare(`
        UPDATE products SET category=@category, name=@name, description=@description, price=@price, stock=@stock,
            image=@image, image_alt=@image_alt, image_focus=@image_focus, sort_order=@sort_order,
            published=@published, sizes=@sizes, details=@details, updated_at=CURRENT_TIMESTAMP
        WHERE id=@id
    `).run({ ...v, id, image: image || existing.image, image_alt: v.image_alt || v.name });
    if (image) removeImage(existing.image);
    res.redirect("/admin/products?notice=saved");
});

router.post("/products/:id/toggle", requireAdmin, checkCsrf, (req, res) => {
    db.prepare("UPDATE products SET published = 1 - published, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(idOf(req));
    res.redirect("/admin/products?notice=saved");
});

router.post("/products/:id/delete", requireAdmin, checkCsrf, (req, res) => {
    const id = idOf(req);
    const existing = db.prepare("SELECT image FROM products WHERE id = ?").get(id);
    if (existing) {
        db.prepare("DELETE FROM products WHERE id = ?").run(id);
        removeImage(existing.image);
    }
    res.redirect("/admin/products?notice=deleted");
});

// ---------- journal posts ----------
function readPost(body) {
    const errors = [];
    const v = {
        title: String(body.title || "").trim(),
        tag: String(body.tag || "").trim(),
        excerpt: String(body.excerpt || "").trim(),
        body: String(body.body || "").replace(/\r\n?/g, "\n").trim(),
        cover_alt: String(body.cover_alt || "").trim(),
        published: body.published === "1" ? 1 : 0,
        remove_cover: body.remove_cover === "1",
    };
    if (!v.title || v.title.length > 120) errors.push("Give the post a title (120 letters at most).");
    if (v.tag.length > 20) errors.push("Keep the tag under 20 letters, like Style or Work.");
    if (v.excerpt.length > 160) errors.push("Keep the short summary under 160 letters.");
    if (v.body.length > 20000) errors.push("The post is too long. Keep it under 20,000 letters.");
    if (v.published && !v.body) errors.push("Write the post before you publish it, or save it as a draft.");
    if (v.cover_alt.length > 160) errors.push("Keep the photo description under 160 letters.");
    if (!v.tag) v.tag = "Journal";
    return { v, errors };
}

function postForm(res, status, post, errors, isNew) {
    res.status(status).render("admin/post-form", { post, errors, isNew });
}

router.get("/posts", requireAdmin, (req, res) => {
    const posts = db.prepare("SELECT * FROM posts ORDER BY created_at DESC, id DESC").all();
    res.render("admin/posts", { posts });
});

router.get("/posts/new", requireAdmin, (req, res) => {
    postForm(res, 200, { title: "", tag: "Style", excerpt: "", body: "", cover_image: "", cover_alt: "", published: 0 }, [], true);
});

router.post("/posts", requireAdmin, withUpload("cover"), checkCsrf, async (req, res) => {
    const { v, errors } = readPost(req.body);
    const cover = await handleUpload(req, errors, COVER_PHOTO);
    if (errors.length) {
        if (cover) removeImage(cover);
        return postForm(res, 400, { ...v, cover_image: "" }, errors, true);
    }
    const slug = uniqueSlug(db, "posts", v.title);
    db.prepare(`
        INSERT INTO posts (slug, tag, title, excerpt, body, cover_image, cover_alt, published, published_at)
        VALUES (@slug, @tag, @title, @excerpt, @body, @cover_image, @cover_alt, @published,
                CASE WHEN @published = 1 THEN CURRENT_TIMESTAMP END)
    `).run({
        slug, tag: v.tag, title: v.title, excerpt: v.excerpt, body: v.body,
        cover_image: cover || "", cover_alt: cover ? (v.cover_alt || v.title) : "", published: v.published,
    });
    res.redirect("/admin/posts?notice=created");
});

router.get("/posts/:id/edit", requireAdmin, (req, res, next) => {
    const post = db.prepare("SELECT * FROM posts WHERE id = ?").get(idOf(req));
    if (!post) return next();
    postForm(res, 200, post, [], false);
});

router.post("/posts/:id", requireAdmin, withUpload("cover"), checkCsrf, async (req, res, next) => {
    const id = idOf(req);
    const existing = db.prepare("SELECT * FROM posts WHERE id = ?").get(id);
    if (!existing) return next();

    const { v, errors } = readPost(req.body);
    const cover = await handleUpload(req, errors, COVER_PHOTO);
    if (errors.length) {
        if (cover) removeImage(cover);
        return postForm(res, 400, { ...v, id, cover_image: existing.cover_image }, errors, false);
    }
    let coverImage = existing.cover_image;
    if (cover) coverImage = cover;
    else if (v.remove_cover) coverImage = "";

    db.prepare(`
        UPDATE posts SET tag=@tag, title=@title, excerpt=@excerpt, body=@body, cover_image=@cover_image,
            cover_alt=@cover_alt, published=@published,
            published_at = CASE WHEN @published = 1 AND published_at IS NULL THEN CURRENT_TIMESTAMP ELSE published_at END,
            updated_at = CURRENT_TIMESTAMP
        WHERE id=@id
    `).run({
        id, tag: v.tag, title: v.title, excerpt: v.excerpt, body: v.body,
        cover_image: coverImage, cover_alt: coverImage ? (v.cover_alt || v.title) : "", published: v.published,
    });
    if (coverImage !== existing.cover_image) removeImage(existing.cover_image);
    res.redirect("/admin/posts?notice=saved");
});

router.post("/posts/:id/delete", requireAdmin, checkCsrf, (req, res) => {
    const id = idOf(req);
    const existing = db.prepare("SELECT cover_image FROM posts WHERE id = ?").get(id);
    if (existing) {
        db.prepare("DELETE FROM posts WHERE id = ?").run(id);
        removeImage(existing.cover_image);
    }
    res.redirect("/admin/posts?notice=deleted");
});

// ---------- orders ----------
const ORDER_TABS = [
    ["", "Needs attention"],
    ["awaiting_payment", "Waiting for payment"],
    ["payment_reported", "Payment reported"],
    ["paid", "Paid, to ship"],
    ["shipped", "Shipped"],
    ["delivered", "Delivered"],
    ["cancelled", "Cancelled"],
    ["expired", "Expired"],
    ["all", "All"],
];

router.get("/orders", requireAdmin, (req, res) => {
    orders.expireOverdue();
    const tab = ORDER_TABS.some((t) => t[0] === req.query.status) ? req.query.status : "";
    let rows;
    if (tab === "all") rows = db.prepare("SELECT * FROM orders ORDER BY id DESC LIMIT 300").all();
    else if (tab === "") rows = db.prepare("SELECT * FROM orders WHERE status IN ('payment_reported', 'awaiting_payment', 'paid') ORDER BY CASE status WHEN 'payment_reported' THEN 0 WHEN 'paid' THEN 1 ELSE 2 END, id DESC").all();
    else rows = db.prepare("SELECT * FROM orders WHERE status = ? ORDER BY id DESC LIMIT 300").all(tab);
    const counts = {};
    for (const r of db.prepare("SELECT status, COUNT(*) n FROM orders GROUP BY status").all()) counts[r.status] = r.n;
    res.render("admin/orders", { rows, tab, tabs: ORDER_TABS, counts, labels: orders.STATUS_LABELS });
});

function orderPage(res, id, status, error) {
    const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(id);
    if (!order) return false;
    const items = db.prepare("SELECT * FROM order_items WHERE order_id = ? ORDER BY id").all(id);
    const total = naira(order.total);
    const wa = waLink(order.phone, `Hello ${order.name.split(" ")[0]}, this is Builtyful about your order ${order.reference} (${total}).`);
    res.status(status).render("admin/order", { order, items, labels: orders.STATUS_LABELS, wa, error: error || "", paystackOn: paystack.enabled() });
    return true;
}

router.get("/orders/:id", requireAdmin, (req, res, next) => {
    orders.expireOverdue();
    if (!orderPage(res, idOf(req), 200)) next();
});

router.post("/orders/:id/action", requireAdmin, checkCsrf, async (req, res, next) => {
    const id = idOf(req);
    const action = String(req.body.action || "");
    try {
        if (action === "fee") {
            const fee = whole(req.body.delivery_fee, 0, 10000000, 0);
            if (Number.isNaN(fee)) throw new orders.OrderError("The delivery fee must be a whole number.");
            orders.setDeliveryFee(id, fee);
        } else if (action === "check_paystack") {
            const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(id);
            if (!order) return next();
            if (!paystack.enabled()) throw new orders.OrderError("Paystack is not set up on this server.");
            if (!order.paystack_ref) throw new orders.OrderError("This customer has not started an online payment.");
            let outcome;
            try {
                outcome = await confirmOnline(order);
            } catch (e) {
                if (e instanceof paystack.PaystackError) throw new orders.OrderError(e.message);
                throw e;
            }
            const said = {
                paid: "Paystack confirms this payment. The order is marked paid.",
                already: "This order is already marked paid.",
                review: "Paystack has the money, but the order needs your check. Read the note on the order.",
                failed: "Paystack says the payment was not completed.",
                pending: "Paystack has not finished this payment yet. Try again in a minute.",
                mismatch: "Paystack's answer did not match this order.",
            };
            if (outcome.state === "failed" || outcome.state === "pending" || outcome.state === "mismatch") {
                throw new orders.OrderError(said[outcome.state]);
            }
        } else if (action === "note") {
            db.prepare("UPDATE orders SET admin_note = ? WHERE id = ?").run(String(req.body.admin_note || "").trim().slice(0, 500), id);
        } else if (["paid", "shipped", "delivered", "cancel", "reopen"].includes(action)) {
            orders.transition(id, action, { hours: getSettings().deadline_hours });
        } else {
            throw new orders.OrderError("Unknown action.");
        }
    } catch (e) {
        if (!(e instanceof orders.OrderError)) throw e;
        if (!orderPage(res, id, 400, e.message)) next();
        return;
    }
    res.redirect(`/admin/orders/${id}?notice=saved`);
});

// Customer list for contacting people. Only people who ticked the box have marketing = yes.
router.get("/customers.csv", requireAdmin, (req, res) => {
    const rows = db.prepare(`
        SELECT phone, MAX(name) name, MAX(email) email, MAX(city) city, MAX(marketing) marketing,
               COUNT(*) orders,
               SUM(CASE WHEN status IN ('paid', 'shipped', 'delivered') THEN total ELSE 0 END) spent,
               MAX(created_at) last_order
        FROM orders GROUP BY phone ORDER BY last_order DESC
    `).all();
    const cell = (v) => {
        let s = String(v == null ? "" : v);
        if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stops spreadsheet formulas from running
        return '"' + s.replace(/"/g, '""') + '"';
    };
    const lines = [["Name", "Phone", "Email", "City", "OK to send news", "Orders", "Total paid (NGN)", "Last order"].map(cell).join(",")];
    for (const r of rows) {
        lines.push([r.name, "+" + r.phone, r.email, r.city, r.marketing ? "yes" : "no", r.orders, r.spent, r.last_order].map(cell).join(","));
    }
    res.set("Content-Type", "text/csv; charset=utf-8");
    res.set("Content-Disposition", 'attachment; filename="builtyful-customers.csv"');
    res.send("\ufeff" + lines.join("\r\n") + "\r\n");
});

// ---------- shop settings ----------
router.get("/settings", requireAdmin, (req, res) => {
    res.render("admin/settings", { s: getSettings(), errors: [] });
});

router.post("/settings", requireAdmin, checkCsrf, (req, res) => {
    const errors = [];
    const v = {
        bank_name: String(req.body.bank_name || "").trim().slice(0, 80),
        account_name: String(req.body.account_name || "").trim().slice(0, 100),
        account_number: String(req.body.account_number || "").replace(/\s+/g, ""),
        whatsapp: normalizePhone(req.body.whatsapp),
        instagram: String(req.body.instagram || "").trim().replace(/^https?:\/\/(www\.)?instagram\.com\//i, "").replace(/^@/, "").replace(/\/.*$/, ""),
        deadline_hours: String(whole(req.body.deadline_hours, 1, 168, 24)),
        delivery_fee: String(whole(req.body.delivery_fee, 0, 10000000, 0)),
    };
    if (!v.bank_name) errors.push("Enter the bank name.");
    if (!v.account_name) errors.push("Enter the account name.");
    if (!/^\d{10}$/.test(v.account_number)) errors.push("The account number should be 10 digits.");
    if (String(req.body.whatsapp || "").trim() && !v.whatsapp) errors.push("That WhatsApp number does not look right.");
    if (v.instagram && !/^[A-Za-z0-9._]{1,30}$/.test(v.instagram)) errors.push("The Instagram name can only use letters, numbers, dots and underscores.");
    if (v.deadline_hours === "NaN") errors.push("Hours to pay must be a number from 1 to 168.");
    if (v.delivery_fee === "NaN") errors.push("The delivery fee must be a whole number.");
    if (errors.length) {
        return res.status(400).render("admin/settings", { s: { ...getSettings(), ...req.body, ...v, whatsapp: req.body.whatsapp || "" }, errors });
    }
    saveSettings(v);
    res.redirect("/admin/settings?notice=saved");
});

// ---------- change password ----------
router.get("/account", requireAdmin, (req, res) => {
    res.render("admin/account", { errors: [] });
});

router.post("/account", requireAdmin, checkCsrf, (req, res) => {
    const errors = [];
    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(req.admin.id);
    const current = String(req.body.current || "");
    const next = String(req.body.next || "");
    const again = String(req.body.again || "");
    if (!auth.verifyPassword(current, user.password_hash)) errors.push("Your current password is not right.");
    if (next.length < 12) errors.push("The new password needs at least 12 characters.");
    if (next.length > 200) errors.push("The new password is too long.");
    if (next !== again) errors.push("The two new passwords do not match.");
    if (errors.length) return res.status(400).render("admin/account", { errors });

    db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(auth.hashPassword(next), user.id);
    db.prepare("DELETE FROM sessions WHERE user_id = ?").run(user.id); // sign out everywhere else
    auth.startSession(res, user.id);
    res.redirect("/admin/account?notice=password");
});

module.exports = router;
