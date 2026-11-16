// Fail the build if the stage app's vendored St. Thomas color tokens drift
// from the shared source (~/Projects/st-web/sites/_shared/colors.css, the
// St. Thomas Design System). The app inlines a subset so its single-file
// shell works offline; this keeps that subset honest.
//
// Read-only. Skips (exit 0) when the shared folder is not on this machine.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const webDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const shared = process.env.ST_SHARED_DIR || join(homedir(), "Projects", "st-web", "sites", "_shared");
const sourcePath = join(shared, "colors.css");
if (!existsSync(sourcePath)) {
	console.warn(`tokens: ${sourcePath} not found; skipping the drift check`);
	process.exit(0);
}

const hex = (value) => {
	const raw = value.trim().toLowerCase();
	return /^#[0-9a-f]{3}$/.test(raw) ? `#${[...raw.slice(1)].map((c) => c + c).join("")}` : raw;
};
const tokens = (css) => new Map([...css.matchAll(/(--st-[\w-]+)\s*:\s*(#[0-9a-fA-F]{3,8})\s*;/g)].map((m) => [m[1], hex(m[2])]));

const source = tokens(readFileSync(sourcePath, "utf8"));
const vendored = tokens(readFileSync(join(webDir, "public", "index.html"), "utf8"));
const drift = [];
for (const [name, value] of vendored) {
	if (!source.has(name)) drift.push(`${name} is not in the shared tokens`);
	else if (source.get(name) !== value) drift.push(`${name}: app ${value}, shared ${source.get(name)}`);
}
if (drift.length > 0) {
	console.error(`tokens: ${drift.length} vendored token(s) drifted from ${sourcePath}`);
	for (const line of drift) console.error(`  - ${line}`);
	process.exit(1);
}
console.log(`tokens: ${vendored.size} vendored color tokens match the St. Thomas shared source`);
