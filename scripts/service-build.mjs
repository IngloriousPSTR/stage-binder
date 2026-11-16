#!/usr/bin/env node
// Preview or apply a planning-vault -> CPS performance-edition build.
// Default is read-only. Pass --apply only after reviewing the printed plan.
//
//   npm run service:build -- 2026-11-22 [--apply] [--config path]
//
// With --new it makes an empty setlist from the standard order note instead
// (the same thing the plugin command "New service from template" does):
//
//   npm run service:new -- 2026-11-22 [--type "Prayer and Practice"] [--apply]
//
// A new service never replaces an existing setlist.
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	statSync,
	writeFileSync
} from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPerformanceEdition, buildServiceFromTemplate, normalizeSongName } from "./service-builder-core.mjs";

const DEFAULT_CONFIG = ".stage-binder-service.local.json";

function readJson(path) {
	return JSON.parse(readFileSync(path, "utf8"));
}

export function loadConfig(path = DEFAULT_CONFIG) {
	if (!existsSync(path)) throw new Error(`Missing ${path}. Copy .stage-binder-service.example.json and add your vault paths.`);
	const raw = readJson(path);
	for (const key of ["sourceVault", "targetVault"]) {
		if (typeof raw[key] !== "string" || !isAbsolute(raw[key])) throw new Error(`${key} must be an absolute path.`);
	}
	return {
		sourceVault: resolve(raw.sourceVault),
		targetVault: resolve(raw.targetVault),
		sourceFolder: raw.sourceFolder || "Services",
		targetFolder: raw.targetFolder || "Setlists",
		assetFolder: raw.assetFolder || "Service Assets",
		archiveFolder: raw.archiveFolder || "Archive/Service Builds",
		songFolder: raw.songFolder || "Songs",
		// Standard order note for --new, relative to the target vault. Default: inside the setlists folder.
		templateNote: raw.templateNote || `${raw.targetFolder || "Setlists"}/Standard Order of Service.md`
	};
}

function inside(root, path) {
	const rel = relative(resolve(root), resolve(path));
	return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function assertInside(root, path, label) {
	if (!inside(root, path)) throw new Error(`${label} escapes its configured vault: ${path}`);
}

function walkFiles(root, extensions, out = []) {
	if (!existsSync(root)) return out;
	for (const entry of readdirSync(root, { withFileTypes: true })) {
		if (entry.name.startsWith(".")) continue;
		const path = join(root, entry.name);
		if (entry.isDirectory()) walkFiles(path, extensions, out);
		else if (entry.isFile() && extensions.has(extname(entry.name).toLowerCase())) out.push(path);
	}
	return out;
}

function relativeEntry(vault, path) {
	return { path: relative(vault, path), basename: basename(path, extname(path)) };
}

function sourceNoteMap(config) {
	const grouped = new Map();
	for (const path of walkFiles(config.sourceVault, new Set([".md"]))) {
		const key = normalizeSongName(basename(path, ".md"));
		const list = grouped.get(key) || [];
		list.push(path);
		grouped.set(key, list);
	}
	const notes = new Map();
	const duplicates = [];
	for (const [key, paths] of grouped) {
		if (paths.length !== 1) {
			duplicates.push(...paths.map((path) => relative(config.sourceVault, path)));
			continue;
		}
		notes.set(key, { path: relative(config.sourceVault, paths[0]), text: readFileSync(paths[0], "utf8") });
	}
	return { notes, duplicates };
}

export function createBuildPlan(config, date) {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Date must use YYYY-MM-DD.");
	const sourcePath = join(config.sourceVault, config.sourceFolder, `${date} Service.md`);
	assertInside(config.sourceVault, sourcePath, "Source service");
	if (!existsSync(sourcePath) || !statSync(sourcePath).isFile()) throw new Error(`Source service not found: ${sourcePath}`);

	const songRoot = join(config.targetVault, config.songFolder);
	assertInside(config.targetVault, songRoot, "Song folder");
	const songs = walkFiles(songRoot, new Set([".md", ".chordpro"])).map((path) => relativeEntry(config.targetVault, path));
	const sourceNotes = sourceNoteMap(config);
	const result = buildPerformanceEdition({
		date,
		sourcePath: relative(config.sourceVault, sourcePath),
		sourceText: readFileSync(sourcePath, "utf8"),
		songs,
		sourceNotes: sourceNotes.notes
	});
	if (result.warnings.some((warning) => warning.startsWith("Missing or empty"))) throw new Error(result.warnings[0]);
	if (sourceNotes.duplicates.length > 0) {
		result.warnings.push(`${sourceNotes.duplicates.length} duplicate source-note names were excluded from automatic resolution.`);
	}

	const servicePath = join(config.targetVault, config.targetFolder, `${date} Service.md`);
	const assetDir = join(config.targetVault, config.assetFolder, date);
	assertInside(config.targetVault, servicePath, "Target service");
	assertInside(config.targetVault, assetDir, "Target assets");
	return {
		date,
		sourcePath,
		service: { path: servicePath, text: result.serviceText },
		assets: result.assets.map((asset) => ({ path: join(config.targetVault, asset.path), text: asset.text })),
		assetDir,
		warnings: result.warnings,
		existing: [servicePath, assetDir].filter(existsSync)
	};
}

function archivePath(config, plan, stamp) {
	const safeStamp = stamp.replace(/[:.]/g, "-");
	return join(config.targetVault, config.archiveFolder, plan.date, safeStamp);
}

export function applyBuildPlan(config, plan, stamp = new Date().toISOString()) {
	const archive = archivePath(config, plan, stamp);
	assertInside(config.targetVault, archive, "Archive");
	if (existsSync(archive)) throw new Error(`Archive destination already exists: ${archive}`);

	if (existsSync(plan.service.path)) {
		const destination = join(archive, config.targetFolder, basename(plan.service.path));
		mkdirSync(dirname(destination), { recursive: true });
		renameSync(plan.service.path, destination);
	}
	if (existsSync(plan.assetDir)) {
		const destination = join(archive, config.assetFolder, plan.date);
		mkdirSync(dirname(destination), { recursive: true });
		renameSync(plan.assetDir, destination);
	}

	mkdirSync(dirname(plan.service.path), { recursive: true });
	writeFileSync(plan.service.path, plan.service.text, "utf8");
	for (const asset of plan.assets) {
		assertInside(config.targetVault, asset.path, "Generated asset");
		mkdirSync(dirname(asset.path), { recursive: true });
		writeFileSync(asset.path, asset.text, "utf8");
	}
	return { archive: plan.existing.length > 0 ? archive : null, files: 1 + plan.assets.length };
}

/** Plan one new setlist from the standard order note. Reads only. */
export function createTemplatePlan(config, date, type = "Sunday Service") {
	const templateFile = join(config.targetVault, config.templateNote);
	assertInside(config.targetVault, templateFile, "Standard order note");
	const templateText = existsSync(templateFile) && statSync(templateFile).isFile() ? readFileSync(templateFile, "utf8") : null;
	const result = buildServiceFromTemplate({
		date,
		type,
		templateText,
		templatePath: templateText === null ? undefined : config.templateNote,
		setlistsFolder: config.targetFolder,
		assetsFolder: config.assetFolder,
		hasFile: (path) => existsSync(join(config.targetVault, path))
	});
	const servicePath = join(config.targetVault, result.servicePath);
	const assetDir = join(config.targetVault, result.assetFolder);
	assertInside(config.targetVault, servicePath, "Target service");
	assertInside(config.targetVault, assetDir, "Target assets");
	return {
		date,
		type: result.type,
		service: { path: servicePath, text: result.serviceText },
		assetDir,
		warnings: result.warnings,
		exists: existsSync(servicePath)
	};
}

/** Write a planned new setlist and its empty assets folder. Never replaces an existing setlist. */
export function applyTemplatePlan(plan) {
	if (existsSync(plan.service.path)) throw new Error(`Setlist already exists, left untouched: ${plan.service.path}`);
	mkdirSync(dirname(plan.service.path), { recursive: true });
	// "wx" fails if the file appeared since the check above, so a race can never overwrite either.
	writeFileSync(plan.service.path, plan.service.text, { encoding: "utf8", flag: "wx" });
	mkdirSync(plan.assetDir, { recursive: true });
	return { service: plan.service.path, assetDir: plan.assetDir };
}

function printPlan(plan) {
	console.log(`source: ${plan.sourcePath}`);
	console.log(`service: ${plan.service.path}`);
	console.log(`assets: ${plan.assets.length}`);
	console.log(`existing targets to archive: ${plan.existing.length}`);
	if (plan.warnings.length > 0) {
		console.log("warnings:");
		for (const warning of plan.warnings) console.log(`  - ${warning}`);
	}
}

export function parseArgs(argv) {
	const args = { date: undefined, apply: false, isNew: false, type: "Sunday Service", configPath: DEFAULT_CONFIG };
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		if (arg === "--apply") args.apply = true;
		else if (arg === "--new") args.isNew = true;
		else if (arg === "--config") args.configPath = argv[++index];
		else if (arg === "--type") args.type = argv[++index];
		else if (!arg.startsWith("--") && args.date === undefined) args.date = arg;
	}
	return args;
}

async function main() {
	const args = parseArgs(process.argv.slice(2));
	if (!args.date) throw new Error("Usage: npm run service:build -- YYYY-MM-DD [--apply] [--config path]\n       npm run service:new -- YYYY-MM-DD [--type \"Sunday Service\"] [--apply] [--config path]");
	const config = loadConfig(args.configPath);
	if (args.isNew) {
		const plan = createTemplatePlan(config, args.date, args.type);
		console.log(`new ${plan.type}: ${plan.service.path}`);
		console.log(`assets folder: ${plan.assetDir}`);
		for (const warning of plan.warnings) console.log(`  - ${warning}`);
		if (plan.exists) throw new Error("that setlist already exists; nothing was changed");
		if (!args.apply) {
			console.log("preview only: rerun with --apply to create the setlist and its assets folder");
			return;
		}
		applyTemplatePlan(plan);
		console.log("created");
		return;
	}
	const plan = createBuildPlan(config, args.date);
	printPlan(plan);
	if (!args.apply) {
		console.log("preview only: rerun with --apply to archive existing output and write these files");
		return;
	}
	const result = applyBuildPlan(config, plan);
	console.log(`written: ${result.files} files`);
	if (result.archive) console.log(`archived previous output: ${result.archive}`);
}

const invoked = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) main().catch((error) => {
	console.error(`service build failed: ${error instanceof Error ? error.message : String(error)}`);
	process.exitCode = 1;
});
