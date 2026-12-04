// Shop settings the owner edits in the admin (bank details, delivery fee, WhatsApp)
const db = require("./db");

const DEFAULTS = {
    bank_name: "",
    account_name: "",
    account_number: "",
    whatsapp: "",
    instagram: "",
    deadline_hours: "24",
    delivery_fee: "0",
};

function getSettings() {
    const out = { ...DEFAULTS };
    for (const row of db.prepare("SELECT key, value FROM settings").all()) {
        if (row.key in DEFAULTS) out[row.key] = row.value;
    }
    return out;
}

function saveSettings(values) {
    const stmt = db.prepare(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    );
    for (const key of Object.keys(DEFAULTS)) {
        if (key in values) stmt.run(key, String(values[key]));
    }
}

// Checkout stays closed until the owner has saved real bank details
function paymentReady(s) {
    return !!(s.bank_name && s.account_name && /^\d{10}$/.test(s.account_number));
}

module.exports = { getSettings, saveSettings, paymentReady, DEFAULTS };
