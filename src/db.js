// SQLite database: one file, no separate database server to run.
// Uses the database that is built into Node.js 22, so nothing extra to install.
const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const config = require("./config");

fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });

const db = new DatabaseSync(config.dbPath);
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");

db.exec(`
CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    csrf       TEXT NOT NULL,
    expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS products (
    id          INTEGER PRIMARY KEY,
    category    TEXT NOT NULL,
    name        TEXT NOT NULL,
    slug        TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    price       INTEGER NOT NULL DEFAULT 0,      -- whole naira
    stock       INTEGER NOT NULL DEFAULT 0,
    image       TEXT NOT NULL DEFAULT '',        -- URL path, e.g. /uploads/abc.webp
    image_alt   TEXT NOT NULL DEFAULT '',
    image_focus TEXT NOT NULL DEFAULT 'center',
    sort_order  INTEGER NOT NULL DEFAULT 100,
    published   INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_products_category
    ON products (category, published, sort_order);

CREATE TABLE IF NOT EXISTS posts (
    id           INTEGER PRIMARY KEY,
    slug         TEXT NOT NULL UNIQUE,
    tag          TEXT NOT NULL DEFAULT '',
    title        TEXT NOT NULL,
    excerpt      TEXT NOT NULL DEFAULT '',
    body         TEXT NOT NULL DEFAULT '',
    cover_image  TEXT NOT NULL DEFAULT '',
    cover_alt    TEXT NOT NULL DEFAULT '',
    published    INTEGER NOT NULL DEFAULT 0,
    published_at TEXT,
    created_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_posts_published ON posts (published, published_at);

-- Orders: no customer accounts. A customer is just the details they type at checkout.
CREATE TABLE IF NOT EXISTS orders (
    id           INTEGER PRIMARY KEY,
    reference    TEXT NOT NULL UNIQUE,            -- what the customer puts in the bank transfer, e.g. BF-7K3Q9X
    token        TEXT NOT NULL,                   -- secret part of the invoice link
    status       TEXT NOT NULL DEFAULT 'awaiting_payment',
    name         TEXT NOT NULL,
    phone        TEXT NOT NULL,                   -- digits only, e.g. 2348012345678
    email        TEXT NOT NULL DEFAULT '',
    address      TEXT NOT NULL,
    city         TEXT NOT NULL,
    notes        TEXT NOT NULL DEFAULT '',
    marketing    INTEGER NOT NULL DEFAULT 0,      -- 1 only if the customer ticked the box
    subtotal     INTEGER NOT NULL,
    delivery_fee INTEGER NOT NULL DEFAULT 0,
    total        INTEGER NOT NULL,
    payer_name   TEXT NOT NULL DEFAULT '',
    payer_note   TEXT NOT NULL DEFAULT '',
    admin_note   TEXT NOT NULL DEFAULT '',
    created_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at   TEXT NOT NULL,
    reported_at  TEXT,
    paid_at      TEXT,
    shipped_at   TEXT,
    delivered_at TEXT,
    cancelled_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders (status, created_at);
CREATE INDEX IF NOT EXISTS idx_orders_phone ON orders (phone);

CREATE TABLE IF NOT EXISTS order_items (
    id         INTEGER PRIMARY KEY,
    order_id   INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    product_id INTEGER,                           -- no foreign key: deleting a product must not break old orders
    name       TEXT NOT NULL,
    size       TEXT NOT NULL DEFAULT '',
    price      INTEGER NOT NULL,
    qty        INTEGER NOT NULL,
    image      TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items (order_id);

CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL DEFAULT ''
);
`);

// Adds a column to a table that was created by an earlier version of the site
function addColumn(table, name, definition) {
    const have = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    if (!have.includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
}
addColumn("products", "sizes", "TEXT NOT NULL DEFAULT ''");   // e.g. "40, 41, 42"
addColumn("products", "details", "TEXT NOT NULL DEFAULT ''"); // longer text for the product page

addColumn("orders", "paid_via", "TEXT NOT NULL DEFAULT ''");      // 'transfer' or 'paystack'
addColumn("orders", "paystack_ref", "TEXT NOT NULL DEFAULT ''");  // reference of the latest online payment attempt
db.exec("CREATE INDEX IF NOT EXISTS idx_orders_paystack ON orders (paystack_ref)");

// Runs fn() as one all-or-nothing step
db.tx = function tx(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
        const result = fn();
        db.exec("COMMIT");
        return result;
    } catch (e) {
        try { db.exec("ROLLBACK"); } catch { /* already rolled back */ }
        throw e;
    }
};

module.exports = db;
