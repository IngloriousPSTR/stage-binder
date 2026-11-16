// The Obsidian community build (the default build) must carry none of the
// web-stage features: no publish or unpublish commands, no staff-upload inbox
// or filing, no site API paths, no network call, and never the private
// converter. This bundles the plugin both ways with the real build options
// and reads what came out.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { optionalConverterPlugin, pluginBuildOptions, PRIVATE_FILES, stageHostFromLocalConfig, stageWebFromEnv } from "../scripts/plugin-build-options.mjs";

// The maintainer's own site address, if a local web/wrangler.jsonc exists (it is not in git).
const LOCAL_HOST = stageHostFromLocalConfig({});

mkdirSync(".test-build", { recursive: true });

async function bundle(stageWeb) {
	const outfile = `.test-build/plugin-${stageWeb ? "stage" : "community"}.js`;
	await build({ ...pluginBuildOptions({ stageWeb, prod: true, outfile }), logLevel: "warning" });
	return readFileSync(outfile, "utf8");
}

// Text that only web-stage code produces. Each must be in the stage build
// (so this list cannot rot) and absent from the community build.
const WEB_ONLY = [
	"/api/set/",
	"/api/asset/",
	"publish-set-web",
	"publish-upcoming-sets",
	"unpublish-set-web",
	"Publish set to web",
	"Publish to web",
	"Publish upcoming sets",
	"Unpublish set from web",
	"Web publishing",
	"Publish host",
	"Publish token",
	"stage-binder-publish-token",
	"chordpro-studio-publish-token",
	"secretStorage",
	"Bearer ",
	"requestUrl",
	...(LOCAL_HOST ? [new URL(LOCAL_HOST).hostname] : []),
	// Staff uploads: the inbox, the filing pass, its log, and its settings.
	"/api/inbox",
	"file-staff-uploads",
	"File staff uploads now",
	"File staff uploads on this device",
	"staff-uploads-log",
	"stage-binder-inbox-filing",
	"Needs a spot",
	"Archive/",
	"Filed ",
	"songRows"
];

test("the community build carries no web-stage code", async () => {
	const [stage, community] = [await bundle(true), await bundle(false)];
	for (const marker of WEB_ONLY) {
		assert.ok(stage.includes(marker), `stage build should contain ${JSON.stringify(marker)}`);
		assert.ok(!community.includes(marker), `community build must not contain ${JSON.stringify(marker)}`);
	}
	assert.ok(!community.includes("__STAGE_WEB__"), "the flag itself is compiled away");
	assert.ok(!stage.includes("__STAGE_WEB__"));
	assert.ok(community.length < stage.length);
});

test("the community build keeps the non-web features", async () => {
	const community = await bundle(false);
	for (const marker of ["Open Stage Binder toolbox", "setlist-print-note", "new-service-from-template", "New service from template", "stage-binder-service-builder"]) {
		assert.ok(community.includes(marker), `community build should still contain ${JSON.stringify(marker)}`);
	}
});

test("the community build is the default; only STAGE_WEB=1 asks for the stage build", () => {
	for (const off of [undefined, "", "0", "false", "off", "no", " 0 ", "maybe"]) assert.equal(stageWebFromEnv({ STAGE_WEB: off }), false, String(off));
	for (const on of ["1", "true", "on", "yes", " 1 ", "TRUE"]) assert.equal(stageWebFromEnv({ STAGE_WEB: on }), true, on);
	assert.equal(pluginBuildOptions().define.__STAGE_WEB__, "false", "no options means the community build");
	assert.equal(pluginBuildOptions().define.__STAGE_HOST__, '""', "the community build never carries a site address");
	assert.equal(pluginBuildOptions({ stageWeb: true, stageHost: "https://set.example.org" }).define.__STAGE_HOST__, '"https://set.example.org"');
});

test("the release and CI workflows build the community plugin", () => {
	const pkg = JSON.parse(readFileSync("package.json", "utf8"));
	assert.doesNotMatch(pkg.scripts.build, /STAGE_WEB/, "npm run build must be the community build");
	for (const file of [".github/workflows/release.yml", ".github/workflows/ci.yml"]) {
		const workflow = readFileSync(file, "utf8");
		assert.match(workflow, /npm run build\b(?!:stage)/, `${file} runs the community build`);
		assert.doesNotMatch(workflow, /build:stage|STAGE_WEB|wrangler/, `${file} must not make a stage build or deploy`);
	}
});

// --- The private converter ---------------------------------------------------

async function optionalResult(name, options) {
	const entry = resolve(".test-build/converter-entry.ts");
	writeFileSync(entry, [
		'import { convertMdSong } from "sb-optional:ug2chordpro";',
		'import { UgConvertModal } from "sb-optional:ug-convert-modal";',
		'export const result = convertMdSong ? convertMdSong("x") : "no converter";',
		'export const modal = UgConvertModal ? UgConvertModal.label : "no modal";',
		""
	].join("\n"));
	const outfile = resolve(`.test-build/${name}.mjs`);
	await build({ entryPoints: [entry], bundle: true, format: "esm", outfile, plugins: [optionalConverterPlugin(options)], logLevel: "warning" });
	const loaded = await import(`${outfile}?t=${Date.now()}`);
	return [loaded.result, loaded.modal];
}

test("the converter is optional: used when the private files exist, null stubs when they do not", async () => {
	const file = resolve(".test-build/fake-ug2chordpro.ts");
	writeFileSync(file, "export function convertUgToChordPro(raw: string): string { return `{converted ${raw}}`; }\n");
	const modalFile = resolve(".test-build/fake-ug-convert-modal.ts");
	writeFileSync(modalFile, 'export class UgConvertModal { static label = "real modal"; }\n');
	const missing = resolve(".test-build/no-such-file.ts");

	assert.deepEqual(await optionalResult("converter-present", { file, modalFile }), ["{converted x}", "real modal"]);
	assert.deepEqual(await optionalResult("converter-absent", { file: missing, modalFile: missing }), ["no converter", "no modal"]);
	// The modal cannot work without the converter, so it needs both files.
	assert.deepEqual(await optionalResult("converter-only", { file, modalFile: missing }), ["{converted x}", "no modal"]);
	assert.deepEqual(await optionalResult("modal-only", { file: missing, modalFile }), ["no converter", "no modal"]);
});

test("the community build never carries the converter, even when the private files are on disk", async () => {
	const file = resolve(".test-build/fake-ug2chordpro.ts");
	writeFileSync(file, "export function convertUgToChordPro(raw: string): string { return `{converted ${raw}}`; }\n");
	const modalFile = resolve(".test-build/fake-ug-convert-modal.ts");
	writeFileSync(modalFile, 'export class UgConvertModal { static label = "real modal"; }\n');
	assert.deepEqual(await optionalResult("converter-community", { enabled: false, file, modalFile }), ["no converter", "no modal"]);

	// The whole plugin, with stand-ins for the private files on disk.
	const converter = { file, modalFile };
	const pluginWith = async (stageWeb, name) => {
		const outfile = `.test-build/plugin-${name}.js`;
		await build({ ...pluginBuildOptions({ stageWeb, prod: true, outfile, converter }), logLevel: "warning" });
		return readFileSync(outfile, "utf8");
	};
	const stage = await pluginWith(true, "stage-with-converter");
	for (const marker of ["ug-paste-convert", "Convert Ultimate Guitar text to ChordPro", "real modal", "{converted "]) {
		assert.ok(stage.includes(marker), `stage build with the private files should contain ${JSON.stringify(marker)}`);
	}
	const community = await pluginWith(false, "community-with-converter");
	for (const marker of ["ug-paste-convert", "Ultimate Guitar text", "real modal", "{converted ", "convertUgToChordPro", "UgConvertModal"]) {
		assert.ok(!community.includes(marker), `community build must not contain ${JSON.stringify(marker)}`);
	}
	assert.equal(community, await bundle(false), "private files on disk change nothing in the community build");
});

test("the private converter files are ignored by git and not tracked", () => {
	const tracked = execFileSync("git", ["ls-files", "--", ...PRIVATE_FILES], { encoding: "utf8" }).trim();
	assert.equal(tracked, "", "the private files must never be committed");
	const ignore = readFileSync(".gitignore", "utf8").split(/\r?\n/);
	for (const file of PRIVATE_FILES) assert.ok(ignore.includes(file), `.gitignore must list ${file}`);
	// When the files are here (the maintainer's machine), git must be ignoring them.
	for (const file of PRIVATE_FILES.filter((path) => existsSync(path))) {
		assert.equal(execFileSync("git", ["check-ignore", file], { encoding: "utf8" }).trim(), file);
	}
});
