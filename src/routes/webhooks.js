// Messages that Paystack sends to the site by itself (for example when a customer pays and then closes the page)
const express = require("express");
const db = require("../db");
const paystack = require("../paystack");
const { settle } = require("../payments");

const router = express.Router();

// The raw body is needed to check the signature, so this route reads it untouched
router.post("/webhooks/paystack", express.raw({ type: "*/*", limit: "200kb" }), async (req, res) => {
    if (!paystack.verifyWebhook(req.body, req.headers)) return res.status(401).type("text").send("Invalid signature");

    let event;
    try {
        event = JSON.parse(req.body.toString("utf8"));
    } catch {
        return res.status(400).type("text").send("Bad request");
    }

    try {
        if (event && event.event === "charge.success" && event.data && event.data.reference) {
            const order = db.prepare("SELECT * FROM orders WHERE paystack_ref = ?").get(String(event.data.reference));
            if (order) await settle(order, event.data);
        }
    } catch (e) {
        console.error("Paystack webhook problem:", e.message);
        return res.sendStatus(500); // Paystack will try again later
    }
    res.sendStatus(200);
});

module.exports = router;
