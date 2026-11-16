// Generate the stage app's brand images from the St. Thomas shared assets.
//
// Source of truth: ~/Projects/st-web/sites/_shared (the St. Thomas Design
// System's vendored logo files). Override with ST_SHARED_DIR=/path.
// Output: web/public/assets/, which is gitignored: brand art never enters
// this repo's history. Run by `npm run build`, so every deploy carries them.
//
// Why resize: the shared dove is a 2289px, 510 KB PNG. The app shows it at
// 30 to 92 CSS px, so shipping the original cost half a megabyte per icon on
// sanctuary wifi. These land at a few KB each.
//
// Safe to rerun. Needs macOS `sips` (home-screen icons, PNG) and `cwebp`
// (in-app images, WebP; `brew install webp`). If a tool or the shared folder
// is missing, existing files are left alone and the build continues: the app
// hides any image it cannot load.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const webDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const shared = process.env.ST_SHARED_DIR || join(homedir(), "Projects", "st-web", "sites", "_shared");
const outDir = join(webDir, "public", "assets");
const dove = join(shared, "logo-dove-color.png");
const watermark = join(shared, "logo-dove-watermark.png");

function sips(args) {
	const result = spawnSync("sips", args, { encoding: "utf8" });
	if (result.error || result.status !== 0) throw new Error(result.error?.message || result.stderr || "sips failed");
}

/** Resize to a square WebP with alpha: a fraction of the PNG's weight. */
function webp(source, size, name, quality = 86) {
	const result = spawnSync("cwebp", ["-quiet", "-q", String(quality), "-alpha_q", "90", "-resize", String(size), "0", source, "-o", join(outDir, name)], { encoding: "utf8" });
	if (result.error || result.status !== 0) throw new Error(result.error?.message || result.stderr || "cwebp failed");
}

/** Dove centered on a black square, for home-screen icons that get cropped or masked. */
function padded(source, inner, outer, name, work) {
	const step = join(work, `inner-${outer}.png`);
	sips(["-Z", String(inner), source, "--out", step]);
	sips(["-p", String(outer), String(outer), "--padColor", "000000", step, "--out", join(outDir, name)]);
}

if (!existsSync(dove) || !existsSync(watermark)) {
	console.warn(`brand: shared assets not found in ${shared}; keeping whatever is in public/assets`);
	process.exit(0);
}
if (spawnSync("sips", ["--version"]).error) {
	console.warn("brand: sips is not available (not macOS?); keeping whatever is in public/assets");
	process.exit(0);
}

mkdirSync(outDir, { recursive: true });
const names = [];
if (spawnSync("cwebp", ["-version"]).error) {
	console.warn("brand: cwebp is not installed (brew install webp); in-app dove images were not rebuilt");
} else {
	webp(dove, 96, "dove-96.webp");
	webp(dove, 192, "dove-192.webp");
	webp(watermark, 720, "dove-watermark.webp", 70);
	names.push("dove-96.webp", "dove-192.webp", "dove-watermark.webp");
}
const work = mkdtempSync(join(tmpdir(), "st-stage-brand-"));
try {
	padded(dove, 164, 192, "icon-192.png", work);
	padded(dove, 436, 512, "icon-512.png", work);
	padded(dove, 152, 180, "apple-touch-icon.png", work);
	names.push("icon-192.png", "icon-512.png", "apple-touch-icon.png");
} finally {
	rmSync(work, { recursive: true, force: true });
}

const total = names.reduce((sum, name) => sum + statSync(join(outDir, name)).size, 0);
console.log(`brand: ${names.length} images ready in public/assets (${Math.round(total / 1024)} KB total)`);
