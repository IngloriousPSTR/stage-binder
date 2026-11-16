// Install the exact PDF.js browser artifacts used by the stage reader.
// Keeping these generated files out of git prevents library code from being
// mistaken for CPS source while still making local dev and deploy repeatable.
import { cp, copyFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const webDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(webDir, "node_modules", "pdfjs-dist");
const target = join(webDir, "public", "vendor", "pdfjs");

await mkdir(target, { recursive: true });
await Promise.all([
	copyFile(join(source, "legacy", "build", "pdf.min.mjs"), join(target, "pdf.min.mjs")),
	copyFile(join(source, "legacy", "build", "pdf.worker.min.mjs"), join(target, "pdf.worker.min.mjs")),
	copyFile(join(source, "LICENSE"), join(target, "LICENSE")),
	cp(join(source, "cmaps"), join(target, "cmaps"), { recursive: true, force: true }),
	cp(join(source, "standard_fonts"), join(target, "standard_fonts"), { recursive: true, force: true }),
	cp(join(source, "wasm"), join(target, "wasm"), { recursive: true, force: true })
]);

console.log("PDF.js browser assets ready in public/vendor/pdfjs");
