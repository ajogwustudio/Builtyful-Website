// Small text helpers

function slugify(text) {
    const s = String(text || "")
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60);
    return s || "item";
}

// Returns a slug that is not used yet in `table` (ignores the row `exceptId`)
function uniqueSlug(db, table, text, exceptId) {
    const base = slugify(text);
    let slug = base;
    let n = 2;
    const stmt = db.prepare(`SELECT id FROM ${table} WHERE slug = ?`);
    for (;;) {
        const row = stmt.get(slug);
        if (!row || row.id === exceptId) return slug;
        slug = `${base}-${n++}`;
    }
}

function escapeHtml(s) {
    return String(s)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

// Turns the owner's plain text into the same markup as the Our story page.
//   - a blank line starts a new paragraph
//   - a line starting with "## " is a heading
// Everything is escaped, so nobody can sneak HTML or scripts into a post.
function renderBody(text) {
    const blocks = String(text || "").replace(/\r\n?/g, "\n").split(/\n{2,}/);
    const sections = [];
    let current = null;
    const open = (heading) => {
        current = { heading, paras: [] };
        sections.push(current);
    };

    for (const raw of blocks) {
        const block = raw.trim();
        if (!block) continue;
        const lines = block.split("\n");
        let i = 0;
        while (i < lines.length && /^##\s+/.test(lines[i])) {
            open(lines[i].replace(/^##\s+/, "").trim());
            i++;
        }
        const rest = lines.slice(i).join(" ").replace(/\s+/g, " ").trim();
        if (rest) {
            if (!current) open("");
            current.paras.push(rest);
        }
    }

    return sections
        .map((s) => {
            const h = s.heading ? `                    <h2>${escapeHtml(s.heading)}</h2>\n` : "";
            const p = s.paras.map((x) => `                    <p>${escapeHtml(x)}</p>\n`).join("");
            return `                <div class="article-section">\n${h}${p}                </div>\n`;
        })
        .join("");
}

function naira(n) {
    return "\u20a6" + Number(n || 0).toLocaleString("en-NG");
}

// Shows a database or ISO time in Nigerian time, like "2 Dec 2026, 14:30"
function formatDate(value) {
    if (!value) return "";
    let s = String(value);
    if (!s.includes("T")) s = s.replace(" ", "T") + "Z";
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleString("en-GB", {
        timeZone: "Africa/Lagos", day: "numeric", month: "short", year: "numeric",
        hour: "2-digit", minute: "2-digit", hour12: false,
    });
}

// "0801 234 5678", "+234 801 234 5678" and "8012345678" all become "2348012345678".
// Returns "" when the number cannot be a real phone number.
function normalizePhone(raw) {
    let d = String(raw || "").replace(/\D/g, "");
    if (d.startsWith("00")) d = d.slice(2);
    if (d.startsWith("234")) { /* already international */ }
    else if (d.length === 11 && d.startsWith("0")) d = "234" + d.slice(1);
    else if (d.length === 10) d = "234" + d;
    return d.length >= 11 && d.length <= 15 ? d : "";
}

// Two phone numbers are "the same" when their last 10 digits match
function phoneKey(phone) {
    return String(phone || "").replace(/\D/g, "").slice(-10);
}

function waLink(phone, text) {
    const d = String(phone || "").replace(/\D/g, "");
    return d ? `https://wa.me/${d}?text=${encodeURIComponent(text || "")}` : "";
}

module.exports = { slugify, uniqueSlug, escapeHtml, renderBody, naira, formatDate, normalizePhone, phoneKey, waLink };
