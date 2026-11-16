// The plugin id migration (scripts/migrate-plugin-id.mjs), run only against
// throwaway vaults in the system temp folder.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { migrate, migrateSettings, renameCommandRefs, NEW_ID, OLD_ID, OLD_DEFAULTS } from "../scripts/migrate-plugin-id.mjs";

const OLD_SETTINGS = { songsFolder: "Music/Songs", performanceZoom: 150, publishDaysAhead: 42, someFutureKey: [1, 2] };

function json(path) {
	return JSON.parse(readFileSync(path, "utf8"));
}

/** Every file under a folder with its contents, to prove a run changed nothing. */
function snapshot(dir, prefix = "") {
	const out = {};
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const rel = `${prefix}${entry.name}`;
		if (entry.isDirectory()) Object.assign(out, snapshot(join(dir, entry.name), `${rel}/`));
		else out[rel] = readFileSync(join(dir, entry.name), "utf8");
	}
	return out;
}

function fixture({ stageBuild = true, settings = OLD_SETTINGS } = {}) {
	const root = mkdtempSync(join(tmpdir(), "stage-binder-migrate-"));
	const vault = join(root, "Vault");
	const config = join(vault, ".obsidian");
	const oldDir = join(config, "plugins", OLD_ID);
	mkdirSync(oldDir, { recursive: true });
	writeFileSync(join(oldDir, "main.js"), "/* old plugin */");
	writeFileSync(join(oldDir, "manifest.json"), JSON.stringify({ id: OLD_ID, version: "0.10.0" }));
	writeFileSync(join(oldDir, "styles.css"), ".cps-old {}");
	if (settings) writeFileSync(join(oldDir, "data.json"), JSON.stringify(settings));
	writeFileSync(join(oldDir, "staff-uploads-log.jsonl"), '{"id":"upload-1"}\n');
	writeFileSync(join(config, "community-plugins.json"), JSON.stringify(["dataview", OLD_ID, "templater-obsidian"]));
	writeFileSync(join(config, "hotkeys.json"), JSON.stringify({
		[`${OLD_ID}:open-performance`]: [{ modifiers: ["Mod"], key: "P" }],
		"dataview:refresh": []
	}));
	writeFileSync(join(config, "command-palette.json"), JSON.stringify({ pinned: [`${OLD_ID}:new-song`, "editor:save-file"] }));
	writeFileSync(join(config, "workspace.json"), JSON.stringify({ type: `${OLD_ID}-toolbox` }));

	const buildDir = join(root, "build");
	mkdirSync(buildDir);
	writeFileSync(join(buildDir, "main.js"), stageBuild ? '/* new */ const id = "stage-binder-publish-token";' : "/* new, community */");
	writeFileSync(join(buildDir, "manifest.json"), JSON.stringify({ id: NEW_ID, version: "1.0.2" }));
	writeFileSync(join(buildDir, "styles.css"), ".sb-new {}");
	return { root, vault, config, oldDir, newDir: join(config, "plugins", NEW_ID), buildDir, backupRoot: join(root, "backups") };
}

test("settings carry over unchanged, and old defaults that differ are written out", () => {
	const { data, notes } = migrateSettings(OLD_SETTINGS);
	for (const [key, value] of Object.entries(OLD_SETTINGS)) assert.deepEqual(data[key], value, key);
	assert.equal(data.serviceTemplateNote, "ST Thomas Standard Sunday Order of Service Without Links");
	assert.equal(data.publishHost, OLD_DEFAULTS.publishHost);
	assert.equal(notes.length, 2);

	// A value the user chose is never replaced by a default.
	const chosen = migrateSettings({ serviceTemplateNote: "My Template", publishHost: "" });
	assert.equal(chosen.data.serviceTemplateNote, "My Template");
	assert.equal(chosen.data.publishHost, "");
	assert.equal(chosen.notes.length, 0);
});

test("command references are renamed in keys and values, and nothing else is touched", () => {
	const { value, count } = renameCommandRefs({
		[`${OLD_ID}:open-performance`]: [{ key: "P" }],
		pinned: [`${OLD_ID}:new-song`, "editor:save-file", `not-${OLD_ID}:x`]
	});
	assert.equal(count, 2);
	assert.deepEqual(value, {
		[`${NEW_ID}:open-performance`]: [{ key: "P" }],
		pinned: [`${NEW_ID}:new-song`, "editor:save-file", `not-${OLD_ID}:x`]
	});
});

test("the default is a dry run that changes nothing", () => {
	const f = fixture();
	const before = snapshot(f.root);
	const result = migrate({ vault: f.vault, buildDir: f.buildDir, backupRoot: f.backupRoot });
	assert.equal(result.ok, true);
	assert.equal(result.applied, false);
	assert.match(result.lines[0], /^Dry run/);
	assert.deepEqual(snapshot(f.root), before);
	assert.ok(!existsSync(f.backupRoot));
});

test("apply backs up, installs the new plugin with the old settings, and deletes nothing", () => {
	const f = fixture();
	const oldBefore = snapshot(f.oldDir);
	const result = migrate({ vault: f.vault, buildDir: f.buildDir, backupRoot: f.backupRoot, apply: true });
	assert.equal(result.ok, true, result.lines.join("\n"));
	assert.equal(result.applied, true);

	// The new plugin folder.
	assert.equal(json(join(f.newDir, "manifest.json")).id, NEW_ID);
	assert.match(readFileSync(join(f.newDir, "main.js"), "utf8"), /stage-binder-publish-token/);
	assert.equal(readFileSync(join(f.newDir, "styles.css"), "utf8"), ".sb-new {}");
	const data = json(join(f.newDir, "data.json"));
	for (const [key, value] of Object.entries(OLD_SETTINGS)) assert.deepEqual(data[key], value, key);
	assert.equal(data.serviceTemplateNote, "ST Thomas Standard Sunday Order of Service Without Links");
	assert.equal(readFileSync(join(f.newDir, "staff-uploads-log.jsonl"), "utf8"), '{"id":"upload-1"}\n');

	// Obsidian's config: the old id is switched off, the new one on, other plugins untouched.
	assert.deepEqual(json(join(f.config, "community-plugins.json")), ["dataview", NEW_ID, "templater-obsidian"]);
	assert.deepEqual(Object.keys(json(join(f.config, "hotkeys.json"))), [`${NEW_ID}:open-performance`, "dataview:refresh"]);
	assert.deepEqual(json(join(f.config, "command-palette.json")).pinned, [`${NEW_ID}:new-song`, "editor:save-file"]);
	// Saved layouts are reported, not edited.
	assert.deepEqual(json(join(f.config, "workspace.json")), { type: `${OLD_ID}-toolbox` });
	assert.ok(result.lines.some((line) => line.includes("workspace.json")));

	// Nothing deleted: the old folder is exactly as it was, and there is a backup.
	assert.deepEqual(snapshot(f.oldDir), oldBefore);
	assert.deepEqual(snapshot(join(result.backupDir, "plugins", OLD_ID)), oldBefore);
	assert.deepEqual(json(join(result.backupDir, "community-plugins.json")), ["dataview", OLD_ID, "templater-obsidian"]);
	assert.ok(existsSync(join(result.backupDir, "hotkeys.json")));
});

test("it stops, without changing anything, when it would be unsafe", () => {
	const cases = [
		["Obsidian is open", {}, { apply: true, obsidianRunning: true }, /Obsidian is open/],
		["community build", { stageBuild: false }, { apply: true }, /community build/],
		["no vault", {}, { vault: join(tmpdir(), "stage-binder-no-such-vault") }, /not an Obsidian vault/]
	];
	for (const [name, fixtureOptions, options, expected] of cases) {
		const f = fixture(fixtureOptions);
		const before = snapshot(f.root);
		const result = migrate({ vault: f.vault, buildDir: f.buildDir, backupRoot: f.backupRoot, ...options });
		assert.equal(result.ok, false, name);
		assert.match(result.lines.join("\n"), expected, name);
		assert.deepEqual(snapshot(f.root), before, `${name}: nothing changed`);
	}

	// Existing stage-binder settings are not overwritten unless asked.
	const f = fixture();
	mkdirSync(f.newDir, { recursive: true });
	writeFileSync(join(f.newDir, "data.json"), JSON.stringify({ songsFolder: "Keep Me" }));
	const refused = migrate({ vault: f.vault, buildDir: f.buildDir, backupRoot: f.backupRoot, apply: true });
	assert.equal(refused.ok, false);
	assert.equal(json(join(f.newDir, "data.json")).songsFolder, "Keep Me");
	const replaced = migrate({ vault: f.vault, buildDir: f.buildDir, backupRoot: f.backupRoot, apply: true, replaceSettings: true });
	assert.equal(replaced.ok, true);
	assert.equal(json(join(f.newDir, "data.json")).songsFolder, "Music/Songs");
	assert.equal(json(join(replaced.backupDir, "plugins", NEW_ID, "data.json")).songsFolder, "Keep Me");
});

test("a community build can be installed on request, and a vault with no saved settings still migrates", () => {
	const f = fixture({ stageBuild: false, settings: null });
	const result = migrate({ vault: f.vault, buildDir: f.buildDir, backupRoot: f.backupRoot, apply: true, allowCommunity: true });
	assert.equal(result.ok, true, result.lines.join("\n"));
	assert.ok(!existsSync(join(f.newDir, "data.json")));
	assert.ok(json(join(f.config, "community-plugins.json")).includes(NEW_ID));
});
