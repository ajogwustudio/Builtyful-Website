// Fills an empty database with the products and journal posts from the Figma design.
// Prices and stock start at 0, and the photos point at the files in public/pictures.
//   npm run seed
const db = require("../src/db");
const { uniqueSlug } = require("../src/text");

const products = [
    ["shoes", "Jeweled Loafer", "Gold at the buckle. Lug sole.", "jeweled-loafer.png", "Black jeweled loafer with a gold buckle and lug sole", "lower"],

    ["sandals", "Buckle Sandal", "Soft straps. Firm sole.", "buckle-sandal.png", "Black leather buckle sandal with a thick sole", "center"],
    ["sandals", "Street Strap", "Made for walking all day.", "street-strap.png", "Black leather strap sandals worn outdoors", "bottom"],
    ["sandals", "Brown Slide", "Easy on, easy off.", "brown-slide.png", "Brown leather slide sandal worn with jeans", "center"],

    ["belts", "Matte Auto Belt", "One slide. Perfect fit.", "matte-auto-belt.png", "Black leather belt with a matte automatic buckle", "center"],
    ["belts", "Brown Classic Belt", "Silver buckle, rich leather.", "brown-classic-belt.png", "Brown leather belt with a silver buckle", "center"],
    ["belts", "Gold Buckle Belt", "Gold that catches the eye.", "gold-buckle-belt.png", "Black leather belt with a gold buckle", "center"],
    ["belts", "Black Plain Belt", "Plain. Strong. Ready.", "black-plain-belt.png", "Plain black leather belt", "center"],

    ["bags", "Black Briefcase", "Room for the work day.", "black-briefcase.png", "Black leather briefcase", "center"],
    ["bags", "Laptop Bag", "Laptop, charger, ambition.", "laptop-bag.png", "Brown leather laptop bag on a wooden desk", "center"],
    ["bags", "Black Pouch", "Small. Holds the essentials.", "black-pouch.png", "Black leather pouch", "center"],
    ["bags", "Crossbody Bag", "Hands free. Phone close.", "crossbody-bag.png", "Black crossbody bag with a phone in the front pocket", "center"],
];

const posts = [
    ["Style", "The belt that holds the whole look", "Why the right buckle changes everything you wear.", "journal-belt.png", "Brown leather belt with a silver buckle laid on jeans"],
    ["Work", "Carry the work: picking a laptop bag", "What to look for in a bag that goes to the office and back.", "journal-laptop-bag.png", "Brown leather laptop bag on a wooden desk"],
    ["Details", "Small bag, big day", "The pouch that keeps your essentials close.", "journal-pouch.png", "Hand holding a black leather pouch with a wrist strap"],
];

const hasProducts = db.prepare("SELECT COUNT(*) n FROM products").get().n > 0;
const hasPosts = db.prepare("SELECT COUNT(*) n FROM posts").get().n > 0;

if (!hasProducts) {
    const insert = db.prepare(`
        INSERT INTO products (category, name, slug, description, price, stock, image, image_alt, image_focus, sort_order, published)
        VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?, ?, 1)
    `);
    products.forEach((p, i) => {
        insert.run(p[0], p[1], uniqueSlug(db, "products", p[1]), p[2], "/pictures/" + p[3], p[4], p[5], (i + 1) * 10);
    });
    console.log(`Added ${products.length} products.`);
} else {
    console.log("Products already exist, so none were added.");
}

if (!hasPosts) {
    const insert = db.prepare(`
        INSERT INTO posts (slug, tag, title, excerpt, body, cover_image, cover_alt, published, published_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, datetime('now', ?))
    `);
    posts.forEach((p, i) => {
        insert.run(uniqueSlug(db, "posts", p[1]), p[0], p[1], p[2], p[2], "/pictures/" + p[3], p[4], `-${i} minutes`);
    });
    console.log(`Added ${posts.length} journal posts (the owner can write the full text in the admin).`);
} else {
    console.log("Posts already exist, so none were added.");
}
