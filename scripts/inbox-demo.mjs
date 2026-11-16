#!/usr/bin/env node
// Run the plugin's staff-upload filing pass outside Obsidian, against a
// throwaway fixture vault and a LOCAL wrangler dev server. For demos and for
// checking the whole loop by hand: drop a file on the local site, run this,
// and read the rewritten setlist line.
//
//   node scripts/inbox-demo.mjs --make-fixture --vault /tmp/fixture-vault --date 2026-11-22
//   node scripts/inbox-demo.mjs --vault /tmp/fixture-vault --publish 2026-11-22   (put that setlist on the local site)
//   node scripts/inbox-demo.mjs --vault /tmp/fixture-vault                        (file whatever is in the inbox)
//
// It runs the real plugin code (stage-web/inbox.ts, ui/publish.ts) with a
// small file-system stand-in for Obsidian's vault.
//
// Safety: it only ever talks to localhost, and it only touches a folder that
// holds the marker file .sb-fixture-vault (written by --make-fixture). It
// cannot file into a real vault or publish to the live site.
import { build } from "esbuild";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { optionalConverterPlugin } from "./plugin-build-options.mjs";
import { buildServiceFromTemplate } from "./service-builder-core.mjs";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const MARKER = ".sb-fixture-vault";
const COLLECTIONS = "Spheres/ST/Collections";

function arg(name, fallback = null) {
	const at = process.argv.indexOf(`--${name}`);
	return at >= 0 && process.argv[at + 1] && !process.argv[at + 1].startsWith("--") ? process.argv[at + 1] : fallback;
}
const flag = (name) => process.argv.includes(`--${name}`);

const vaultDir = arg("vault") ? resolve(arg("vault")) : null;
if (!vaultDir) throw new Error("Pass --vault <folder>: a throwaway fixture vault, never a real one.");
const port = arg("port", "8787");
const site = `http://localhost:${port}`;
const FAKE_HOST = "https://stage.local"; // the plugin insists on HTTPS; requests are rewritten to localhost below

const abs = (path) => join(vaultDir, path);
const write = (path, text) => {
	mkdirSync(dirname(abs(path)), { recursive: true });
	writeFileSync(abs(path), text);
};

// --- make a fixture vault laid out like the real one (role names and public-domain text only) ---
if (flag("make-fixture")) {
	const date = arg("date", "2026-11-22");
	if (existsSync(vaultDir) && readdirSync(vaultDir).length > 0 && !existsSync(abs(MARKER))) {
		throw new Error(`${vaultDir} is not empty and is not a fixture vault. Refusing to write there.`);
	}
	write(MARKER, "A throwaway vault for scripts/inbox-demo.mjs. Safe to delete.\n");
	const templatePath = `${COLLECTIONS}/Setlists/ST Thomas Standard Sunday Order of Service Without Links.md`;
	const template = [
		"- Gathering Music @Band (3 min)",
		"- Welcome @Name (3 min)",
		"- Song 1 @Song Leader Name (3 min)",
		"- Sermon @Preacher Name (17 min)",
		"- Discussion @Preacher Name (15 min)",
		"- Song 2 @Band (3 min)",
		"- Communion @Pastor Name (10 min)",
		"- Song 3 @Band (3 min)",
		"- Song 4 @Band (3 min)",
		"- Song 5 @Band (3 min)",
		"- Kids Questions @Pastor Name (5 min)",
		"- Family News @Volunteer Name (5 min)",
		"- Benediction @Preacher Name (2 min)",
		"- Doxology @Song Leader Name (2 min)",
		""
	].join("\n");
	write(templatePath, template);
	write(`${COLLECTIONS}/Service Assets/Welcome Script.md`, "## Host\nWelcome. We are glad you are here.\n");
	write(`${COLLECTIONS}/Service Assets/Discussion Questions.md`, "1. What stood out to you?\n2. What will you carry into the week?\n");
	write(`${COLLECTIONS}/Service Assets/Communion Liturgy.md`, "## Leader\nThe table is set, and all are welcome.\n");
	write(`${COLLECTIONS}/Songs/ChordPro/Come Thou Fount.chordpro`, "{title: Come Thou Fount}\n{key: D}\n\n{start_of_verse}\n[D]Come Thou fount of [A]ev'ry blessing\n{end_of_verse}\n");
	const plan = buildServiceFromTemplate({
		date,
		type: "Sunday Service",
		templateText: template,
		templatePath,
		setlistsFolder: `${COLLECTIONS}/Setlists`,
		assetsFolder: `${COLLECTIONS}/Service Assets`,
		hasFile: (path) => existsSync(abs(path))
	});
	write(plan.servicePath, plan.serviceText);
	mkdirSync(abs(plan.assetFolder), { recursive: true });
	console.log(`Fixture vault ready: ${vaultDir}`);
	console.log(`Setlist: ${plan.servicePath}`);
	process.exit(0);
}

if (!existsSync(abs(MARKER))) {
	throw new Error(`${vaultDir} has no ${MARKER} marker. This script only works on a fixture vault made with --make-fixture.`);
}

// --- load the real plugin modules, with Obsidian replaced by the test stand-in ---
mkdirSync(join(repo, ".test-build"), { recursive: true });
const entry = join(repo, ".test-build", "inbox-demo-entry.ts");
writeFileSync(entry, [
	'export { TFile } from "obsidian";',
	'export { runInboxPass } from "../src/stage-web/inbox";',
	'export { buildPublishBundle, sendPublishBundle } from "../src/ui/publish";',
	'export { convertMdSong } from "sb-optional:ug2chordpro";',
	""
].join("\n"));
const outfile = join(repo, ".test-build", "inbox-demo.mjs");
await build({
	entryPoints: [entry],
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node20",
	outfile,
	external: ["node:*"],
	alias: { obsidian: join(repo, "test/ui/obsidian-mock.ts") },
	plugins: [optionalConverterPlugin()],
	define: { __STAGE_WEB__: "true" },
	logLevel: "warning"
});
const { TFile, runInboxPass, buildPublishBundle, sendPublishBundle, convertMdSong } = await import(`${pathToFileURL(outfile).href}?t=${Date.now()}`);

// --- a file-system stand-in for the parts of Obsidian's vault the plugin uses ---
function walk(folder = "") {
	const out = [];
	for (const name of readdirSync(abs(folder))) {
		if (name.startsWith(".")) continue;
		const path = folder ? `${folder}/${name}` : name;
		if (statSync(abs(path)).isDirectory()) out.push(...walk(path));
		else out.push(path);
	}
	return out;
}
const fileAt = (path) => (existsSync(abs(path)) ? (statSync(abs(path)).isDirectory() ? { path } : new TFile(path)) : null);
const create = (path, data) => {
	if (existsSync(abs(path))) throw new Error("File already exists.");
	write(path, data);
	return new TFile(path);
};
const LINK_RE = /(!?)\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
const app = {
	vault: {
		getAbstractFileByPath: fileAt,
		getMarkdownFiles: () => walk().filter((path) => path.endsWith(".md")).map((path) => new TFile(path)),
		read: async (file) => readFileSync(abs(file.path), "utf8"),
		cachedRead: async (file) => readFileSync(abs(file.path), "utf8"),
		readBinary: async (file) => {
			const bytes = readFileSync(abs(file.path));
			return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
		},
		create: async (path, text) => create(path, text),
		createBinary: async (path, bytes) => create(path, Buffer.from(bytes)),
		createFolder: async (path) => { mkdirSync(abs(path), { recursive: true }); },
		rename: async (file, to) => {
			if (existsSync(abs(to))) throw new Error("Destination file already exists!");
			mkdirSync(dirname(abs(to)), { recursive: true });
			renameSync(abs(file.path), abs(to));
		},
		process: async (file, change) => {
			const next = change(readFileSync(abs(file.path), "utf8"));
			writeFileSync(abs(file.path), next);
			return next;
		}
	},
	metadataCache: {
		getFileCache: (file) => {
			const links = [];
			const embeds = [];
			let offset = 0;
			readFileSync(abs(file.path), "utf8").split("\n").forEach((text, line) => {
				for (const match of text.matchAll(LINK_RE)) {
					const target = match[2].trim();
					(match[1] ? embeds : links).push({
						link: target,
						displayText: (match[3] ?? target.split("/").pop().replace(/\.[^.]+$/, "")).trim(),
						position: { start: { line, col: match.index, offset: offset + match.index }, end: { line, col: match.index + match[0].length, offset: offset + match.index + match[0].length } }
					});
				}
				offset += text.length + 1;
			});
			return { links, embeds };
		},
		getFirstLinkpathDest: (link) => {
			if (existsSync(abs(link))) return new TFile(link);
			const found = walk().find((path) => path.endsWith(`/${link}`) || path.replace(/\.md$/, "").endsWith(`/${link}`));
			return found ? new TFile(found) : null;
		}
	}
};

// --- the network: the plugin's requests, pointed at localhost only ---
function devToken() {
	const match = readFileSync(join(repo, "web", ".dev.vars"), "utf8").match(/^PUBLISH_TOKEN\s*=\s*"?([^"\n]+)"?\s*$/m);
	if (!match) throw new Error("web/.dev.vars has no PUBLISH_TOKEN.");
	return match[1];
}
async function request(req) {
	if (!req.url.startsWith(FAKE_HOST)) throw new Error(`Refusing to call ${req.url}: this script only talks to localhost.`);
	const response = await fetch(site + req.url.slice(FAKE_HOST.length), {
		method: req.method,
		headers: { ...(req.headers ?? {}), ...(req.contentType ? { "Content-Type": req.contentType } : {}) },
		body: req.body
	});
	const arrayBuffer = await response.arrayBuffer();
	const text = new TextDecoder().decode(arrayBuffer);
	let json;
	try { json = JSON.parse(text); } catch { json = undefined; }
	return { status: response.status, text, json, arrayBuffer };
}
const token = devToken();
const publish = async (setlist) => sendPublishBundle(FAKE_HOST, token, await buildPublishBundle(app, setlist), request);

const publishDate = arg("publish");
if (publishDate) {
	const setlist = app.vault.getMarkdownFiles().find((file) => file.path.startsWith(`${COLLECTIONS}/Setlists/${publishDate} `));
	if (!setlist) throw new Error(`No setlist dated ${publishDate} in the fixture vault.`);
	const sent = await publish(setlist);
	console.log(`Published ${setlist.basename} to ${site}: ${sent.elements} items, ${sent.assets} files.`);
	process.exit(0);
}

// --- the filing pass ---
const logPath = join(vaultDir, ".obsidian", "plugins", "stage-binder", "staff-uploads-log.jsonl");
mkdirSync(dirname(logPath), { recursive: true });
const result = await runInboxPass({
	app,
	host: FAKE_HOST,
	token,
	setlistsFolder: `${COLLECTIONS}/Setlists`,
	songsFolder: `${COLLECTIONS}/Songs`,
	folders: {
		assets: `${COLLECTIONS}/Service Assets`,
		songsChordPro: `${COLLECTIONS}/Songs/ChordPro`,
		songsPdf: `${COLLECTIONS}/Songs/PDF`,
		songsText: `${COLLECTIONS}/Songs/Text`
	},
	filed: new Set(existsSync(logPath) ? readFileSync(logPath, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line).id) : []),
	log: async (entry) => writeFileSync(logPath, `${JSON.stringify(entry)}\n`, { flag: "a" }),
	republish: async (setlist) => { await publish(setlist); },
	convertMdSong,
	request,
	scan: true
});

if (result.filed.length === 0) console.log("Nothing was filed.");
for (const entry of result.filed) {
	console.log(`\n${entry.summary}`);
	console.log(`  filed at:  ${entry.path}`);
	if (entry.archived) console.log(`  archived:  ${entry.archived}`);
	console.log(`  before:    ${entry.lineBefore ?? "(new line)"}`);
	console.log(`  after:     ${entry.lineAfter}`);
}
for (const path of result.republished) console.log(`\nRepublished ${path} to ${site}.`);
for (const entry of result.waiting) console.log(`Waiting: ${entry.reason}`);
for (const problem of result.problems) console.log(`Problem: ${problem}`);
console.log(`\nLog: ${logPath}`);
