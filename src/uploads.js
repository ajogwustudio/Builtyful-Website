// Photo uploads. Every upload is checked and re-saved as a clean WebP file,
// so a disguised file (a script renamed to .png, for example) cannot get through.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const multer = require("multer");
const sharp = require("sharp");
const config = require("./config");

fs.mkdirSync(config.uploadsDir, { recursive: true });

const MAX_BYTES = 5 * 1024 * 1024; // 5 MB
const ALLOWED = new Set(["jpeg", "png", "webp"]);

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_BYTES, files: 1 },
});

// Returns the public URL path, e.g. "/uploads/3f9a....webp". Throws UploadError if the file is not a usable photo.
class UploadError extends Error {}

// options: { maxSide: longest side kept (px), minWidth, minHeight: smallest accepted size (px) }
async function saveImage(buffer, { maxSide = 1600, minWidth = 0, minHeight = 0 } = {}) {
    let meta;
    try {
        meta = await sharp(buffer).metadata();
    } catch {
        throw new UploadError("That file is not a photo. Use a JPG, PNG or WebP image.");
    }
    if (!ALLOWED.has(meta.format)) {
        throw new UploadError("Use a JPG, PNG or WebP photo.");
    }
    // sharp reports the stored size; phone photos can be turned by their orientation tag
    const turned = meta.orientation && meta.orientation >= 5;
    const w = turned ? meta.height : meta.width;
    const h = turned ? meta.width : meta.height;
    if (w < minWidth || h < minHeight) {
        throw new UploadError(`That photo is too small (${w} × ${h} px). Use one that is at least ${minWidth} × ${minHeight} px so it stays sharp.`);
    }
    const name = crypto.randomBytes(16).toString("hex") + ".webp";
    try {
        await sharp(buffer)
            .rotate() // respect the phone's orientation
            .resize({ width: maxSide, height: maxSide, fit: "inside", withoutEnlargement: true })
            .webp({ quality: 82 })
            .toFile(path.join(config.uploadsDir, name));
    } catch {
        throw new UploadError("We could not read that photo. Try another one.");
    }
    return "/uploads/" + name;
}

// Only ever deletes files we created ourselves
function removeImage(urlPath) {
    const m = /^\/uploads\/([a-f0-9]{32}\.webp)$/.exec(String(urlPath || ""));
    if (!m) return;
    fs.promises.unlink(path.join(config.uploadsDir, m[1])).catch(() => {});
}

module.exports = { upload, saveImage, removeImage, UploadError, MAX_BYTES };
