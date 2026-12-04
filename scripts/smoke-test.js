// Quick end-to-end check: npm test
// Uses a throwaway database and uploads folder, so it never touches your real data.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "builtyful-test-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.UPLOADS_DIR = path.join(tmp, "uploads");
process.env.NODE_ENV = "development";
process.env.GA_MEASUREMENT_ID = "G-TEST123456";

const root = path.join(__dirname, "..");
execFileSync("node", ["--disable-warning=ExperimentalWarning", path.join(root, "scripts", "seed.js")], { env: process.env, stdio: "ignore" });

const sharp = require("sharp");
const db = require("../src/db");
const { hashPassword } = require("../src/auth");
const app = require("../server");

let passed = 0;
let failed = 0;
function check(name, ok, extra) {
    if (ok) { passed++; console.log("  PASS  " + name); }
    else { failed++; console.log("  FAIL  " + name + (extra ? "  -> " + extra : "")); }
}

async function main() {
    const EMAIL = "owner@example.com";
    const PASSWORD = "correct horse battery staple";
    db.prepare("INSERT INTO users (email, password_hash) VALUES (?, ?)").run(EMAIL, hashPassword(PASSWORD));

    const server = app.listen(0);
    const base = "http://127.0.0.1:" + server.address().port;
    let cookie = "";
    const get = (p, o = {}) => fetch(base + p, { redirect: "manual", ...o, headers: { cookie, ...(o.headers || {}) } });
    const text = async (p) => (await get(p)).text();

    console.log("Public pages");
    let r = await get("/");
    let html = await r.text();
    const html0 = html;
    const r0 = r;
    check("home page loads", r.status === 200 && html.includes("Built for the fight."));
    check("home page links to category pages", html.includes('href="/shoes"') && html.includes('href="/sandals"'));
    check("security headers are set", (r.headers.get("content-security-policy") || "").includes("default-src 'self'"));

    r = await get("/shoes"); html = await r.text();
    check("shoes page lists the seeded loafer", r.status === 200 && html.includes("Jeweled Loafer"));
    check("shoes page has the 'More styles soon' card", html.includes("More styles soon"));
    check("current page is marked in the nav", html.includes('href="/shoes" aria-current="page"'));
    check("shoes page shows 'Price coming soon' with no price", html.includes("Price coming soon"));

    for (const [p, name] of [["/sandals", "Street Strap"], ["/belts", "Gold Buckle Belt"], ["/bags", "Crossbody Bag"]]) {
        r = await get(p); html = await r.text();
        check(p + " lists its products", r.status === 200 && html.includes(name));
    }
    check("sandals page has no 'More styles soon' card", !(await text("/sandals")).includes("More styles soon"));
    check("street strap keeps its bottom crop", (await text("/sandals")).includes("product-image--bottom"));

    r = await get("/journal"); html = await r.text();
    check("journal lists posts", r.status === 200 && html.includes("The belt that holds the whole look"));
    r = await get("/journal/the-belt-that-holds-the-whole-look");
    check("a post page opens", r.status === 200 && (await r.text()).includes("Back to the journal"));

    for (const p of ["/our-story", "/press", "/care-guide", "/shipping", "/privacy", "/terms", "/contact"]) {
        r = await get(p);
        check(p + " loads", r.status === 200);
    }
    r = await get("/does-not-exist");
    check("unknown address gives a 404 page", r.status === 404 && (await r.text()).includes("Page not found."));

    console.log("Analytics and speed");
    check("analytics script is added to public pages when switched on", html0.includes('src="/js/analytics.js"') && html0.includes('data-ga-id="G-TEST123456"'));
    check("security policy allows Google Analytics only when on", /script-src[^;]*googletagmanager\.com/.test(r0.headers.get("content-security-policy") || "") && /connect-src[^;]*google-analytics\.com/.test(r0.headers.get("content-security-policy") || ""));
    check("analytics script file is served", (await get("/js/analytics.js")).status === 200);
    check("admin pages never carry analytics", !(await text("/admin/login")).includes("analytics.js"));
    const gz = await fetch(base + "/shoes", { headers: { "accept-encoding": "gzip" } });
    check("pages are compressed", (gz.headers.get("content-encoding") || "").includes("gzip"));
    check("images below the fold load lazily", (await text("/")).includes('loading="lazy"'));
    check("the first slide image has priority", (await text("/")).includes('fetchpriority="high"'));

    console.log("Admin access");
    r = await get("/admin");
    check("admin redirects to login when logged out", r.status === 302 && r.headers.get("location") === "/admin/login");
    r = await get("/admin/products");
    check("product list is closed to visitors", r.status === 302);
    r = await get("/admin/login");
    check("login page tells search engines to stay away", (r.headers.get("x-robots-tag") || "").includes("noindex"));

    const form = (o) => new URLSearchParams(o).toString();
    const postForm = (p, o, extra = {}) => get(p, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...extra }, body: form(o) });

    r = await postForm("/admin/login", { email: EMAIL, password: "wrong password here" });
    check("wrong password is refused", r.status === 401);
    r = await postForm("/admin/login", { email: "nobody@example.com", password: PASSWORD });
    check("wrong email is refused with the same message", r.status === 401 && (await r.text()).includes("Email or password is wrong."));

    r = await postForm("/admin/login", { email: EMAIL, password: PASSWORD });
    const setCookie = r.headers.get("set-cookie") || "";
    check("correct login works", r.status === 302 && r.headers.get("location") === "/admin" && setCookie.includes("bf_admin="));
    check("session cookie is HttpOnly and SameSite", /HttpOnly/i.test(setCookie) && /SameSite=Lax/i.test(setCookie));
    cookie = setCookie.split(";")[0];

    html = await text("/admin");
    check("dashboard opens after login", html.includes("Welcome back"));
    const csrf = (/name="_csrf" value="([a-f0-9]+)"/.exec(html) || [])[1];
    check("pages carry a CSRF token", !!csrf);

    console.log("Products");
    const photo = await sharp({ create: { width: 900, height: 1200, channels: 3, background: "#aa5533" } }).png().toBuffer();
    const productForm = (fields, file) => {
        const fd = new FormData();
        for (const [k, v] of Object.entries(fields)) fd.append(k, v);
        if (file) fd.append("image", new Blob([file.buf], { type: file.type }), file.name);
        return fd;
    };
    const base_fields = { category: "belts", name: "Test <b>Belt</b>", description: "A test belt", price: "45,000", stock: "3", image_alt: "", image_focus: "center", sort_order: "5", published: "1" };

    r = await get("/admin/products", { method: "POST", body: productForm({ ...base_fields }, { buf: photo, type: "image/png", name: "belt.png" }) });
    check("saving without the security token is blocked", r.status === 403);

    r = await get("/admin/products", { method: "POST", body: productForm({ ...base_fields, _csrf: csrf }, { buf: Buffer.from("<?php echo 1; ?>"), type: "image/png", name: "evil.png" }) });
    check("a fake photo (not an image) is rejected", r.status === 400 && (await r.text()).includes("not a photo"));
    check("rejected upload did not create a product", db.prepare("SELECT COUNT(*) n FROM products WHERE name LIKE 'Test%'").get().n === 0);

    r = await get("/admin/products", { method: "POST", body: productForm({ ...base_fields, _csrf: csrf }, null) });
    check("a product needs a photo", r.status === 400 && (await r.text()).includes("Add a photo"));

    r = await get("/admin/products", { method: "POST", body: productForm({ ...base_fields, _csrf: csrf, price: "abc" }, { buf: photo, type: "image/png", name: "belt.png" }) });
    check("a bad price is refused", r.status === 400 && (await r.text()).includes("whole number"));

    const tiny = await sharp({ create: { width: 400, height: 400, channels: 3, background: "#aa5533" } }).png().toBuffer();
    r = await get("/admin/products", { method: "POST", body: productForm({ ...base_fields, _csrf: csrf }, { buf: tiny, type: "image/png", name: "tiny.png" }) });
    check("a photo that is too small is refused with its size", r.status === 400 && (await r.text()).includes("too small (400 × 400 px)"));
    check("the product form shows the photo size and 5 MB rules", (await text("/admin/products/new")).includes("1600 &times; 1600 px") && (await text("/admin/products/new")).includes("5 MB"));

    const big = Buffer.alloc(6 * 1024 * 1024, 1);
    r = await get("/admin/products", { method: "POST", body: productForm({ ...base_fields, _csrf: csrf }, { buf: big, type: "image/png", name: "big.png" }) });
    check("a photo over 5 MB is refused with a clear message", r.status === 400 && (await r.text()).includes("under 5 MB"));

    r = await get("/admin/products", { method: "POST", body: productForm({ ...base_fields, _csrf: csrf }, { buf: photo, type: "image/png", name: "belt.png" }) });
    check("a product with a real photo is created", r.status === 302 && r.headers.get("location").includes("notice=created"), String(r.status));

    const prod = db.prepare("SELECT * FROM products WHERE name LIKE 'Test%'").get();
    check("price '45,000' was stored as 45000", prod && prod.price === 45000);
    check("photo was saved as a clean .webp", prod && /^\/uploads\/[a-f0-9]{32}\.webp$/.test(prod.image));
    check("empty photo description falls back to the name", prod && prod.image_alt === prod.name);
    r = await get(prod.image);
    check("the uploaded photo is served as webp", r.status === 200 && r.headers.get("content-type") === "image/webp");
    const meta = await sharp(Buffer.from(await r.arrayBuffer())).metadata();
    check("the photo was resized to fit the site", meta.width <= 1600 && meta.format === "webp");

    html = await text("/belts");
    check("new product shows on the belts page", html.includes("Test &lt;b&gt;Belt&lt;/b&gt;") && html.includes("₦45,000") && !html.includes("From ₦"));
    check("product names are escaped (no HTML injection)", !html.includes("Test <b>Belt</b>"));

    r = await get("/admin/products/" + prod.id + "/edit");
    check("edit page opens", r.status === 200);
    r = await get("/admin/products/" + prod.id, { method: "POST", body: productForm({ ...base_fields, _csrf: csrf, name: "Renamed Belt", price: "50000" }, null) });
    check("editing without a new photo keeps the old one", r.status === 302 && db.prepare("SELECT image FROM products WHERE id = ?").get(prod.id).image === prod.image);

    r = await postForm("/admin/products/" + prod.id + "/toggle", { _csrf: csrf }, { cookie });
    check("hiding a product works", db.prepare("SELECT published FROM products WHERE id = ?").get(prod.id).published === 0);
    check("hidden product is gone from the page", !(await text("/belts")).includes("Renamed Belt"));

    console.log("Journal");
    const postFields = { title: "My <script>alert(1)</script> first post", tag: "Style", excerpt: "A short summary", body: "Opening paragraph.\n\n## A heading\n\nSecond <b>paragraph</b>.", cover_alt: "", published: "1", _csrf: csrf };
    const postFd = (fields, file) => { const fd = new FormData(); for (const [k, v] of Object.entries(fields)) fd.append(k, v); if (file) fd.append("cover", new Blob([file], { type: "image/png" }), "c.png"); return fd; };
    const coverPhoto = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: "#335577" } }).png().toBuffer();
    r = await get("/admin/posts", { method: "POST", body: postFd(postFields, coverPhoto) });
    check("a post is created and published", r.status === 302);
    const post = db.prepare("SELECT * FROM posts WHERE title LIKE 'My %'").get();
    check("post got a clean web address", post && /^my-script-alert-1-script-first-post/.test(post.slug), post && post.slug);
    html = await text("/journal");
    check("post shows on the journal page", html.includes("A short summary"));
    html = await text("/journal/" + post.slug);
    check("post page shows the heading", html.includes("<h2>A heading</h2>"));
    check("scripts in a post are escaped", !html.includes("<script>alert(1)") && html.includes("&lt;script&gt;"));

    r = await get("/admin/posts/" + post.id, { method: "POST", body: postFd({ ...postFields, published: "0" }, null) });
    check("a post can go back to draft", r.status === 302 && db.prepare("SELECT published FROM posts WHERE id = ?").get(post.id).published === 0);
    check("a draft is not public", (await get("/journal/" + post.slug)).status === 404);

    console.log("Cleaning up");
    const cover = db.prepare("SELECT cover_image FROM posts WHERE id = ?").get(post.id).cover_image;
    r = await postForm("/admin/posts/" + post.id + "/delete", { _csrf: csrf }, { cookie });
    check("deleting a post works", db.prepare("SELECT COUNT(*) n FROM posts WHERE id = ?").get(post.id).n === 0);
    r = await postForm("/admin/products/" + prod.id + "/delete", { _csrf: csrf }, { cookie });
    check("deleting a product works", db.prepare("SELECT COUNT(*) n FROM products WHERE id = ?").get(prod.id).n === 0);
    await new Promise((res) => setTimeout(res, 200));
    check("the product photo file was removed", !fs.existsSync(path.join(process.env.UPLOADS_DIR, path.basename(prod.image))));
    check("the post cover file was removed", !cover || !fs.existsSync(path.join(process.env.UPLOADS_DIR, path.basename(cover))));

    console.log("Account");
    r = await postForm("/admin/account", { _csrf: csrf, current: "nope nope nope nope", next: "another long password 123", again: "another long password 123" }, { cookie });
    check("password change needs the current password", r.status === 400);
    r = await postForm("/admin/account", { _csrf: csrf, current: PASSWORD, next: "short", again: "short" }, { cookie });
    check("a short new password is refused", r.status === 400);
    r = await postForm("/admin/account", { _csrf: csrf, current: PASSWORD, next: "another long password 123", again: "another long password 123" }, { cookie });
    check("password can be changed", r.status === 302);
    cookie = (r.headers.get("set-cookie") || "").split(";")[0];
    check("owner stays logged in after the change", (await get("/admin")).status === 200);

    console.log("Logging out");
    const csrf2 = (/name="_csrf" value="([a-f0-9]+)"/.exec(await text("/admin")) || [])[1];
    r = await postForm("/admin/logout", { _csrf: csrf2 }, { cookie });
    check("logout works", r.status === 302);
    check("old session no longer works", (await get("/admin")).status === 302);

    console.log("Login limits");
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await postForm("/admin/login", { email: EMAIL, password: "bad password " + i })).status;
    check("too many wrong passwords gets blocked", last === 429, String(last));

    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
