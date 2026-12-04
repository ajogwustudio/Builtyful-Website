// Checks the buying flow: product page, cart, checkout, invoice, tracking, and the owner's order screens.
// Part of `npm test`. Uses a throwaway database.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "builtyful-shop-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.UPLOADS_DIR = path.join(tmp, "uploads");
process.env.NODE_ENV = "development";
process.env.MAIL_TRANSPORT = "json";
process.env.NOTIFY_EMAIL = "owner@example.com";
process.env.SITE_URL = "https://builtyful.example";
delete process.env.GA_MEASUREMENT_ID;

const root = path.join(__dirname, "..");
execFileSync("node", ["--disable-warning=ExperimentalWarning", path.join(root, "scripts", "seed.js")], { env: process.env, stdio: "ignore" });

const db = require("../src/db");
const { hashPassword } = require("../src/auth");
const mailer = require("../src/mailer");
const app = require("../server");

let passed = 0, failed = 0;
function check(name, ok, extra) {
    if (ok) { passed++; console.log("  PASS  " + name); }
    else { failed++; console.log("  FAIL  " + name + (extra ? "  -> " + extra : "")); }
}

// A tiny browser: remembers cookies
function browser(base) {
    const jar = {};
    const cookieHeader = () => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
    const absorb = (res) => {
        for (const c of res.headers.getSetCookie()) {
            const [pair, ...attrs] = c.split(";");
            const i = pair.indexOf("=");
            const name = pair.slice(0, i).trim();
            const val = pair.slice(i + 1).trim();
            if (/max-age=0|expires=thu, 01 jan 1970/i.test(attrs.join(";")) || val === "") delete jar[name];
            else jar[name] = val;
        }
    };
    const go = async (p, o = {}) => {
        const res = await fetch(base + p, { redirect: "manual", ...o, headers: { cookie: cookieHeader(), ...(o.headers || {}) } });
        absorb(res);
        return res;
    };
    const page = async (p) => { const r = await go(p); return { r, html: await r.text() }; };
    const token = async (p) => {
        const { html } = await page(p);
        return (/name="_csrf" value="([a-f0-9]+)"/.exec(html) || [])[1];
    };
    const post = (p, fields) => go(p, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(fields).toString(),
    });
    return { go, page, post, token, jar };
}

async function main() {
    const server = app.listen(0);
    const base = "http://127.0.0.1:" + server.address().port;

    // products to sell
    db.prepare("UPDATE products SET price = 45000, stock = 5, sizes = '40, 41, 42', details = 'Hand finished.\n\n## Care\n\nWipe clean.' WHERE name = 'Jeweled Loafer'").run();
    db.prepare("UPDATE products SET price = 12000, stock = 2 WHERE name = 'Black Plain Belt'").run();
    const loafer = db.prepare("SELECT * FROM products WHERE name = 'Jeweled Loafer'").get();
    const belt = db.prepare("SELECT * FROM products WHERE name = 'Black Plain Belt'").get();
    const stockOf = (id) => db.prepare("SELECT stock FROM products WHERE id = ?").get(id).stock;

    console.log("Product pages");
    const shopper = browser(base);
    let { r, html } = await shopper.page("/shoes");
    check("Buy button links to the product page", html.includes(`href="/product/${loafer.slug}#buy"`));
    check("unpriced products show a disabled 'Coming soon' button", (await shopper.page("/sandals")).html.includes("btn-disabled"));
    ({ r, html } = await shopper.page("/product/" + loafer.slug));
    check("product page opens", r.status === 200 && html.includes("Jeweled Loafer") && html.includes("₦45,000"));
    check("sizes are offered", html.includes('name="size" value="41"'));
    check("long description is shown", html.includes("<h2>Care</h2>"));
    check("a hidden/unknown product is a 404", (await shopper.go("/product/nope")).status === 404);

    console.log("Cart");
    let csrf = await shopper.token("/product/" + loafer.slug);
    r = await shopper.post("/cart/add", { product_id: loafer.id, size: "41", qty: "1" });
    check("adding without the security token is blocked", r.status === 403);
    r = await shopper.post("/cart/add", { _csrf: csrf, product_id: loafer.id, qty: "1" });
    check("a size is required when the product has sizes", r.status === 400 && (await r.text()).includes("choose a size"));
    r = await shopper.post("/cart/add", { _csrf: csrf, product_id: loafer.id, size: "99", qty: "1" });
    check("a size that does not exist is refused", r.status === 400);
    r = await shopper.post("/cart/add", { _csrf: csrf, product_id: loafer.id, size: "41", qty: "2" });
    check("adding to the cart works", r.status === 302 && r.headers.get("location") === "/cart");
    r = await shopper.post("/cart/add", { _csrf: csrf, product_id: belt.id, qty: "1" });
    ({ r, html } = await shopper.page("/cart"));
    check("cart lists both items with the right total", html.includes("₦102,000") && html.includes("Size 41") && html.includes("Black Plain Belt"), html.match(/₦[\d,]+/g)?.join(" "));
    check("cart count shows in the menu", html.includes("Cart (3)"));
    r = await shopper.post("/cart/add", { _csrf: csrf, product_id: loafer.id, size: "42", qty: "9" });
    check("cannot put more in the cart than we have", r.status === 400 && (await r.text()).includes("more available"));
    const tampered = browser(base);
    tampered.jar.bf_cart = encodeURIComponent(`${loafer.id}::999|${belt.id}::1`);
    ({ html } = await tampered.page("/cart"));
    check("a tampered cart cannot change prices or beat stock", html.includes("Only 5 left") || html.includes("form-error"));

    let cartCsrf = await shopper.token("/cart");
    r = await shopper.post("/cart/update", { _csrf: cartCsrf, i: "1", action: "remove" });
    ({ html } = await shopper.page("/cart"));
    check("removing an item works", !html.includes("Black Plain Belt") && html.includes("Cart (2)"));

    console.log("Checkout");
    ({ r, html } = await shopper.page("/checkout"));
    check("checkout is closed until bank details are saved", html.includes("Checkout is not open yet"));
    db.prepare("INSERT INTO settings (key, value) VALUES ('bank_name','Test Bank'),('account_name','Builtyful Ltd'),('account_number','0123456789'),('instagram','builtyful_test'),('whatsapp','2348099999999'),('delivery_fee','2500'),('deadline_hours','24')").run();
    ({ r, html } = await shopper.page("/checkout"));
    check("checkout opens once bank details exist", r.status === 200 && html.includes('name="phone"') && html.includes("₦92,500"), html.match(/₦[\d,]+/g)?.join(" "));
    check("marketing box is unticked by default", !/name="marketing"[^>]*checked/.test(html));

    csrf = await shopper.token("/checkout");
    const good = { _csrf: csrf, name: "Ada Obi", phone: "0801 234 5678", email: "ada@example.com", address: "12 Wuse Street", city: "Abuja", notes: "Call me", marketing: "1" };
    r = await shopper.post("/checkout", { ...good, phone: "123" });
    check("a bad phone number is refused with a message", r.status === 400 && (await r.text()).includes("phone number"));
    r = await shopper.post("/checkout", { ...good, name: "" });
    check("a missing name is refused", r.status === 400);
    r = await shopper.post("/checkout", { ...good, _csrf: "nope" });
    check("checkout without the security token is blocked", r.status === 403);
    check("failed attempts did not take stock", stockOf(loafer.id) === 5);

    r = await shopper.post("/checkout", good);
    const loc = r.headers.get("location") || "";
    check("placing an order sends the customer to the invoice", r.status === 302 && /^\/order\/BF-[A-Z0-9]{6}\/[a-f0-9]{32}\?new=1$/.test(loc), loc);
    const [, , reference, token] = loc.split("?")[0].split("/");
    check("the order reserved stock", stockOf(loafer.id) === 3);
    check("the cart was emptied", !("bf_cart" in shopper.jar));
    const order = db.prepare("SELECT * FROM orders WHERE reference = ?").get(reference);
    check("order total includes delivery", order && order.subtotal === 90000 && order.delivery_fee === 2500 && order.total === 92500);
    check("phone was stored in a standard form", order.phone === "2348012345678");
    check("marketing consent was recorded", order.marketing === 1);
    check("details were not remembered unless asked", !("bf_cust" in shopper.jar));

    console.log("Invoice");
    ({ r, html } = await shopper.page(loc));
    check("invoice opens as a pop-up right after ordering", r.status === 200 && html.includes("invoice-shell is-overlay"));
    check("invoice shows the bank details", html.includes("Test Bank") && html.includes("0123456789") && html.includes("Builtyful Ltd"));
    check("invoice shows the reference and amount", html.includes(reference) && html.includes("₦92,500"));
    check("invoice has an Instagram button", html.includes("https://ig.me/m/builtyful_test"));
    check("no 'Pay now' button when Paystack is not set up", !html.includes("Pay now"));
    check("invoice offers a WhatsApp copy to the customer", html.includes("https://wa.me/2348012345678?text="));
    ({ r, html } = await shopper.page(`/order/${reference}/${token}`));
    check("the plain invoice page is not a pop-up", !html.includes("is-overlay"));
    check("a wrong invoice link is a 404", (await shopper.go(`/order/${reference}/${"0".repeat(32)}`)).status === 404);
    await new Promise((res) => setTimeout(res, 100));
    check("the customer got an invoice email", mailer.sent.some((m) => /ada@example.com/.test(JSON.stringify(m.to)) && m.text.includes(reference) && m.text.includes("0123456789")));
    check("the owner got a new-order email", mailer.sent.some((m) => /owner@example.com/.test(JSON.stringify(m.to)) && m.subject.includes(reference)));
    check("the email links to the full site address", mailer.sent.some((m) => m.text.includes("https://builtyful.example/order/" + reference)));

    console.log("Tracking");
    const stranger = browser(base);
    let tcsrf = await stranger.token("/track");
    r = await stranger.post("/track", { _csrf: tcsrf, reference, phone: "08000000000" });
    check("wrong phone number does not reveal the order", r.status === 404);
    r = await stranger.post("/track", { _csrf: tcsrf, reference: reference.toLowerCase(), phone: "+234 801 234 5678" });
    check("right reference and phone opens the invoice", r.status === 302 && r.headers.get("location") === `/order/${reference}/${token}`);

    console.log("Customer says they paid");
    let pcsrf = await shopper.token(`/order/${reference}/${token}`);
    r = await shopper.post(`/order/${reference}/${token}/paid`, { _csrf: pcsrf, payer_name: "Ada Obi" });
    check("'I have made the transfer' works", r.status === 302 && db.prepare("SELECT status FROM orders WHERE reference = ?").get(reference).status === "payment_reported");
    await new Promise((res) => setTimeout(res, 100));
    check("the owner is alerted", mailer.sent.some((m) => m.subject.includes("Payment reported") && m.subject.includes(reference)));
    r = await shopper.post(`/order/${reference}/${token}/paid`, { _csrf: pcsrf });
    check("reporting twice is refused", r.status === 400);

    console.log("Owner admin");
    db.prepare("INSERT INTO users (email, password_hash) VALUES (?, ?)").run("owner@example.com", hashPassword("a long enough password"));
    const owner = browser(base);
    r = await owner.post("/admin/login", { email: "owner@example.com", password: "a long enough password" });
    check("owner logs in", r.status === 302);
    ({ r, html } = await owner.page("/admin/orders"));
    check("order list shows the order", html.includes(reference) && html.includes("Payment reported"));
    ({ r, html } = await owner.page("/admin"));
    check("dashboard counts payments to check", /<strong>1<\/strong><span>payments to check/.test(html));
    const oid = order.id;
    ({ r, html } = await owner.page("/admin/orders/" + oid));
    check("order page reminds the owner to check the bank app", html.includes("Open your bank app") && html.includes("Ada Obi"));
    const ocsrf = (/name="_csrf" value="([a-f0-9]+)"/.exec(html) || [])[1];
    r = await owner.post(`/admin/orders/${oid}/action`, { _csrf: "bad", action: "paid" });
    check("owner actions need the security token", r.status === 403);
    r = await owner.post(`/admin/orders/${oid}/action`, { _csrf: ocsrf, action: "shipped" });
    check("cannot ship an order that is not paid", r.status === 400);
    r = await owner.post(`/admin/orders/${oid}/action`, { _csrf: ocsrf, action: "paid" });
    check("owner marks the order paid", r.status === 302 && db.prepare("SELECT status FROM orders WHERE id = ?").get(oid).status === "paid");
    ({ html } = await shopper.page(`/order/${reference}/${token}`));
    check("the customer's invoice now says payment confirmed", html.includes("Payment confirmed"));
    r = await owner.post(`/admin/orders/${oid}/action`, { _csrf: ocsrf, action: "shipped" });
    check("owner marks it shipped", db.prepare("SELECT status FROM orders WHERE id = ?").get(oid).status === "shipped");
    r = await owner.post(`/admin/orders/${oid}/action`, { _csrf: ocsrf, action: "delivered" });
    check("owner marks it delivered", db.prepare("SELECT status FROM orders WHERE id = ?").get(oid).status === "delivered");
    check("delivered orders keep the stock taken", stockOf(loafer.id) === 3);

    console.log("Stock safety");
    const b2 = browser(base);
    let c2 = await b2.token("/product/" + belt.slug);
    await b2.post("/cart/add", { _csrf: c2, product_id: belt.id, qty: "2" });
    c2 = await b2.token("/checkout");
    const o2 = { _csrf: c2, name: "Bayo", phone: "08031112222", address: "5 Allen Avenue", city: "Lagos" };
    r = await b2.post("/checkout", o2);
    const ref2 = (r.headers.get("location") || "").split("/")[2];
    check("second order reserves the last belts", stockOf(belt.id) === 0);
    const b3 = browser(base);
    db.prepare("UPDATE products SET stock = 0 WHERE id = ?").run(belt.id);
    await b3.post("/cart/add", { _csrf: await b3.token("/product/" + belt.slug), product_id: belt.id, qty: "1" });
    check("a sold-out product cannot be added", !("bf_cart" in b3.jar));
    ({ html } = await b3.page("/belts"));
    check("sold-out product shows 'Sold out'", html.includes("Sold out"));
    db.prepare("UPDATE products SET stock = 0 WHERE id = ?").run(belt.id);

    const o2row = db.prepare("SELECT id FROM orders WHERE reference = ?").get(ref2);
    r = await owner.post(`/admin/orders/${o2row.id}/action`, { _csrf: ocsrf, action: "cancel" });
    check("cancelling an order puts the stock back", db.prepare("SELECT status FROM orders WHERE id = ?").get(o2row.id).status === "cancelled" && stockOf(belt.id) === 2);
    r = await owner.post(`/admin/orders/${o2row.id}/action`, { _csrf: ocsrf, action: "cancel" });
    check("cancelling twice does not add stock twice", stockOf(belt.id) === 2 && r.status === 400);

    // unpaid orders expire and give the stock back
    const b4 = browser(base);
    await b4.post("/cart/add", { _csrf: await b4.token("/product/" + belt.slug), product_id: belt.id, qty: "1" });
    r = await b4.post("/checkout", { _csrf: await b4.token("/checkout"), name: "Chi", phone: "07055550000", address: "9 Ring Road", city: "Ibadan", remember: "1" });
    const ref4 = (r.headers.get("location") || "").split("/")[2];
    check("'remember me' saves details on this device", "bf_cust" in b4.jar);
    check("stock was reserved for the unpaid order", stockOf(belt.id) === 1);
    db.prepare("UPDATE orders SET expires_at = '2020-01-01T00:00:00.000Z' WHERE reference = ?").run(ref4);
    await owner.page("/admin/orders");
    check("overdue unpaid orders expire", db.prepare("SELECT status FROM orders WHERE reference = ?").get(ref4).status === "expired");
    check("expired orders give their stock back", stockOf(belt.id) === 2);
    const o4 = db.prepare("SELECT id FROM orders WHERE reference = ?").get(ref4);
    r = await owner.post(`/admin/orders/${o4.id}/action`, { _csrf: ocsrf, action: "reopen" });
    check("the owner can reopen an expired order", r.status === 302 && db.prepare("SELECT status FROM orders WHERE id = ?").get(o4.id).status === "awaiting_payment" && stockOf(belt.id) === 1);

    // too many open orders from one phone
    db.prepare("UPDATE products SET stock = 10 WHERE id = ?").run(loafer.id);
    const b5 = browser(base);
    let last = 0;
    for (let i = 0; i < 4; i++) {
        await b5.post("/cart/add", { _csrf: await b5.token("/product/" + loafer.slug), product_id: loafer.id, size: "40", qty: "1" });
        last = (await b5.post("/checkout", { _csrf: await b5.token("/checkout"), name: "Spam", phone: "08123456789", address: "1 Test Road", city: "Abuja" })).status;
    }
    check("one phone cannot hold unlimited unpaid orders", last === 400);

    console.log("Settings, customers");
    ({ r, html } = await owner.page("/admin/settings"));
    check("settings page opens with the saved bank", html.includes("Test Bank"));
    r = await owner.post("/admin/settings", { _csrf: ocsrf, bank_name: "X", account_name: "Y", account_number: "123", deadline_hours: "24", delivery_fee: "0" });
    check("a bad account number is refused", r.status === 400);
    r = await owner.post("/admin/settings", { _csrf: ocsrf, bank_name: "Test Bank", account_name: "Builtyful Ltd", account_number: "0123456789", instagram: "https://www.instagram.com/builtyful_test/", whatsapp: "08099999999", deadline_hours: "48", delivery_fee: "3000" });
    check("settings save, and an Instagram link is cleaned to the name", r.status === 302 && db.prepare("SELECT value FROM settings WHERE key = 'instagram'").get().value === "builtyful_test");
    r = await owner.go("/admin/customers.csv");
    const csv = await r.text();
    check("customer list downloads as CSV", (r.headers.get("content-type") || "").includes("text/csv") && csv.includes("Ada Obi") && csv.includes('"yes"'));
    check("customers who did not tick the box are marked 'no'", /Bayo[^\r\n]*"no"/.test(csv));
    check("customer list is closed to visitors", (await stranger.go("/admin/customers.csv")).status === 302);

    console.log("Admin product form");
    ({ html } = await owner.page("/admin/products/new"));
    check("product form has sizes and long description", html.includes('name="sizes"') && html.includes('name="details"'));

    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
