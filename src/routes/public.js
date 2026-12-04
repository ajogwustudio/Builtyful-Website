// Pages visitors see
const express = require("express");
const db = require("../db");
const { renderBody } = require("../text");

const router = express.Router();

// The four shop categories. `soon` adds the "More styles soon" card (as in the Figma Shoes page).
const CATEGORIES = {
    shoes:   { key: "shoes",   title: "Shoes",   css: "shoes",   soon: true,  intro: "Loafers made to be seen coming." },
    sandals: { key: "sandals", title: "Sandals", css: "sandals", soon: false, intro: "Black leather, buckled down. Easy all day." },
    belts:   { key: "belts",   title: "Belts",   css: "belts",   soon: false, intro: "Gold buckle or matte black. Holds the line." },
    bags:    { key: "bags",    title: "Bags",    css: "bags",    soon: false, intro: "Briefcases and pouches for the work day." },
};

router.get("/", (req, res) => res.render("pages/home"));

Object.values(CATEGORIES).forEach((cat) => {
    router.get("/" + cat.key, (req, res) => {
        const products = db.prepare(
            "SELECT * FROM products WHERE category = ? AND published = 1 ORDER BY sort_order, id"
        ).all(cat.key);
        res.render("pages/category", { cat, products });
    });
});

router.get("/journal", (req, res) => {
    const posts = db.prepare(
        "SELECT * FROM posts WHERE published = 1 ORDER BY published_at DESC, id DESC"
    ).all();
    res.render("pages/journal", { posts });
});

router.get("/journal/:slug", (req, res, next) => {
    const post = db.prepare("SELECT * FROM posts WHERE slug = ? AND published = 1").get(req.params.slug);
    if (!post) return next();
    res.render("pages/post", { post, bodyHtml: renderBody(post.body) });
});

["our-story", "press", "care-guide", "shipping", "privacy", "terms", "contact"].forEach((slug) => {
    router.get("/" + slug, (req, res) => res.render("pages/" + slug));
});

module.exports = { router, CATEGORIES };
