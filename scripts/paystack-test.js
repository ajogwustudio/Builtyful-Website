// Checks the Paystack payment flow against a pretend Paystack server. Part of `npm test`.
// No real money, keys or network are used.
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

const SECRET = "sk_test_fakekey123";
const WHSEC = "whsec_faketest";
const payments = {}; // what the pretend Paystack knows

function startFakePaystack() {
    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            let body = "";
            req.on("data", (c) => (body += c));
            req.on("end", () => {
                const send = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
                if (req.headers.authorization !== `Bearer ${SECRET}`) return send(401, { status: false, message: "Invalid key" });
                if (req.method === "POST" && req.url === "/transaction/initialize") {
                    const b = JSON.parse(body);
                    payments[b.reference] = { amount: b.amount, email: b.email, currency: b.currency, callback: b.callback_url, status: "pending", override: null };
                    return send(200, { status: true, data: { authorization_url: `http://127.0.0.1:${server.address().port}/pay/${b.reference}`, access_code: "ac_x", reference: b.reference } });
                }
                const m = /^\/transaction\/verify\/(.+)$/.exec(req.url);
                if (req.method === "GET" && m) {
                    const p = payments[decodeURIComponent(m[1])];
                    if (!p) return send(404, { status: false, message: "Transaction reference not found" });
                    return send(200, { status: true, data: { status: p.status, amount: p.override ?? p.amount, currency: "NGN", reference: decodeURIComponent(m[1]) } });
                }
                send(404, { status: false, message: "no" });
            });
        });
        server.listen(0, "127.0.0.1", () => resolve(server));
    });
}

let passed = 0, failed = 0;
function check(name, ok, extra) {
    if (ok) { passed++; console.log("  PASS  " + name); }
    else { failed++; console.log("  FAIL  " + name + (extra ? "  -> " + extra : "")); }
}

function browser(base) {
    const jar = {};
    const cookieHeader = () => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
    const go = async (p, o = {}) => {
        const res = await fetch(base + p, { redirect: "manual", ...o, headers: { cookie: cookieHeader(), ...(o.headers || {}) } });
        for (const c of res.headers.getSetCookie()) {
            const [pair, ...attrs] = c.split(";");
            const i = pair.indexOf("=");
            const name = pair.slice(0, i).trim(), val = pair.slice(i + 1).trim();
            if (/max-age=0|expires=thu, 01 jan 1970/i.test(attrs.join(";")) || val === "") delete jar[name]; else jar[name] = val;
        }
        return res;
    };
    const page = async (p) => { const r = await go(p); return { r, html: await r.text() }; };
    const token = async (p) => (/name="_csrf" value="([a-f0-9]+)"/.exec((await page(p)).html) || [])[1];
    const post = (p, fields) => go(p, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() });
    return { go, page, post, token, jar };
}

async function main() {
    const fake = await startFakePaystack();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "builtyful-ps-"));
    process.env.DB_PATH = path.join(tmp, "test.db");
    process.env.UPLOADS_DIR = path.join(tmp, "uploads");
    process.env.NODE_ENV = "development";
    process.env.MAIL_TRANSPORT = "json";
    process.env.NOTIFY_EMAIL = "owner@example.com";
    process.env.SITE_URL = "https://builtyful.example";
    process.env.PAYSTACK_SECRET_KEY = SECRET;
    process.env.PAYSTACK_WEBHOOK_SECRET = WHSEC;
    process.env.PAYSTACK_API_BASE = `http://127.0.0.1:${fake.address().port}`;
    delete process.env.GA_MEASUREMENT_ID;

    execFileSync("node", ["--disable-warning=ExperimentalWarning", path.join(__dirname, "seed.js")], { env: process.env, stdio: "ignore" });
    const db = require("../src/db");
    const { hashPassword } = require("../src/auth");
    const mailer = require("../src/mailer");
    const app = require("../server");
    const server = app.listen(0);
    const base = "http://127.0.0.1:" + server.address().port;
    const wait = (ms = 120) => new Promise((r) => setTimeout(r, ms));

    db.prepare("UPDATE products SET price = 10000, stock = 20 WHERE name = 'Jeweled Loafer'").run();
    db.prepare("INSERT INTO settings (key, value) VALUES ('bank_name','Test Bank'),('account_name','Builtyful Ltd'),('account_number','0123456789'),('delivery_fee','0'),('deadline_hours','24')").run();
    const loafer = db.prepare("SELECT * FROM products WHERE name = 'Jeweled Loafer'").get();
    const stockOf = () => db.prepare("SELECT stock FROM products WHERE id = ?").get(loafer.id).stock;
    let phoneN = 8010000000;

    // places an order and returns its references
    async function placeOrder(opts = {}) {
        const b = browser(base);
        await b.post("/cart/add", { _csrf: await b.token("/product/" + loafer.slug), product_id: loafer.id, qty: String(opts.qty || 1) });
        const r = await b.post("/checkout", {
            _csrf: await b.token("/checkout"), name: "Test Buyer", phone: "0" + (phoneN++), email: opts.email === undefined ? "buyer@example.com" : opts.email,
            address: "1 Test Road", city: "Abuja",
        });
        const [, , reference, token] = (r.headers.get("location") || "").split("?")[0].split("/");
        const order = db.prepare("SELECT * FROM orders WHERE reference = ?").get(reference);
        return { b, reference, token, base: `/order/${reference}/${token}`, order };
    }
    const row = (ref) => db.prepare("SELECT * FROM orders WHERE reference = ?").get(ref);
    async function startPayment(o, email) {
        const csrf = await o.b.token(o.base);
        const r = await o.b.post(o.base + "/pay-online", { _csrf: csrf, ...(email ? { email } : {}) });
        return { r, html: await r.text(), ref: row(o.reference).paystack_ref };
    }
    const hex = (key, data) => crypto.createHmac("sha512", key).update(data).digest("hex");
    const eventBody = (reference, extra = {}) => Buffer.from(JSON.stringify({ event: "charge.success", data: { reference, status: "success", amount: payments[reference] ? payments[reference].amount : 0, currency: "NGN", ...extra } }));
    const sendWebhook = (body, headers) => fetch(base + "/webhooks/paystack", { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
    const modernHeader = (body, t = Math.floor(Date.now() / 1000), key = WHSEC) => `t=${t},v1=k1:${hex(key, Buffer.concat([Buffer.from(t + "."), body]))}`;

    console.log("Starting a payment");
    const a = await placeOrder();
    let { html } = await a.b.page(a.base);
    check("invoice offers 'Pay now' when Paystack is set up", html.includes("Pay") && html.includes("now</button>") && html.includes("Or pay by bank transfer"));
    check("bank transfer is still offered as the other option", html.includes("0123456789"));
    check("no email needed when the order already has one", !html.includes('name="email"'));

    let csrf = await a.b.token(a.base);
    let r = await a.b.post(a.base + "/pay-online", {});
    check("starting a payment without the security token is blocked", r.status === 403);
    let s = await startPayment(a);
    check("Paystack is sent the order total in kobo (₦10,000 = 1,000,000)", payments[s.ref] && payments[s.ref].amount === 1000000, JSON.stringify(payments[s.ref]));
    check("the payment goes to our saved email and a unique reference", payments[s.ref].email === "buyer@example.com" && s.ref.startsWith(a.reference + "-"));
    check("customer gets a page that moves them to Paystack", s.r.status === 200 && s.html.includes(`/pay/${s.ref}`) && /<meta http-equiv="refresh"/.test(s.html));
    check("the return address points back at this order", payments[s.ref].callback === `https://builtyful.example/order/${a.reference}/${a.token}/verify`);

    const noEmail = await placeOrder({ email: "" });
    ({ html } = await noEmail.b.page(noEmail.base));
    check("an order with no email asks for one before paying online", html.includes('name="email"'));
    s = await startPayment(noEmail, "");
    check("paying online without an email is refused", s.r.status === 400 && s.html.includes("enter your email"));
    s = await startPayment(noEmail, "late@example.com");
    check("an email typed on the invoice is saved and used", s.r.status === 200 && row(noEmail.reference).email === "late@example.com");

    console.log("Coming back from Paystack");
    const ref1 = row(a.reference).paystack_ref;
    r = await a.b.go(a.base + "/verify?reference=SOMETHING-ELSE");
    check("a return with a different reference does nothing", r.status === 302 && row(a.reference).status === "awaiting_payment");
    payments[ref1].status = "abandoned";
    r = await a.b.go(a.base + `/verify?reference=${ref1}`);
    check("a payment that was not completed leaves the order unpaid", r.status === 302 && r.headers.get("location").includes("pay=failed") && row(a.reference).status === "awaiting_payment");
    check("the invoice explains it was not charged", (await a.b.page(a.base + "?pay=failed")).html.includes("not been charged"));
    r = await a.b.go(a.base + `/verify?reference=${ref1}&status=success`);
    check("a 'success' written into the address is ignored", row(a.reference).status === "awaiting_payment");

    s = await startPayment(a);
    check("a second attempt gets a new reference", s.ref !== ref1);
    payments[s.ref].status = "success";
    const stockBefore = stockOf();
    r = await a.b.go(a.base + `/verify?trxref=${s.ref}&reference=${s.ref}`);
    await wait();
    const paid = row(a.reference);
    check("a confirmed payment marks the order paid", paid.status === "paid" && paid.paid_via === "paystack" && paid.paystack_ref === s.ref, paid.status);
    check("stock stays taken (it was reserved when the order was placed)", stockOf() === stockBefore);
    check("the customer's invoice says payment confirmed", (await a.b.page(a.base)).html.includes("online payment went through"));
    check("the customer got a receipt email", mailer.sent.filter((m) => m.subject === `Payment received for ${a.reference}`).length === 1);
    check("the owner was told", mailer.sent.some((m) => m.subject.includes("Paid online") && m.subject.includes(a.reference)));
    await a.b.go(a.base + `/verify?reference=${s.ref}`);
    await wait();
    check("coming back twice does not send a second receipt", mailer.sent.filter((m) => m.subject === `Payment received for ${a.reference}`).length === 1);

    console.log("Webhook (backup when the customer closes the page)");
    const w1 = await placeOrder();
    const sw1 = await startPayment(w1);
    payments[sw1.ref].status = "success";
    let body = eventBody(sw1.ref);
    r = await sendWebhook(body, {});
    check("a webhook with no signature is rejected", r.status === 401 && row(w1.reference).status === "awaiting_payment");
    r = await sendWebhook(body, { "x-paystack-signature": "0".repeat(128) });
    check("a webhook with a wrong signature is rejected", r.status === 401);
    r = await sendWebhook(body, { "x-paystack-signature": hex("sk_test_wrong", body) });
    check("a webhook signed with the wrong key is rejected", r.status === 401);
    r = await sendWebhook(body, { "x-paystack-signature": hex(SECRET, body) });
    await wait();
    check("a correctly signed webhook (older format) marks the order paid", r.status === 200 && row(w1.reference).status === "paid");
    r = await sendWebhook(body, { "x-paystack-signature": hex(SECRET, body) });
    await wait();
    check("the same webhook arriving twice changes nothing", r.status === 200 && mailer.sent.filter((m) => m.subject === `Payment received for ${w1.reference}`).length === 1);

    const w2 = await placeOrder();
    const sw2 = await startPayment(w2);
    payments[sw2.ref].status = "success";
    body = eventBody(sw2.ref);
    r = await sendWebhook(body, { "paystack-signature": modernHeader(body) });
    await wait();
    check("a correctly signed webhook (current format) marks the order paid", r.status === 200 && row(w2.reference).status === "paid");

    const w3 = await placeOrder();
    const sw3 = await startPayment(w3);
    payments[sw3.ref].status = "success";
    body = eventBody(sw3.ref);
    r = await sendWebhook(body, { "paystack-signature": modernHeader(body, Math.floor(Date.now() / 1000) - 3600) });
    check("an old (replayed) webhook is rejected", r.status === 401 && row(w3.reference).status === "awaiting_payment");
    r = await sendWebhook(eventBody(sw3.ref, { amount: 1 }), { "paystack-signature": modernHeader(body) });
    check("a webhook whose body was changed is rejected", r.status === 401);
    body = eventBody("UNKNOWN-REF");
    r = await sendWebhook(body, { "x-paystack-signature": hex(SECRET, body) });
    check("a valid webhook for an unknown payment is accepted and ignored", r.status === 200);
    body = Buffer.from(JSON.stringify({ event: "charge.success", data: { reference: sw3.ref, status: "failed", amount: payments[sw3.ref].amount, currency: "NGN" } }));
    r = await sendWebhook(body, { "x-paystack-signature": hex(SECRET, body) });
    check("a webhook saying the payment failed does not mark it paid", row(w3.reference).status === "awaiting_payment");

    console.log("Odd cases");
    const m1 = await placeOrder();
    const sm1 = await startPayment(m1);
    payments[sm1.ref].status = "success";
    payments[sm1.ref].override = 500000; // customer paid less than the order total
    await m1.b.go(m1.base + `/verify?reference=${sm1.ref}`);
    await wait();
    const mrow = row(m1.reference);
    check("a payment for the wrong amount is NOT marked paid", mrow.status === "payment_reported" && /PAID ONLINE/.test(mrow.admin_note), mrow.status);
    check("the owner is warned about it", mailer.sent.some((m) => m.subject.includes("Check this payment") && m.subject.includes(m1.reference)));

    const e1 = await placeOrder({ qty: 2 });
    const se1 = await startPayment(e1);
    const stockHeld = stockOf();
    db.prepare("UPDATE orders SET expires_at = '2020-01-01T00:00:00.000Z' WHERE reference = ?").run(e1.reference);
    await e1.b.go(e1.base); // opening the invoice expires it
    check("an unpaid order expires and gives its stock back", row(e1.reference).status === "expired" && stockOf() === stockHeld + 2);
    payments[se1.ref].status = "success";
    await e1.b.go(e1.base + `/verify?reference=${se1.ref}`);
    await wait();
    check("a customer who pays just after the deadline still gets their order", row(e1.reference).status === "paid" && stockOf() === stockHeld);

    const e2 = await placeOrder({ qty: 2 });
    const se2 = await startPayment(e2);
    db.prepare("UPDATE orders SET expires_at = '2020-01-01T00:00:00.000Z' WHERE reference = ?").run(e2.reference);
    await e2.b.go(e2.base);
    db.prepare("UPDATE products SET stock = 0 WHERE id = ?").run(loafer.id);
    payments[se2.ref].status = "success";
    await e2.b.go(e2.base + `/verify?reference=${se2.ref}`);
    await wait();
    const e2row = row(e2.reference);
    check("late payment with no stock left goes to the owner to sort out", e2row.status === "payment_reported" && /stock has run out/.test(e2row.admin_note), e2row.status);
    check("nothing was half-reserved", stockOf() === 0);
    db.prepare("UPDATE products SET stock = 20 WHERE id = ?").run(loafer.id);

    console.log("Owner admin");
    db.prepare("INSERT INTO users (email, password_hash) VALUES (?, ?)").run("owner@example.com", hashPassword("a long enough password"));
    const owner = browser(base);
    await owner.post("/admin/login", { email: "owner@example.com", password: "a long enough password" });
    const c1 = await placeOrder();
    const sc1 = await startPayment(c1);
    payments[sc1.ref].status = "success"; // the customer paid but never came back, and the webhook did not arrive
    ({ html } = await owner.page("/admin/orders/" + c1.order.id));
    check("admin order page offers 'Check payment on Paystack'", html.includes("Check payment on Paystack"));
    const ocsrf = (/name="_csrf" value="([a-f0-9]+)"/.exec(html) || [])[1];
    r = await owner.post(`/admin/orders/${c1.order.id}/action`, { _csrf: ocsrf, action: "check_paystack" });
    await wait();
    check("the owner's check marks it paid", r.status === 302 && row(c1.reference).status === "paid" && row(c1.reference).paid_via === "paystack");
    ({ html } = await owner.page("/admin/orders/" + c1.order.id));
    check("admin shows it was paid online with the reference", html.includes("online with Paystack") && html.includes(sc1.ref));
    const c2 = await placeOrder();
    const sc2 = await startPayment(c2);
    r = await owner.post(`/admin/orders/${c2.order.id}/action`, { _csrf: ocsrf, action: "check_paystack" });
    check("checking a payment that is still pending says so", r.status === 400 && (await r.text()).includes("not finished"));
    ({ html } = await owner.page("/admin/orders/" + m1.order.id));
    check("admin shows a 'needs your attention' warning for odd payments", html.includes("Needs your attention"));
    r = await owner.post(`/admin/orders/${m1.order.id}/action`, { _csrf: ocsrf, action: "paid" });
    check("the owner can still mark an odd payment paid by hand", r.status === 302 && row(m1.reference).status === "paid");

    console.log("Money safety");
    const ids = db.prepare("SELECT COUNT(*) n FROM orders WHERE status = 'paid' AND paid_via = 'paystack'").get().n;
    check("only confirmed payments became paid orders", ids >= 5);
    check("the secret key is not in any page", !(await a.b.page(a.base)).html.includes(SECRET) && !(await owner.page("/admin/orders")).html.includes(SECRET));

    server.close(); fake.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
