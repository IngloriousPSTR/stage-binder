// Move an installed vault from the old plugin id (chordpro-studio) to
// stage-binder without losing settings.
//
//   node scripts/migrate-plugin-id.mjs --vault "/path/to/Vault"            dry run: prints the plan, changes nothing
//   node scripts/migrate-plugin-id.mjs --vault "/path/to/Vault" --apply    does it
//
// Options:
//   --build <dir>        where main.js, manifest.json and styles.css come from (default: this repo)
//   --backup-dir <dir>   where the backup goes (default: ~/stage-binder-migration-backups)
//   --replace-settings   overwrite a data.json that already exists in the stage-binder folder
//   --allow-community    install a community build (no web-stage features) without complaint
//   --even-if-running    apply while Obsidian is open on this computer (not recommended)
//
// What --apply does, in order:
//   1. Backs up the old plugin folder and the Obsidian config files it will touch.
//   2. Creates .obsidian/plugins/stage-binder with the old settings, the staff
//      uploads log, and the plugin build.
//   3. Switches the enabled-plugins list from chordpro-studio to stage-binder.
//   4. Renames any hotkeys and pinned commands to the new id.
//
// It never deletes anything: the old chordpro-studio folder stays where it is,
// switched off. Two things are stored per device by Obsidian, outside the
// vault, and cannot be moved by a script: the publish token and the "File
// staff uploads on this device" switch. The script prints what to do for both.
import { stageHostFromLocalConfig } from "./plugin-build-options.mjs";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const OLD_ID = "chordpro-studio";
export const NEW_ID = "stage-binder";

/** Files that make up a plugin build. Everything else in the folder is the plugin's own data. */
const BUILD_FILES = ["main.js", "manifest.json", "styles.css"];

/**
 * data.json keys that were renamed between the two plugins. There are none:
 * every setting keeps its name, so the file is carried over as it is. Kept as
 * a table so a future rename has one obvious place to go.
 */
export const KEY_MAP = {};

/**
 * Settings whose built-in default differs between the two plugins. A setting
 * that was never changed is not written to data.json, so it would silently
 * take the new default after the switch. When the key is missing, the old
 * default is written out so behaviour stays exactly the same.
 */
export const OLD_DEFAULTS = {
	serviceTemplateNote: "ST Thomas Standard Sunday Order of Service Without Links",
	publishHost: stageHostFromLocalConfig()
};

/** Obsidian config files that can hold "<plugin id>:<command id>" references. */
const COMMAND_REF_FILES = ["hotkeys.json", "command-palette.json"];

function readJson(path) {
	return JSON.parse(readFileSync(path, "utf8"));
}

function writeJson(path, value, indent = 2) {
	writeFileSync(path, `${JSON.stringify(value, null, indent)}\n`);
}

/** The settings the new plugin should start with, plus notes on what was changed. */
export function migrateSettings(oldData) {
	const data = {};
	const notes = [];
	for (const [key, value] of Object.entries(oldData)) {
		const renamed = KEY_MAP[key] ?? key;
		if (renamed !== key) notes.push(`setting "${key}" is now "${renamed}"`);
		data[renamed] = value;
	}
	for (const [key, value] of Object.entries(OLD_DEFAULTS)) {
		if (data[key] === undefined) {
			data[key] = value;
			notes.push(`setting "${key}" was never changed, so the old default is written out to keep it the same`);
		}
	}
	return { data, notes };
}

/** Rename "chordpro-studio:..." command references anywhere inside a JSON value. Returns the count. */
export function renameCommandRefs(value) {
	const prefix = `${OLD_ID}:`;
	let count = 0;
	const walk = (node) => {
		if (typeof node === "string") {
			if (!node.startsWith(prefix)) return node;
			count++;
			return `${NEW_ID}:${node.slice(prefix.length)}`;
		}
		if (Array.isArray(node)) return node.map(walk);
		if (node && typeof node === "object") {
			return Object.fromEntries(Object.entries(node).map(([key, child]) => [walk(key), walk(child)]));
		}
		return node;
	};
	return { value: walk(value), count };
}

function isStageBuild(mainJs) {
	return mainJs.includes("stage-binder-publish-token");
}

function timestamp(now) {
	return now.toISOString().replace(/[:.]/g, "-").replace("T", "_").slice(0, 19);
}

/**
 * Plan the migration, and carry it out when `apply` is true.
 * Returns { ok, applied, lines }: `lines` is the report to print.
 */
export function migrate({
	vault,
	apply = false,
	buildDir = resolve(dirname(fileURLToPath(import.meta.url)), ".."),
	backupRoot = join(homedir(), "stage-binder-migration-backups"),
	replaceSettings = false,
	allowCommunity = false,
	obsidianRunning = false,
	evenIfRunning = false,
	now = new Date()
} = {}) {
	const lines = [];
	const say = (line = "") => lines.push(line);
	const stop = (message) => {
		say(`STOP: ${message}`);
		say("Nothing was changed.");
		return { ok: false, applied: false, lines };
	};

	if (!vault) return stop('no vault given. Use --vault "/path/to/Vault".');
	const config = join(vault, ".obsidian");
	const oldDir = join(config, "plugins", OLD_ID);
	const newDir = join(config, "plugins", NEW_ID);
	if (!existsSync(config)) return stop(`${vault} is not an Obsidian vault (no .obsidian folder).`);
	if (!existsSync(oldDir)) return stop(`the old plugin is not installed in this vault (${oldDir} is missing).`);

	say(apply ? "Migrating (changes will be written)." : "Dry run: this is the plan. Nothing will be changed. Add --apply to do it.");
	say(`Vault: ${vault}`);
	say();

	// --- the plugin build -------------------------------------------------------
	const missingBuild = BUILD_FILES.filter((file) => !existsSync(join(buildDir, file)));
	if (missingBuild.length > 0) {
		return stop(`the plugin build is incomplete in ${buildDir} (missing ${missingBuild.join(", ")}). Run "npm run build:stage" first.`);
	}
	const manifest = readJson(join(buildDir, "manifest.json"));
	if (manifest.id !== NEW_ID) return stop(`${join(buildDir, "manifest.json")} has id "${manifest.id}", expected "${NEW_ID}".`);
	const stage = isStageBuild(readFileSync(join(buildDir, "main.js"), "utf8"));
	if (!stage && !allowCommunity) {
		return stop(`main.js in ${buildDir} is the community build, which has no web publishing or staff uploads. Run "npm run build:stage" first, or pass --allow-community if that is what you want.`);
	}

	// --- settings ---------------------------------------------------------------
	const oldDataPath = join(oldDir, "data.json");
	const newDataPath = join(newDir, "data.json");
	const oldData = existsSync(oldDataPath) ? readJson(oldDataPath) : null;
	if (existsSync(newDataPath) && oldData && !replaceSettings) {
		return stop(`${newDataPath} already exists. Pass --replace-settings to overwrite it with the old plugin's settings (it is backed up first).`);
	}
	const settings = oldData ? migrateSettings(oldData) : null;
	const extraFiles = readdirSync(oldDir, { withFileTypes: true })
		.filter((entry) => entry.isFile() && !BUILD_FILES.includes(entry.name) && entry.name !== "data.json" && entry.name !== ".DS_Store")
		.map((entry) => entry.name);

	// --- Obsidian config files ----------------------------------------------------
	const enabledPath = join(config, "community-plugins.json");
	const enabledBefore = existsSync(enabledPath) ? readJson(enabledPath) : [];
	const enabledAfter = [];
	for (const id of enabledBefore) {
		const next = id === OLD_ID ? NEW_ID : id;
		if (!enabledAfter.includes(next)) enabledAfter.push(next);
	}
	if (!enabledAfter.includes(NEW_ID)) enabledAfter.push(NEW_ID);

	const refChanges = [];
	for (const name of COMMAND_REF_FILES) {
		const path = join(config, name);
		if (!existsSync(path)) continue;
		const { value, count } = renameCommandRefs(readJson(path));
		if (count > 0) refChanges.push({ name, path, value, count });
	}

	const staleLayouts = readdirSync(config)
		.filter((name) => /^workspace.*\.json$/.test(name) && readFileSync(join(config, name), "utf8").includes(`"${OLD_ID}-`));

	const backupDir = join(backupRoot, `${basename(vault)}_${timestamp(now)}`);

	// --- the plan -----------------------------------------------------------------
	say("1. Back up");
	say(`   ${oldDir}`);
	say(`   and the config files below, to ${backupDir}`);
	say();
	say(`2. Create ${newDir}`);
	say(`   plugin build: ${BUILD_FILES.join(", ")} (version ${manifest.version}, ${stage ? "stage build" : "COMMUNITY build"}) from ${buildDir}`);
	if (settings) {
		say(`   data.json: ${Object.keys(settings.data).length} settings carried over${existsSync(newDataPath) ? " (replacing the existing file)" : ""}`);
		for (const note of settings.notes) say(`     - ${note}`);
	} else {
		say("   data.json: the old plugin has none, so the new plugin starts with defaults");
	}
	for (const name of extraFiles) say(`   ${name}: copied`);
	say();
	say("3. Enabled plugins (community-plugins.json)");
	say(`   ${enabledBefore.includes(OLD_ID) ? `${OLD_ID} is switched off, ` : ""}${NEW_ID} is switched on`);
	say();
	say("4. Hotkeys and pinned commands");
	if (refChanges.length === 0) say("   none use the old id, nothing to rename");
	for (const change of refChanges) say(`   ${change.name}: ${change.count} renamed to ${NEW_ID}:...`);
	say();
	say(`The old folder ${oldDir} is left in place, switched off. Nothing is deleted.`);
	if (staleLayouts.length > 0) {
		say();
		say(`Note: ${staleLayouts.length} saved window layout file(s) still point at an old panel (${staleLayouts.join(", ")}).`);
		say("They are not edited. If a blank panel appears in the sidebar, close it and reopen the toolbox from the ribbon.");
	}
	say();
	say("Still to do by hand on EACH device (Obsidian keeps these per device, outside the vault):");
	say('  a. Publish token: the plugin copies the old token to its new name by itself the first time it is needed.');
	say('     If "Publish set to web" says no token is saved, set it again: Settings > Stage Binder > Web publishing > Publish token.');
	say('  b. "File staff uploads on this device" (same settings section) starts OFF under the new id. Turn it');
	say("     on again on the one computer that files uploads, and leave it off everywhere else.");

	if (!apply) return { ok: true, applied: false, lines };

	if (obsidianRunning && !evenIfRunning) {
		lines.length = 0;
		return stop("Obsidian is open on this computer. Quit it first (it rewrites these files when it closes), then run this again.");
	}

	// --- do it ----------------------------------------------------------------------
	mkdirSync(backupDir, { recursive: true });
	cpSync(oldDir, join(backupDir, "plugins", OLD_ID), { recursive: true });
	if (existsSync(newDir)) cpSync(newDir, join(backupDir, "plugins", NEW_ID), { recursive: true });
	for (const path of [enabledPath, ...COMMAND_REF_FILES.map((name) => join(config, name))]) {
		if (existsSync(path)) copyFileSync(path, join(backupDir, basename(path)));
	}

	mkdirSync(newDir, { recursive: true });
	for (const file of BUILD_FILES) copyFileSync(join(buildDir, file), join(newDir, file));
	if (settings) writeJson(newDataPath, settings.data);
	for (const name of extraFiles) copyFileSync(join(oldDir, name), join(newDir, name));
	writeJson(enabledPath, enabledAfter);
	for (const change of refChanges) writeJson(change.path, change.value);

	say();
	say(`Done. Backup: ${backupDir}`);
	say(`To undo: quit Obsidian, copy community-plugins.json (and hotkeys.json, command-palette.json if present) from the backup back into ${config}.`);
	return { ok: true, applied: true, lines, backupDir };
}

function obsidianIsRunning() {
	try {
		execFileSync("pgrep", ["-x", "Obsidian"], { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
}

function parseArgs(argv) {
	const options = {};
	const flags = {
		"--apply": "apply",
		"--replace-settings": "replaceSettings",
		"--allow-community": "allowCommunity",
		"--even-if-running": "evenIfRunning"
	};
	const values = { "--vault": "vault", "--build": "buildDir", "--backup-dir": "backupRoot" };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (flags[arg]) options[flags[arg]] = true;
		else if (values[arg] && argv[i + 1] !== undefined) options[values[arg]] = resolve(argv[++i]);
		else throw new Error(`Unknown or incomplete option: ${arg}`);
	}
	return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	let options;
	try {
		options = parseArgs(process.argv.slice(2));
	} catch (error) {
		console.error(error.message);
		process.exit(2);
	}
	const result = migrate({ ...options, obsidianRunning: obsidianIsRunning() });
	console.log(result.lines.join("\n"));
	process.exit(result.ok ? 0 : 1);
}
