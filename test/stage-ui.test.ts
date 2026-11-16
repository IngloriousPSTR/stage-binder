// Plugin-side tests for multiple sets and the weekly template, run with the
// Obsidian mock by scripts/run-ui-tests.mjs next to ui.test.ts.
import assert from "node:assert/strict";
import test from "node:test";
import { Notice, TFile } from "./ui/obsidian-mock";
import "./ui/setup-dom";

/** A vault of notes with no links: enough for the publish builders. */
function vaultApp(notes: Record<string, string>): any {
	const files = Object.keys(notes).map((path) => new TFile(path));
	return {
		vault: {
			getMarkdownFiles: () => files.filter((file) => file.extension === "md"),
			cachedRead: async (file: TFile) => notes[file.path] ?? "",
			readBinary: async () => new ArrayBuffer(0)
		},
		metadataCache: {
			getFileCache: () => ({ links: [], embeds: [] }),
			getFirstLinkpathDest: () => null
		}
	};
}

const service = (date: string, extra = "") => `---\ndate: ${date}\nstart: 10:00 AM\n---\n- Welcome @Host (3 min)\n- Sermon @Preacher (17 min)\n${extra}`;

test("publish upcoming builds one bundle per dated setlist in the window, top folder only", async () => {
	const { buildUpcomingPlan } = await import("../src/stage-web/upcoming");
	const app = vaultApp({
		"Church/Setlists/2026-10-25 Sunday Service.md": service("2026-10-25"),
		"Church/Setlists/2026-11-08 Sunday Service.md": service("2026-11-08"),
		"Church/Setlists/2026-11-15 Sunday Service.md": service("2026-11-15"),
		"Church/Setlists/2026-11-18 Prayer and Practice.md": service("2026-11-18"),
		"Church/Setlists/2026-11-18 Prayer and Practice Handout.md": service("2026-11-18"),
		"Church/Setlists/2026-11-22 Sunday Service.md": "---\ndate: 2026-11-22\n---\nNothing listed yet.",
		"Church/Setlists/Standard Order.md": "- Welcome",
		"Church/Setlists/Archive/2026-11-15 Sunday Service.md": service("2026-11-15"),
		"Church/Other/2026-11-15 Notes.md": service("2026-11-15")
	});
	const plan = await buildUpcomingPlan(app, "/Church/Setlists/", "2026-11-15", 14, 35);
	assert.deepEqual(plan.bundles.map((entry) => entry.bundle.set.service.date), ["2026-11-08", "2026-11-15", "2026-11-18"]);
	assert.deepEqual(plan.bundles.map((entry) => entry.path), [
		"Church/Setlists/2026-11-08 Sunday Service.md",
		"Church/Setlists/2026-11-15 Sunday Service.md",
		"Church/Setlists/2026-11-18 Prayer and Practice.md"
	]);
	assert.equal(plan.notes.length, 2);
	assert.match(plan.notes[0], /Prayer and Practice Handout: skipped/);
	assert.match(plan.notes[1], /2026-11-22 Sunday Service: not published/);
});

test("publish upcoming sends one PUT per set, shares assets, and one failure does not stop the rest", async () => {
	const { buildUpcomingPlan, sendUpcomingBundles } = await import("../src/stage-web/upcoming");
	const app = vaultApp({
		"Setlists/2026-11-15 Sunday Service.md": service("2026-11-15"),
		"Setlists/2026-11-22 Sunday Service.md": service("2026-11-22"),
		"Setlists/2026-11-29 Sunday Service.md": service("2026-11-29")
	});
	const plan = await buildUpcomingPlan(app, "Setlists", "2026-11-15", 14, 35);
	const pdf = { name: "Doxology.pdf", contentType: "application/pdf", body: new ArrayBuffer(8) };
	for (const entry of plan.bundles) entry.bundle.assets.push({ ...pdf });

	const calls: string[] = [];
	const stored = new Map<string, unknown>();
	const result = await sendUpcomingBundles("https://stage.example", "secret", plan.bundles, async (request) => {
		calls.push(`${request.method} ${request.url.replace("https://stage.example", "")}`);
		assert.equal(request.method === "GET" || request.headers?.Authorization === "Bearer secret", true);
		if (request.url.endsWith("/api/set/2026-11-22") && request.method === "PUT") return { status: 500, text: "boom" };
		if (request.method === "PUT" && typeof request.body === "string") stored.set(request.url, JSON.parse(request.body));
		if (request.method === "GET") return { status: 200, text: "", json: stored.get(request.url) };
		return { status: 200, text: "ok", json: { ok: true } };
	});
	assert.deepEqual(calls, [
		"PUT /api/asset/Doxology.pdf",
		"PUT /api/set/2026-11-15",
		"GET /api/set/2026-11-15",
		"PUT /api/set/2026-11-22",
		"PUT /api/set/2026-11-29",
		"GET /api/set/2026-11-29"
	]);
	assert.deepEqual(result.published.map((entry) => entry.date), ["2026-11-15", "2026-11-29"]);
	assert.deepEqual(result.failed.map((entry) => entry.date), ["2026-11-22"]);
	assert.match(result.failed[0].message, /Publish set failed \(500\)/);
	assert.equal(calls.some((call) => call.includes("/api/set/current")), false);
});

test("unpublish deletes exactly one dated set and refuses unsafe input", async () => {
	const { sendUnpublish } = await import("../src/stage-web/upcoming");
	const calls: Array<{ method: string; url: string; auth?: string }> = [];
	const ok = async (request: any) => {
		calls.push({ method: request.method, url: request.url, auth: request.headers?.Authorization });
		return { status: 200, text: "", json: { ok: true, existed: true } };
	};
	assert.deepEqual(await sendUnpublish("https://stage.example/", " secret ", "2026-11-15", ok), { existed: true });
	assert.deepEqual(calls, [{ method: "DELETE", url: "https://stage.example/api/set/2026-11-15", auth: "Bearer secret" }]);
	assert.deepEqual(
		await sendUnpublish("https://stage.example", "secret", "2026-11-15", async () => ({ status: 200, text: "", json: { existed: false } })),
		{ existed: false }
	);
	await assert.rejects(sendUnpublish("http://stage.example", "secret", "2026-11-15", ok), /HTTPS/);
	await assert.rejects(sendUnpublish("https://stage.example", "", "2026-11-15", ok), /token/);
	await assert.rejects(sendUnpublish("https://stage.example", "secret", "current", ok), /YYYY-MM-DD/);
	await assert.rejects(sendUnpublish("https://stage.example", "secret", "2026-11-15", async () => ({ status: 401, text: "unauthorized" })), /Unpublish 2026-11-15 failed \(401\)/);
	assert.equal(calls.length, 1);
});

test("the web-stage commands register only through the build-flag hook", async () => {
	const { registerStageWeb } = await import("../src/stage-web/register");
	const commands: Array<{ id: string; name: string }> = [];
	const ready: Array<() => void> = [];
	const intervals: number[] = [];
	registerStageWeb({
		app: { workspace: { onLayoutReady: (callback: () => void) => ready.push(callback) }, vault: { adapter: {} } },
		settings: { inboxPollSeconds: 60 },
		addCommand: (command: { id: string; name: string }) => commands.push(command),
		registerInterval: (id: number) => { intervals.push(id); window.clearInterval(id); return id; },
		getPublishToken: () => null,
		hasPublishToken: () => false
	} as never);
	assert.deepEqual(commands.map((command) => [command.id, command.name]), [
		["publish-upcoming-sets", "Publish upcoming sets"],
		["unpublish-set-web", "Unpublish set from web"],
		["file-staff-uploads", "File staff uploads now"]
	]);
	// The inbox check starts with Obsidian and repeats; without a token it does nothing.
	assert.equal(ready.length, 1);
	assert.equal(intervals.length, 1);
	ready[0]();
});

// --- Weekly template -----------------------------------------------------------
import { SERVICE_TEMPLATE_DEFAULTS } from "../src/core/service-template";

const ST = "Spheres/ST/Collections";
const standardOrder = [
	"- Gathering Music @Band (3 min)",
	"- Welcome @Name (3 min)",
	"- Song 1 @Band (3 min)",
	"- Sermon @Preacher Name (17 min)",
	"- Discussion @Preacher Name (15 min)",
	"- Communion @Pastor Name (10 min)",
	"- Benediction @Preacher Name (2 min)"
].join("\n");

/** An in-memory vault with the two calls that write: create (refuses to replace) and createFolder. */
function memoryVault(initial: Record<string, string>): any {
	const text = new Map(Object.entries(initial));
	const files = new Map([...text.keys()].map((path) => [path, new TFile(path)]));
	const folders = new Set<string>();
	const writes: string[] = [];
	return {
		text,
		folders,
		writes,
		vault: {
			getAbstractFileByPath: (path: string) => files.get(path) ?? (folders.has(path) ? { path } : null),
			getMarkdownFiles: () => [...files.values()].filter((file) => file.extension === "md"),
			cachedRead: async (file: TFile) => text.get(file.path) ?? "",
			create: async (path: string, data: string) => {
				if (files.has(path)) throw new Error("File already exists.");
				writes.push(path);
				text.set(path, data);
				files.set(path, new TFile(path));
				return files.get(path);
			},
			createFolder: async (path: string) => {
				if (folders.has(path)) throw new Error("Folder already exists.");
				folders.add(path);
			}
		}
	};
}

const templateSettings = (extra = {}) => ({ ...SERVICE_TEMPLATE_DEFAULTS, setlistsFolder: `${ST}/Setlists`, serviceTemplateNote: "Standard Order", ...extra });
const fixtureVault = (extra: Record<string, string> = {}) => memoryVault({
	[`${ST}/Setlists/Standard Order.md`]: standardOrder,
	[`${ST}/Service Assets/Welcome Script.md`]: "Welcome!",
	[`${ST}/Service Assets/Discussion Questions.md`]: "1. What stood out?",
	[`${ST}/Service Assets/Communion Liturgy.md`]: "The table is set.",
	...extra
});

test("new service from template writes the setlist, links the weekly scripts, and makes the assets folder", async () => {
	const { createServiceFromTemplate } = await import("../src/ui/new-service");
	const app = fixtureVault();
	const result = await createServiceFromTemplate(app, templateSettings(), "2026-11-22", "Sunday Service");
	assert.deepEqual(result, {
		created: true,
		path: `${ST}/Setlists/2026-11-22 Sunday Service.md`,
		assetFolder: `${ST}/Service Assets/2026-11-22 Sunday Service`,
		warnings: []
	});
	const note = app.text.get(result.path);
	assert.match(note, /^---\ntitle: 2026-11-22 Sunday Service\ndate: 2026-11-22\nstart: 10:00 AM\n/);
	assert.match(note, /generated: stage-binder-service-builder\nsource: Spheres\/ST\/Collections\/Setlists\/Standard Order\.md/);
	assert.ok(note.includes(`- ![[${ST}/Service Assets/Welcome Script.md|Welcome]] @Name (3 min)`));
	assert.ok(note.includes(`- ![[${ST}/Service Assets/Discussion Questions.md|Discussion]] @Preacher Name (15 min)`));
	assert.ok(note.includes(`- ![[${ST}/Service Assets/Communion Liturgy.md|Communion]] @Pastor Name (10 min)`));
	assert.ok(note.includes("- Sermon @Preacher Name (17 min)"));
	assert.ok(app.folders.has(`${ST}/Service Assets/2026-11-22 Sunday Service`));

	const midweek = await createServiceFromTemplate(app, templateSettings(), "2026-11-18", "Prayer and Practice");
	assert.equal(midweek.path, `${ST}/Setlists/2026-11-18 Prayer and Practice.md`);
	assert.ok(app.folders.has(`${ST}/Service Assets/2026-11-18 Prayer and Practice`));
	await assert.rejects(createServiceFromTemplate(app, templateSettings(), "2026-02-30", "Sunday Service"), /real date/);
});

test("new service from template never overwrites an existing setlist", async () => {
	const { createServiceFromTemplate } = await import("../src/ui/new-service");
	const path = `${ST}/Setlists/2026-11-22 Sunday Service.md`;
	const filled = "---\ndate: 2026-11-22\n---\n- ![[Sermon.pdf|Sermon]] @Pastor (20 min)\n";
	const app = fixtureVault({ [path]: filled });
	const result = await createServiceFromTemplate(app, templateSettings(), "2026-11-22", "Sunday Service");
	assert.equal(result.created, false);
	assert.equal(app.text.get(path), filled);
	assert.deepEqual(app.writes, []);
	assert.equal(app.folders.size, 0, "nothing else is created either");

	// The note is not in the index yet (still syncing), but the file is there: create refuses, nothing is lost.
	const racing = fixtureVault({ [path]: filled });
	const lookup = racing.vault.getAbstractFileByPath;
	let hidden = true;
	racing.vault.getAbstractFileByPath = (wanted: string) => (wanted === path && hidden ? null : lookup(wanted));
	const original = racing.vault.create;
	racing.vault.create = async (...args: [string, string]) => { hidden = false; return original(...args); };
	const raced = await createServiceFromTemplate(racing, templateSettings(), "2026-11-22", "Sunday Service");
	assert.equal(raced.created, false);
	assert.equal(racing.text.get(path), filled);
});

test("a missing standard order note or weekly script is reported, not fatal", async () => {
	const { createServiceFromTemplate } = await import("../src/ui/new-service");
	const app = memoryVault({ "Setlists/readme.md": "" });
	const result = await createServiceFromTemplate(app, { ...SERVICE_TEMPLATE_DEFAULTS, setlistsFolder: "Setlists" }, "2026-11-22", "Sunday Service");
	assert.equal(result.created, true);
	assert.equal(result.assetFolder, "Service Assets/2026-11-22 Sunday Service");
	assert.equal(result.warnings.length, 4);
	assert.match(result.warnings[0], /used the built-in order/);
	const note = app.text.get("Setlists/2026-11-22 Sunday Service.md");
	assert.match(note, /\n- Welcome @Name \(3 min\)\n/);
	assert.doesNotMatch(note, /\[\[/);
});

test("keeping upcoming Sundays creates only the missing ones and is off by default", async () => {
	const { ensureUpcomingSundays, runAutoCreateSundays } = await import("../src/ui/new-service");
	const existing = `${ST}/Setlists/2026-11-15 Sunday Service.md`;
	const app = fixtureVault({ [existing]: "---\ndate: 2026-11-15\n---\n- Welcome\n" });
	const settings = templateSettings();

	await runAutoCreateSundays({ app, settings } as never);
	assert.deepEqual(app.writes, [], "the setting is off until someone turns it on");

	const created = await ensureUpcomingSundays(app, settings, "2026-11-15");
	assert.deepEqual(created.map((entry) => entry.path), [`${ST}/Setlists/2026-11-22 Sunday Service.md`]);
	assert.equal(app.text.get(existing), "---\ndate: 2026-11-15\n---\n- Welcome\n");
	assert.deepEqual(await ensureUpcomingSundays(app, settings, "2026-11-15"), [], "a second run has nothing to do");

	const more = await ensureUpcomingSundays(app, { ...settings, autoCreateSundayCount: 4 }, "2026-11-16");
	assert.deepEqual(more.map((entry) => entry.path.split("/").pop()), ["2026-11-29 Sunday Service.md", "2026-12-06 Sunday Service.md", "2026-12-13 Sunday Service.md"]);

	await runAutoCreateSundays({ app, settings: { ...settings, autoCreateSundays: true, autoCreateSundayCount: 6 } } as never);
	const { nextSundays } = await import("../src/core/service-template");
	const { localISODate } = await import("../src/core/upcoming");
	for (const date of nextSundays(localISODate(new Date()), 6)) {
		assert.ok(app.text.has(`${ST}/Setlists/${date} Sunday Service.md`), `turned on, it covers ${date}`);
	}
});

test("the template command registers in every build and checks for Sundays at start-up", async () => {
	const { registerServiceTemplate } = await import("../src/ui/new-service");
	const commands: string[] = [];
	const ready: Array<() => void> = [];
	const intervals: number[] = [];
	const app = fixtureVault();
	app.workspace = { onLayoutReady: (callback: () => void) => ready.push(callback) };
	const plugin = {
		app,
		settings: templateSettings({ autoCreateSundays: true, autoCreateSundayCount: 1 }),
		addCommand: (command: { id: string; name: string }) => commands.push(`${command.id}|${command.name}`),
		registerInterval: (id: number) => { intervals.push(id); window.clearInterval(id); return id; }
	};
	registerServiceTemplate(plugin as never);
	assert.deepEqual(commands, ["new-service-from-template|New service from template"]);
	assert.equal(ready.length, 1);
	assert.equal(intervals.length, 1);
	ready[0]();
	await new Promise((resolve) => setTimeout(resolve, 0));
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.equal(app.writes.length, 1);
	assert.match(app.writes[0], /\d{4}-\d{2}-\d{2} Sunday Service\.md$/);
	ready[0](); // the same day again: no second pass
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.equal(app.writes.length, 1);
});

// --- Staff uploads: the inbox pass --------------------------------------------------
import type { InboxUpload } from "../src/core/inbox-filing";
import type { FilingLogEntry, InboxRequest, InboxResponse } from "../src/stage-web/inbox";

const SETLIST_PATH = `${ST}/Setlists/2026-11-22 Sunday Service.md`;
const DATE_FOLDER = `${ST}/Service Assets/2026-11-22 Sunday Service`;
const inboxSetlist = [
	"---", "date: 2026-11-22", "start: 10:00 AM", "---", "",
	"- Welcome @Name (3 min)",
	"- Song 1 @Band (3 min)",
	"- Sermon @Preacher Name (17 min)",
	"- Benediction @Preacher Name (2 min)",
	""
].join("\n");

/** An in-memory vault with the calls the filing pass makes. Text and binary files, folders, rename. */
function filingVault(initial: Record<string, string | Uint8Array>): any {
	const data = new Map<string, string | Uint8Array>(Object.entries(initial));
	const files = new Map([...data.keys()].map((path) => [path, new TFile(path)]));
	const folders = new Set<string>();
	const put = (path: string, value: string | Uint8Array) => {
		if (files.has(path)) throw new Error("File already exists.");
		data.set(path, value);
		files.set(path, new TFile(path));
		return files.get(path);
	};
	return {
		data,
		folders,
		vault: {
			getAbstractFileByPath: (path: string) => files.get(path) ?? (folders.has(path) ? { path } : null),
			getMarkdownFiles: () => [...files.values()].filter((file) => file.extension === "md"),
			read: async (file: TFile) => String(data.get(file.path) ?? ""),
			create: async (path: string, text: string) => put(path, text),
			createBinary: async (path: string, bytes: ArrayBuffer) => put(path, new Uint8Array(bytes)),
			createFolder: async (path: string) => { folders.add(path); },
			rename: async (file: TFile, to: string) => {
				if (files.has(to)) throw new Error("Destination file already exists!");
				data.set(to, data.get(file.path)!);
				data.delete(file.path);
				files.delete(file.path);
				files.set(to, new TFile(to));
			},
			process: async (file: TFile, change: (text: string) => string) => {
				const next = change(String(data.get(file.path) ?? ""));
				data.set(file.path, next);
				return next;
			}
		}
	};
}

const waiting = (extra: Partial<InboxUpload> = {}): InboxUpload => ({
	id: "aaaaaaaaaaaa", date: "2026-11-22", slot: "Sermon", slotIndex: 2, song: false, songOrdinal: 0, mode: "replace",
	category: "", name: "Preacher", filename: "Sermon draft.pdf", ext: "pdf", bytes: 9, time: "2026-11-15T20:00:00.000Z", ...extra
});
const bytesOf = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

/** A stand-in for the site's inbox API, recording every call in order. */
function inboxSite(items: InboxUpload[], files: Record<string, string> = {}) {
	const calls: string[] = [];
	const left = new Map(items.map((item) => [item.id, item]));
	const request = async (req: InboxRequest): Promise<InboxResponse> => {
		const path = req.url.replace("https://stage.example", "");
		calls.push(`${req.method} ${path}`);
		if (req.headers.Authorization !== "Bearer secret") return { status: 401 };
		if (path === "/api/inbox" || path === "/api/inbox?scan=1") return { status: 200, json: { items: [...left.values()] } };
		const id = path.split("/").pop()!;
		if (req.method === "DELETE") return { status: 200, json: { ok: true, existed: left.delete(id) } };
		return left.has(id) ? { status: 200, arrayBuffer: bytesOf(files[id] ?? "%PDF-1.7\n") } : { status: 404 };
	};
	return { calls, left, request };
}

function inboxDeps(app: any, site: ReturnType<typeof inboxSite>, extra: Record<string, unknown> = {}) {
	const log: FilingLogEntry[] = [];
	const deps = {
		app,
		host: "https://stage.example",
		token: "secret",
		setlistsFolder: `${ST}/Setlists`,
		songsFolder: `${ST}/Songs`,
		folders: {
			assets: `${ST}/Service Assets`, songsChordPro: `${ST}/Songs/ChordPro`, songsPdf: `${ST}/Songs/PDF`, songsText: `${ST}/Songs/Text`
		},
		filed: new Set<string>(),
		log: async (entry: FilingLogEntry) => { log.push(entry); },
		republish: async (setlist: TFile) => { site.calls.push(`REPUBLISH ${setlist.basename}`); },
		request: site.request,
		now: () => new Date(2026, 10, 15, 12, 30, 0),
		...extra
	};
	return { deps, log };
}

test("an inbox pass files the upload, rewrites the setlist line, republishes, then clears the inbox", async () => {
	const { runInboxPass } = await import("../src/stage-web/inbox");
	const app = filingVault({ [SETLIST_PATH]: inboxSetlist });
	const site = inboxSite([waiting()]);
	const { deps, log } = inboxDeps(app, site);
	const result = await runInboxPass(deps);

	const path = `${DATE_FOLDER}/2026-11-22 Sermon.pdf`;
	assert.deepEqual(new TextDecoder().decode(app.data.get(path)), "%PDF-1.7\n");
	assert.equal(app.data.get(SETLIST_PATH), inboxSetlist.replace("- Sermon @Preacher Name (17 min)", `- ![[${path}|Sermon]] @Preacher (17 min)`));
	assert.deepEqual(site.calls, [
		"GET /api/inbox",
		"GET /api/inbox/aaaaaaaaaaaa",
		"REPUBLISH 2026-11-22 Sunday Service",
		"DELETE /api/inbox/aaaaaaaaaaaa"
	]);
	assert.equal(result.filed.length, 1);
	assert.deepEqual(result.republished, [SETLIST_PATH]);
	assert.deepEqual(log, [{
		time: new Date(2026, 10, 15, 12, 30, 0).toISOString(), id: "aaaaaaaaaaaa", date: "2026-11-22", slot: "Sermon", mode: "replace",
		name: "Preacher", filename: "Sermon draft.pdf", path, setlist: SETLIST_PATH, matched: true, archived: null,
		lineBefore: "- Sermon @Preacher Name (17 min)", lineAfter: `- ![[${path}|Sermon]] @Preacher (17 min)`,
		summary: "Sermon draft.pdf from Preacher: filed on Sermon."
	}]);
	assert.ok(deps.filed.has("aaaaaaaaaaaa"));
	// Nothing was written outside the service folder and the setlist.
	assert.deepEqual([...app.data.keys()].sort(), [path, SETLIST_PATH].sort());
});

test("a replaced file is moved to Archive with a timestamp, never overwritten", async () => {
	const { runInboxPass } = await import("../src/stage-web/inbox");
	const path = `${DATE_FOLDER}/2026-11-22 Sermon.pdf`;
	const linked = inboxSetlist.replace("- Sermon @Preacher Name (17 min)", `- ![[${path}|Sermon]] @Preacher (17 min)`);
	const app = filingVault({ [SETLIST_PATH]: linked, [path]: "first draft" });
	const { deps, log } = inboxDeps(app, inboxSite([waiting()], { aaaaaaaaaaaa: "%PDF-second" }));
	await runInboxPass(deps);
	const archived = `${DATE_FOLDER}/Archive/2026-11-22 Sermon 20261115-123000.pdf`;
	assert.equal(app.data.get(archived), "first draft");
	assert.equal(new TextDecoder().decode(app.data.get(path)), "%PDF-second");
	assert.equal(app.data.get(SETLIST_PATH), linked); // same link, same person
	assert.equal(log[0].archived, archived);
});

test("a same-title song is saved beside the library chart: the chart, and every other setlist, stay untouched", async () => {
	const { runInboxPass } = await import("../src/stage-web/inbox");
	const library = `${ST}/Songs/ChordPro/Amazing Grace.chordpro`;
	const libraryPdf = `${ST}/Songs/PDF/Amazing Grace/Amazing Grace.pdf`;
	const otherPath = `${ST}/Setlists/2026-11-29 Sunday Service.md`;
	const other = `---\ndate: 2026-11-29\n---\n\n- [[${library}|Amazing Grace]] @Band (3 min)\n`;
	const linked = inboxSetlist.replace("- Song 1 @Band (3 min)", `- [[${library}|Amazing Grace]] @Band (3 min)`);
	const app = filingVault({ [SETLIST_PATH]: linked, [otherPath]: other, [library]: "{title: Amazing Grace}\n[G]the shared chart", [libraryPdf]: "shared pdf" });
	const song = { slot: "Amazing Grace", slotIndex: 1, song: true, songOrdinal: 1, name: "Song Leader" };
	const site = inboxSite([
		waiting({ ...song, filename: "Amazing Grace.chordpro", ext: "chordpro" }),
		waiting({ ...song, id: "bbbbbbbbbbbb", time: "2026-11-15T20:05:00.000Z", mode: "after", filename: "Amazing Grace.pdf", ext: "pdf" })
	], { aaaaaaaaaaaa: "{title: Amazing Grace}\n[A]a new key", bbbbbbbbbbbb: "%PDF-new" });
	const { deps, log } = inboxDeps(app, site);
	const passed = await runInboxPass(deps);
	assert.deepEqual(passed.problems, []);

	const dated = `${ST}/Songs/ChordPro/Amazing Grace (2026-11-22).chordpro`;
	const datedPdf = `${ST}/Songs/PDF/Amazing Grace/Amazing Grace (2026-11-22).pdf`;
	assert.equal(app.data.get(dated), "{title: Amazing Grace}\n[A]a new key");
	assert.equal(new TextDecoder().decode(app.data.get(datedPdf)), "%PDF-new");
	// The shared files are exactly where and what they were, and nothing went to an Archive folder.
	assert.equal(app.data.get(library), "{title: Amazing Grace}\n[G]the shared chart");
	assert.equal(app.data.get(libraryPdf), "shared pdf");
	assert.equal(app.data.get(otherPath), other);
	assert.deepEqual([...app.data.keys()].filter((path) => path.includes("/Archive/")), []);
	assert.deepEqual(log.map((entry) => entry.archived), [null, null]);
	// Only this setlist's line moved to the new file.
	assert.deepEqual(String(app.data.get(SETLIST_PATH)).split("\n").slice(6, 8), [
		`- [[${dated}|Amazing Grace]] @Band (3 min)`,
		`- [[${datedPdf}|Amazing Grace]] @Band`
	]);
	assert.match(log[0].summary, /saved beside it as Amazing Grace \(2026-11-22\)\.chordpro/);
});

test("two uploads for one set are filed in order and the set republishes once", async () => {
	const { runInboxPass } = await import("../src/stage-web/inbox");
	const app = filingVault({ [SETLIST_PATH]: inboxSetlist });
	const site = inboxSite([
		waiting({ id: "bbbbbbbbbbbb", time: "2026-11-15T20:05:00.000Z", slot: "Song 1", slotIndex: 1, song: true, songOrdinal: 1, name: "Song Leader", filename: "Come Thou Fount.chordpro", ext: "chordpro" }),
		waiting({ mode: "after", filename: "Response.md", ext: "md", name: "Reader" })
	], { bbbbbbbbbbbb: "{title: Come Thou Fount}\n[D]Come thou fount", aaaaaaaaaaaa: "Thanks be to God." });
	const { deps } = inboxDeps(app, site);
	const result = await runInboxPass(deps);
	assert.deepEqual(result.filed.map((entry) => entry.id), ["aaaaaaaaaaaa", "bbbbbbbbbbbb"]);
	assert.equal(app.data.get(`${ST}/Songs/ChordPro/Come Thou Fount.chordpro`), "{title: Come Thou Fount}\n[D]Come thou fount");
	assert.equal(app.data.get(`${DATE_FOLDER}/2026-11-22 Response.md`), "Thanks be to God.");
	assert.deepEqual(String(app.data.get(SETLIST_PATH)).split("\n").slice(5, 10), [
		"- Welcome @Name (3 min)",
		`- [[${ST}/Songs/ChordPro/Come Thou Fount.chordpro|Come Thou Fount]] @Band (3 min)`,
		"- Sermon @Preacher Name (17 min)",
		`- ![[${DATE_FOLDER}/2026-11-22 Response.md|Response]] @Reader`,
		"- Benediction @Preacher Name (2 min)"
	]);
	assert.deepEqual(site.calls.filter((call) => !call.startsWith("GET")), [
		"REPUBLISH 2026-11-22 Sunday Service", "DELETE /api/inbox/aaaaaaaaaaaa", "DELETE /api/inbox/bbbbbbbbbbbb"
	]);
});

test("a Markdown song becomes a chart when the converter is in the build, and stays Markdown without it", async () => {
	const { runInboxPass } = await import("../src/stage-web/inbox");
	const song = waiting({ slot: "Song 1", slotIndex: 1, song: true, songOrdinal: 1, filename: "Amazing Grace.md", ext: "md" });
	const tab = "G      C\nAmazing grace";

	const plain = filingVault({ [SETLIST_PATH]: inboxSetlist });
	await runInboxPass(inboxDeps(plain, inboxSite([song], { aaaaaaaaaaaa: tab }), { convertMdSong: null }).deps);
	assert.equal(plain.data.get(`${ST}/Songs/Text/Amazing Grace.md`), tab);

	const converted = filingVault({ [SETLIST_PATH]: inboxSetlist });
	const convertMdSong = (text: string) => `{title: Amazing Grace}\n[G]Amazing [C]grace (${text.length})`;
	await runInboxPass(inboxDeps(converted, inboxSite([song], { aaaaaaaaaaaa: tab }), { convertMdSong }).deps);
	assert.equal(converted.data.get(`${ST}/Songs/ChordPro/Amazing Grace.chordpro`), convertMdSong(tab));
	assert.match(String(converted.data.get(SETLIST_PATH)), /- \[\[.*Songs\/ChordPro\/Amazing Grace\.chordpro\|Amazing Grace\]\] @Band \(3 min\)/);

	// Markdown on a spoken row is a script: the converter is not asked.
	const script = filingVault({ [SETLIST_PATH]: inboxSetlist });
	await runInboxPass(inboxDeps(script, inboxSite([waiting({ filename: "Sermon.md", ext: "md" })], { aaaaaaaaaaaa: "# Sermon" }), { convertMdSong: () => { throw new Error("not for scripts"); } }).deps);
	assert.equal(script.data.get(`${DATE_FOLDER}/2026-11-22 Sermon.md`), "# Sermon");
});

test("an upload already filed is never filed twice: a retry only republishes and clears it", async () => {
	const { runInboxPass, filedIdsFromLog } = await import("../src/stage-web/inbox");
	const app = filingVault({ [SETLIST_PATH]: inboxSetlist });
	const site = inboxSite([waiting()]);
	const { deps, log } = inboxDeps(app, site, { filed: filedIdsFromLog('{"id":"aaaaaaaaaaaa"}\nnot json\n\n{"id":"cccccccccccc"}\n') });
	const result = await runInboxPass(deps);
	assert.equal(result.filed.length, 0);
	assert.equal(log.length, 0);
	assert.equal(app.data.get(SETLIST_PATH), inboxSetlist);
	assert.deepEqual(site.calls, ["GET /api/inbox", "REPUBLISH 2026-11-22 Sunday Service", "DELETE /api/inbox/aaaaaaaaaaaa"]);
});

test("when republishing fails the pending copy stays on the site for a few tries, then the inbox is cleared", async () => {
	const { runInboxPass, MAX_REPUBLISH_TRIES } = await import("../src/stage-web/inbox");
	const app = filingVault({ [SETLIST_PATH]: inboxSetlist });
	const site = inboxSite([waiting()]);
	const republishFailures = new Map<string, number>();
	const { deps, log } = inboxDeps(app, site, { republishFailures, republish: async () => { throw new Error("offline"); } });
	for (let attempt = 1; attempt < MAX_REPUBLISH_TRIES; attempt++) {
		const result = await runInboxPass(deps);
		assert.deepEqual(result.problems, ["Republishing 2026-11-22 Sunday Service failed: offline"]);
		assert.equal(site.left.size, 1, `still waiting after try ${attempt}`);
	}
	await runInboxPass(deps);
	assert.equal(site.left.size, 0);
	assert.equal(log.length, 1); // filed exactly once through all of it
});

test("an upload with no setlist or a failed download waits; a refused token stops the pass", async () => {
	const { runInboxPass } = await import("../src/stage-web/inbox");
	const app = filingVault({ [SETLIST_PATH]: inboxSetlist });
	const site = inboxSite([waiting({ date: "2026-11-29" }), waiting({ id: "bbbbbbbbbbbb" })]);
	const request = async (req: InboxRequest) => (req.method === "GET" && req.url.endsWith("/bbbbbbbbbbbb") ? { status: 500 } : site.request(req));
	const { deps } = inboxDeps(app, site, { request });
	const result = await runInboxPass(deps);
	assert.deepEqual(result.waiting, [
		{ id: "aaaaaaaaaaaa", reason: `No setlist note dated 2026-11-29 in ${ST}/Setlists.` },
		{ id: "bbbbbbbbbbbb", reason: "Downloading Sermon draft.pdf failed (500)." }
	]);
	assert.equal(app.data.size, 1);
	assert.equal(site.left.size, 2);

	await assert.rejects(runInboxPass({ ...deps, token: "wrong", request: site.request }), /inbox failed \(401\)/);
	await assert.rejects(runInboxPass({ ...deps, host: "http://stage.example" }), /HTTPS/);
	await assert.rejects(runInboxPass({ ...deps, token: " " }), /token/);
});

test("filing is off on every device, token or not, until someone turns it on; the hint shows once", async () => {
	const { inboxFilingEnabled, setInboxFilingEnabled, inboxLogPath, noticeFilingHint, FILING_HINT } = await import("../src/stage-web/register");
	const local = new Map<string, unknown>();
	const plugin = (token: boolean) => ({
		app: {
			loadLocalStorage: (key: string) => local.get(key) ?? null,
			saveLocalStorage: (key: string, value: unknown) => local.set(key, value),
			vault: { configDir: ".obsidian" }
		},
		manifest: { id: "stage-binder" },
		hasPublishToken: () => token
	}) as never;
	assert.equal(inboxFilingEnabled(plugin(false)), false);
	assert.equal(inboxFilingEnabled(plugin(true)), false);

	// Saving the token says where the switch is, once per device.
	const hints = () => Notice.messages.filter((text) => text === FILING_HINT).length;
	const before = hints();
	noticeFilingHint(plugin(true));
	noticeFilingHint(plugin(true));
	assert.equal(hints(), before + 1);
	assert.match(FILING_HINT, /^Turn on 'File staff uploads on this device' on the one computer that should file uploads/);

	setInboxFilingEnabled(plugin(true), true);
	assert.equal(inboxFilingEnabled(plugin(true)), true);
	setInboxFilingEnabled(plugin(true), false);
	assert.equal(inboxFilingEnabled(plugin(true)), false);

	// A device that already files is not told to turn filing on.
	const filing = new Map<string, unknown>([["stage-binder-inbox-filing", "on"]]);
	noticeFilingHint({ app: { loadLocalStorage: (key: string) => filing.get(key) ?? null, saveLocalStorage: (key: string, value: unknown) => filing.set(key, value) } } as never);
	assert.equal(hints(), before + 1);
	// The log sits with the plugin's own data, not among the notes.
	assert.equal(inboxLogPath(plugin(true)), ".obsidian/plugins/stage-binder/staff-uploads-log.jsonl");
});
