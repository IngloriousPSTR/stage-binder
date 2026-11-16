// Tests for the stage-sets Cloudflare Worker (web/src/index.ts): the
// publishing API Stage Binder writes to and the read routes the stage app uses.
// The Worker is bundled with esbuild and run against in-memory KV and assets,
// so no Cloudflare account or network is involved.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test, { mock } from "node:test";
import { build } from "esbuild";

mkdirSync(".test-build", { recursive: true });
const outfile = resolve(".test-build/web-worker.mjs");
await build({
	entryPoints: ["web/src/index.ts"],
	bundle: true,
	platform: "neutral",
	// The Worker shares the plugin's chart converter, whose dependency ships as a package.
	mainFields: ["module", "main"],
	format: "esm",
	target: "es2022",
	outfile,
	logLevel: "warning"
});
const setsOutfile = resolve(".test-build/web-sets.mjs");
await build({ entryPoints: ["web/src/sets.ts"], bundle: true, platform: "neutral", format: "esm", target: "es2022", outfile: setsOutfile, logLevel: "warning" });
const worker = (await import(`${pathToFileURL(outfile).href}?t=${Date.now()}`)).default;

const TOKEN = "test-token";
const HOST = "https://set.example";

function makeEnv({ token = TOKEN, files = {} } = {}) {
	const store = new Map();
	const staticFiles = {
		"/index.html": { body: "<!doctype html><title>shell</title>", type: "text/html" },
		"/sw.js": { body: "// sw", type: "text/javascript" },
		"/assets/logo-dove-color.png": { body: "png", type: "image/png" },
		"/device-test-set.json": { body: JSON.stringify({ elements: [{ type: "card" }] }), type: "application/json" },
		...files
	};
	return {
		store,
		PUBLISH_TOKEN: token,
		SETS: {
			async get(key) {
				const entry = store.get(key);
				return entry ? (typeof entry.value === "string" ? entry.value : new TextDecoder().decode(entry.value)) : null;
			},
			async getWithMetadata(key) {
				const entry = store.get(key);
				return entry ? { value: entry.value, metadata: entry.metadata ?? null } : { value: null, metadata: null };
			},
			async put(key, value, opts) {
				store.set(key, { value, metadata: opts?.metadata ?? null });
			},
			async delete(key) {
				store.delete(key);
			},
			async list({ prefix }) {
				const keys = [...store.keys()].filter((name) => name.startsWith(prefix)).sort()
					.map((name) => ({ name, metadata: store.get(name).metadata }));
				return { keys, list_complete: true };
			}
		},
		ASSETS: {
			async fetch(request) {
				const file = staticFiles[new URL(request.url).pathname];
				if (!file) return new Response(null, { status: 404 });
				return new Response(file.body, { headers: { "Content-Type": file.type } });
			}
		}
	};
}

function call(env, path, init = {}) {
	return worker.fetch(new Request(`${HOST}${path}`, init), env);
}

function put(env, path, body, { token = TOKEN, type = "application/json" } = {}) {
	return call(env, path, {
		method: "PUT",
		headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": type },
		body
	});
}

const sampleSet = (date = "2026-11-22", extra = {}) => JSON.stringify({
	schemaVersion: 2,
	service: { title: `${date} Sunday Service`, series: "Ordinary Time", date, startLabel: "10:00 AM", footer: "" },
	generatedAt: "2026-11-20T18:00:00.000Z",
	elements: [
		{ type: "card", title: "Welcome" },
		{ type: "song", title: "Come Thou Fount", key: "D", sections: [] },
		{ type: "pdf", title: "Doxology", src: "assets/Doxology.pdf" }
	],
	...extra
});

/** Freeze the clock at noon Pacific on the given day (20:00 UTC is 12:00 or 13:00 in Salem). */
function onDay(t, date) {
	mock.timers.enable({ apis: ["Date"], now: new Date(`${date}T20:00:00Z`) });
	t.after(() => mock.timers.reset());
}

test("publishing writes only the dated set; current is worked out by date", async () => {
	const env = makeEnv();
	const res = await put(env, "/api/set/2026-11-22", sampleSet());
	assert.equal(res.status, 200);
	assert.deepEqual(await res.json(), { ok: true, date: "2026-11-22", elements: 3 });
	assert.equal(env.store.get("set:2026-11-22").value, sampleSet());
	assert.deepEqual([...env.store.keys()], ["set:2026-11-22"]);

	const current = await call(env, "/api/set/current");
	assert.equal(current.status, 200);
	assert.equal((await current.json()).elements.length, 3);
	const dated = await call(env, "/api/set/2026-11-22");
	assert.equal((await dated.json()).service.date, "2026-11-22");
});

test("publishing requires the bearer token and stays off when none is configured", async () => {
	const env = makeEnv();
	assert.equal((await put(env, "/api/set/2026-11-22", sampleSet(), { token: "" })).status, 401);
	assert.equal((await put(env, "/api/set/2026-11-22", sampleSet(), { token: "wrong" })).status, 401);
	assert.equal((await put(env, "/api/asset/a.pdf", "x", { token: "wrong", type: "application/pdf" })).status, 401);
	assert.equal(env.store.size, 0);

	const unconfigured = makeEnv({ token: "" });
	assert.equal((await put(unconfigured, "/api/set/2026-11-22", sampleSet(), { token: "" })).status, 401);
	assert.equal(unconfigured.store.size, 0);
});

test("publishing rejects malformed sets before anything is written", async () => {
	const env = makeEnv();
	assert.equal((await put(env, "/api/set/current", sampleSet())).status, 400);
	assert.equal((await put(env, "/api/set/2026-11-22", "{nope")).status, 400);
	assert.equal((await put(env, "/api/set/2026-11-22", "null")).status, 400);
	assert.equal((await put(env, "/api/set/2026-11-22", JSON.stringify({ elements: [] }))).status, 400);
	const mismatch = await put(env, "/api/set/2026-11-29", sampleSet("2026-11-22"));
	assert.equal(mismatch.status, 400);
	assert.match((await mismatch.json()).error, /dated 2026-11-22/);
	const huge = await put(env, "/api/set/2026-11-22", sampleSet("2026-11-22", { pad: "x".repeat(2 * 1024 * 1024) }));
	assert.equal(huge.status, 413);
	assert.equal(env.store.size, 0);
});

test("reading a set supports HEAD, 404s cleanly, and revalidates with an ETag", async () => {
	const env = makeEnv();
	assert.equal((await call(env, "/api/set/current")).status, 404);
	assert.equal((await call(env, "/api/set/not-a-date")).status, 400);
	await put(env, "/api/set/2026-11-22", sampleSet());

	const first = await call(env, "/api/set/current");
	const etag = first.headers.get("ETag");
	assert.match(etag, /^"[0-9a-f]{32}"$/);
	assert.equal(first.headers.get("Cache-Control"), "no-cache");

	const head = await call(env, "/api/set/current", { method: "HEAD" });
	assert.equal(head.status, 200);
	assert.equal(await head.text(), "");

	const again = await call(env, "/api/set/current", { headers: { "If-None-Match": etag } });
	assert.equal(again.status, 304);
	assert.equal(await again.text(), "");

	await put(env, "/api/set/2026-11-22", sampleSet("2026-11-22", { generatedAt: "2026-11-21T09:00:00.000Z" }));
	const changed = await call(env, "/api/set/current", { headers: { "If-None-Match": etag } });
	assert.equal(changed.status, 200);
	assert.notEqual(changed.headers.get("ETag"), etag);
});

test("the set index lists dated sets newest first with their summary", async () => {
	const env = makeEnv();
	assert.deepEqual((await (await call(env, "/api/sets")).json()).sets, []);
	await put(env, "/api/set/2026-11-15", sampleSet("2026-11-15"));
	await put(env, "/api/set/2026-11-22", sampleSet("2026-11-22"));
	env.store.set("set:2026-07-19", { value: sampleSet("2026-07-19"), metadata: null }); // published before the index existed
	await put(env, "/api/asset/Doxology.pdf", "%PDF-1.7", { type: "application/pdf" });

	const { sets } = await (await call(env, "/api/sets")).json();
	assert.deepEqual(sets.map((set) => set.date), ["2026-11-22", "2026-11-15", "2026-07-19"]);
	assert.equal(sets[0].title, "2026-11-22 Sunday Service");
	assert.equal(sets[0].series, "Ordinary Time");
	assert.equal(sets[0].elements, 3);
	assert.equal(sets[0].songs, 2);
	assert.equal(sets[2].title, undefined);
	assert.equal((await call(env, "/api/sets", { method: "POST" })).status, 405);
});

test("published assets round-trip from KV with type, validator, and a locked-down policy", async () => {
	const env = makeEnv();
	const pdf = new TextEncoder().encode("%PDF-1.7 sample");
	const res = await put(env, "/api/asset/Doxology-Lead-Sheet.pdf", pdf, { type: "application/pdf" });
	assert.deepEqual(await res.json(), { ok: true, name: "Doxology-Lead-Sheet.pdf", bytes: pdf.byteLength });

	const got = await call(env, "/assets/Doxology-Lead-Sheet.pdf");
	assert.equal(got.status, 200);
	assert.equal(got.headers.get("Content-Type"), "application/pdf");
	assert.equal(got.headers.get("Cache-Control"), "no-cache");
	assert.match(got.headers.get("Content-Security-Policy"), /sandbox/);
	assert.deepEqual(new Uint8Array(await got.arrayBuffer()), pdf);

	const etag = got.headers.get("ETag");
	assert.match(etag, /^"[0-9a-f]{32}"$/);
	const cached = await call(env, "/assets/Doxology-Lead-Sheet.pdf", { headers: { "If-None-Match": etag } });
	assert.equal(cached.status, 304);

	// Assets uploaded before validators existed still get one, computed on read.
	env.store.set("asset:Old.pdf", { value: pdf.buffer, metadata: { ct: "application/pdf" } });
	assert.equal((await call(env, "/assets/Old.pdf")).headers.get("ETag"), etag);
});

test("asset uploads reject bad names, empty bodies, and never serve script types", async () => {
	const env = makeEnv();
	assert.equal((await put(env, "/api/asset/...", "x", { type: "application/pdf" })).status, 400);
	assert.equal((await put(env, "/api/asset/bad%20name.pdf", "x", { type: "application/pdf" })).status, 400);
	assert.equal((await put(env, "/api/asset/empty.pdf", "", { type: "application/pdf" })).status, 400);
	assert.equal((await call(env, "/api/asset/a.pdf")).status, 405);
	assert.equal(env.store.size, 0);

	// Names the plugin's safeAssetName can produce must keep working.
	assert.equal((await put(env, "/api/asset/-Draft--Song_2.pdf", "x", { type: "application/pdf" })).status, 200);

	await put(env, "/api/asset/page.html", "<script>alert(1)</script>", { type: "text/html" });
	const served = await call(env, "/assets/page.html");
	assert.equal(served.headers.get("Content-Type"), "application/octet-stream");
	assert.equal(served.headers.get("X-Content-Type-Options"), "nosniff");
});

test("static assets win over published ones and unknown assets 404", async () => {
	const env = makeEnv();
	await put(env, "/api/asset/logo-dove-color.png", "kv-copy", { type: "image/png" });
	const logo = await call(env, "/assets/logo-dove-color.png");
	assert.equal(await logo.text(), "png");
	assert.equal(logo.headers.get("Cache-Control"), "public, max-age=86400");
	assert.equal((await call(env, "/assets/missing.pdf")).status, 404);
});

test("the shell serves for /, a date, and device-test, with privacy and security headers", async () => {
	const env = makeEnv();
	for (const path of ["/", "/index.html", "/2026-11-22", "/2026-11-22/", "/device-test"]) {
		const res = await call(env, path);
		assert.equal(res.status, 200, path);
		assert.match(await res.text(), /shell/, path);
		assert.equal(res.headers.get("X-Robots-Tag"), "noindex, nofollow", path);
		assert.equal(res.headers.get("Referrer-Policy"), "no-referrer", path);
		assert.equal(res.headers.get("Cache-Control"), "no-cache", path);
		assert.match(res.headers.get("Content-Security-Policy"), /frame-ancestors 'none'/, path);
	}
});

test("a mistyped page link lands in the app; a missing file stays a plain 404", async () => {
	const env = makeEnv();
	const page = await call(env, "/2026-11-8", { headers: { Accept: "text/html,application/xhtml+xml" } });
	assert.equal(page.status, 404);
	assert.match(await page.text(), /shell/);
	const file = await call(env, "/nope.js", { headers: { Accept: "*/*" } });
	assert.equal(file.status, 404);
	assert.equal(await file.text(), "");
	assert.equal(file.headers.get("X-Robots-Tag"), "noindex, nofollow");
});

test("every route answers with noindex, and writes to read-only routes are refused", async () => {
	const env = makeEnv();
	await put(env, "/api/set/2026-11-22", sampleSet());
	for (const path of ["/", "/sw.js", "/api/set/current", "/api/sets", "/api/set/device-test", "/assets/logo-dove-color.png", "/missing"]) {
		assert.equal((await call(env, path)).headers.get("X-Robots-Tag"), "noindex, nofollow", path);
	}
	assert.equal((await call(env, "/sw.js")).headers.get("Cache-Control"), "no-cache");
	assert.equal((await call(env, "/", { method: "POST" })).status, 405);
	assert.equal((await call(env, "/api/set/2026-11-22", { method: "DELETE" })).status, 401);
	assert.equal((await call(env, "/api/set/2026-11-22", { method: "POST" })).status, 405);
	assert.equal(env.store.has("set:2026-11-22"), true);
});

test("the current service is the nearest one today or later, else the latest past one", async () => {
	const { pickCurrentDate, serviceToday } = await import(`${pathToFileURL(setsOutfile).href}?t=${Date.now()}`);
	const dates = ["2026-11-29", "2026-11-08", "2026-11-22", "2026-11-18", "2026-11-15"];
	assert.equal(pickCurrentDate(dates, "2026-11-15"), "2026-11-15"); // today's service stays current all day
	assert.equal(pickCurrentDate(dates, "2026-11-16"), "2026-11-18"); // a midweek service is next
	assert.equal(pickCurrentDate(dates, "2026-11-19"), "2026-11-22");
	assert.equal(pickCurrentDate(dates, "2026-12-25"), "2026-11-29"); // nothing ahead: the most recent past one
	assert.equal(pickCurrentDate(dates, "2026-01-01"), "2026-11-08");
	assert.equal(pickCurrentDate([], "2026-11-15"), null);
	assert.equal(pickCurrentDate(["current", "nope"], "2026-11-15"), null);

	// The day turns over at midnight in Salem, not at midnight UTC.
	assert.equal(serviceToday(new Date("2026-11-16T07:59:00Z")), "2026-11-15"); // 11:59 PM PST Sunday
	assert.equal(serviceToday(new Date("2026-11-16T08:00:00Z")), "2026-11-16"); // midnight PST
	assert.equal(serviceToday(new Date("2026-07-27T06:59:00Z")), "2026-07-26"); // 11:59 PM PDT Sunday
	assert.equal(serviceToday(new Date("2026-07-27T07:00:00Z")), "2026-07-27");
});

test("publishing an old date does not take over the home page", async (t) => {
	onDay(t, "2026-11-15");
	const env = makeEnv();
	await put(env, "/api/set/2026-11-15", sampleSet("2026-11-15"));
	await put(env, "/api/set/2026-11-22", sampleSet("2026-11-22"));
	await put(env, "/api/set/2026-11-08", sampleSet("2026-11-08")); // last week's, republished last
	assert.equal((await (await call(env, "/api/set/current")).json()).service.date, "2026-11-15");
	assert.equal(env.store.has("set:current"), false);

	const index = await (await call(env, "/api/sets")).json();
	assert.equal(index.today, "2026-11-15");
	assert.equal(index.current, "2026-11-15");
	assert.deepEqual(index.sets.map((set) => set.date), ["2026-11-22", "2026-11-15", "2026-11-08"]);
});

test("current moves on the day after a service and falls back to the latest past set", async (t) => {
	const env = makeEnv();
	for (const date of ["2026-11-08", "2026-11-15", "2026-11-22"]) await put(env, `/api/set/${date}`, sampleSet(date));
	const currentOn = async (date) => {
		mock.timers.reset();
		mock.timers.enable({ apis: ["Date"], now: new Date(`${date}T20:00:00Z`) });
		return (await (await call(env, "/api/set/current")).json()).service.date;
	};
	t.after(() => mock.timers.reset());
	assert.equal(await currentOn("2026-11-15"), "2026-11-15");
	assert.equal(await currentOn("2026-11-16"), "2026-11-22");
	assert.equal(await currentOn("2026-12-06"), "2026-11-22");
});

test("a set published before current-by-date still answers from the legacy pointer", async () => {
	const env = makeEnv();
	env.store.set("set:current", { value: sampleSet("2026-07-19"), metadata: null });
	assert.equal((await (await call(env, "/api/set/current")).json()).service.date, "2026-07-19");
});

test("unpublishing removes one date and nothing else", async (t) => {
	onDay(t, "2026-11-15");
	const env = makeEnv();
	for (const date of ["2026-11-15", "2026-11-22"]) await put(env, `/api/set/${date}`, sampleSet(date));
	await put(env, "/api/asset/Doxology.pdf", "%PDF-1.7", { type: "application/pdf" });
	const del = (path, token = TOKEN) => call(env, path, { method: "DELETE", headers: token ? { Authorization: `Bearer ${token}` } : {} });

	assert.equal((await del("/api/set/2026-11-15", "")).status, 401);
	assert.equal((await del("/api/set/2026-11-15", "wrong")).status, 401);
	assert.equal((await del("/api/set/current")).status, 400);
	assert.equal(env.store.has("set:2026-11-15"), true);

	const res = await del("/api/set/2026-11-15");
	assert.deepEqual(await res.json(), { ok: true, date: "2026-11-15", existed: true });
	assert.deepEqual([...env.store.keys()].sort(), ["asset:Doxology.pdf", "set:2026-11-22"]);
	assert.equal((await call(env, "/api/set/2026-11-15")).status, 404);
	assert.equal((await (await call(env, "/api/set/current")).json()).service.date, "2026-11-22");

	assert.deepEqual(await (await del("/api/set/2026-11-15")).json(), { ok: true, date: "2026-11-15", existed: false });
	assert.equal(env.store.has("set:2026-11-22"), true);
});

test("unpublishing clears a legacy pointer for the same date only", async () => {
	const env = makeEnv();
	const del = (date) => call(env, `/api/set/${date}`, { method: "DELETE", headers: { Authorization: `Bearer ${TOKEN}` } });
	env.store.set("set:current", { value: sampleSet("2026-07-19"), metadata: null });
	env.store.set("set:2026-07-19", { value: sampleSet("2026-07-19"), metadata: null });
	env.store.set("set:2026-07-12", { value: sampleSet("2026-07-12"), metadata: null });
	await del("2026-07-12");
	assert.equal(env.store.has("set:current"), true);
	await del("2026-07-19");
	assert.equal(env.store.size, 0);
	assert.equal((await call(env, "/api/set/current")).status, 404);
});

// --- Staff uploads ---------------------------------------------------------------
const uploadsOutfile = resolve(".test-build/web-uploads.mjs");
await build({ entryPoints: ["web/src/uploads.ts"], bundle: true, platform: "neutral", mainFields: ["module", "main"], format: "esm", target: "es2022", outfile: uploadsOutfile, logLevel: "warning" });
const uploads = await import(pathToFileURL(uploadsOutfile).href);

const STAFF_CODE = "4821";
const PDF_BYTES = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");

const serviceSet = (date) => JSON.stringify({
	schemaVersion: 2,
	service: { title: `${date} Sunday Service`, series: "", date, startLabel: "10:00 AM", footer: "" },
	generatedAt: "2026-11-14T18:00:00.000Z",
	elements: [
		{ type: "prose", kind: "Liturgy", title: "Welcome", markdown: "Hello.", time: "10:00 AM", mins: "3m", host: "Name" },
		{ type: "card", kind: "Song", title: "Song 1", time: "10:03 AM", mins: "3m", host: "Worship Team" },
		{ type: "card", kind: "Sermon", title: "Sermon", time: "10:06 AM", mins: "17m", host: "Preacher Name" },
		{ type: "song", kind: "Song", title: "Be Thou My Vision", time: "10:23 AM", mins: "3m", host: "Worship Team", key: "D", sections: [] }
	]
});

/** A staff environment with next Sunday's set published. "Today" is Sunday 2026-11-15. */
async function staffEnv(t, { code = STAFF_CODE } = {}) {
	onDay(t, "2026-11-15");
	const env = makeEnv();
	if (code) env.STAFF_CODE = code;
	for (const date of ["2026-11-08", "2026-11-15", "2026-11-22"]) await put(env, `/api/set/${date}`, serviceSet(date));
	return env;
}

function upload(env, fields = {}, { code = STAFF_CODE, ip = "203.0.113.7", file = PDF_BYTES, filename = "Sermon draft.pdf" } = {}) {
	const form = new FormData();
	const all = { date: "2026-11-22", name: "Preacher", slot: "Sermon", slotIndex: "2", mode: "replace", ...fields };
	for (const [key, value] of Object.entries(all)) form.set(key, value);
	if (file) form.set("file", new File([file], filename));
	return call(env, "/api/upload", { method: "POST", headers: { "X-Staff-Code": code, "CF-Connecting-IP": ip }, body: form });
}

const inbox = (env, path = "", init = {}) => call(env, `/api/inbox${path}`, { ...init, headers: { Authorization: `Bearer ${TOKEN}` } });

test("a staff upload is stored and shows on its row at once, without changing the published set", async (t) => {
	const env = await staffEnv(t);
	const before = await call(env, "/api/set/2026-11-22");
	const res = await upload(env);
	assert.equal(res.status, 200);
	const { ok, id, pending } = await res.json();
	assert.equal(ok, true);
	assert.match(id, uploads.UPLOAD_ID_RE);
	assert.deepEqual({ ...pending, id: "", time: "" }, {
		id: "", date: "2026-11-22", slot: "Sermon", slotIndex: 2, song: false, songOrdinal: 0, mode: "replace",
		category: "", name: "Preacher", filename: "Sermon draft.pdf", ext: "pdf", bytes: PDF_BYTES.byteLength, time: ""
	});

	const after = await call(env, "/api/set/2026-11-22");
	assert.notEqual(after.headers.get("ETag"), before.headers.get("ETag"));
	const set = await after.json();
	assert.equal(set.elements.length, 4);
	assert.deepEqual(set.elements[2], {
		type: "pdf", kind: "PDF", src: `assets/pending-${id}.pdf`, title: "Sermon", time: "10:06 AM", mins: "17m", host: "Preacher", slot: "Sermon",
		pending: true, pendingId: id, pendingBy: "Preacher", pendingFile: "Sermon draft.pdf", origin: 2
	});
	assert.ok(set.pendingRev);
	assert.equal(JSON.parse(env.store.get("set:2026-11-22").value).elements[2].type, "card");
	// Other dates are untouched, and "current" (today's set) too.
	assert.equal((await (await call(env, "/api/set/current")).json()).pendingRev, undefined);

	const file = await call(env, `/assets/pending-${id}.pdf`);
	assert.equal(file.status, 200);
	assert.equal(file.headers.get("Content-Type"), "application/pdf");
	assert.match(file.headers.get("Content-Security-Policy"), /sandbox/);
	assert.equal(file.headers.get("X-Robots-Tag"), "noindex, nofollow");
	assert.deepEqual(new Uint8Array(await file.arrayBuffer()), PDF_BYTES);
	assert.equal((await call(env, "/assets/pending-zzzzzzzzzzzz.pdf")).status, 404);
});

test("the current set carries its own pending uploads", async (t) => {
	const env = await staffEnv(t);
	assert.equal((await upload(env, { date: "2026-11-15" })).status, 200); // today still accepts files
	const current = await (await call(env, "/api/set/current")).json();
	assert.equal(current.service.date, "2026-11-15");
	assert.equal(current.elements[2].pending, true);
});

test("uploads are only for services dated today or later, and only for published sets", async (t) => {
	const env = await staffEnv(t);
	const past = await upload(env, { date: "2026-11-08" });
	assert.equal(past.status, 403);
	assert.equal((await past.json()).reason, "past");
	assert.equal((await upload(env, { date: "2026-11-29" })).status, 404);
	assert.equal((await upload(env, { date: "soon" })).status, 400);
	assert.equal([...env.store.keys()].some((key) => key.startsWith("upload:")), false);
});

test("five wrong staff codes lock that address out for 15 minutes", async (t) => {
	const env = await staffEnv(t);
	for (let tries = 1; tries <= 4; tries++) {
		const res = await upload(env, {}, { code: "0000" });
		assert.equal(res.status, 401);
		assert.deepEqual(await res.json(), { error: "wrong staff code", reason: "code", triesLeft: 5 - tries });
	}
	const fifth = await upload(env, {}, { code: "0000" });
	assert.equal(fifth.status, 429);
	assert.deepEqual(await fifth.json(), { error: "too many wrong codes", reason: "locked", minutes: 15 });
	// The right code is refused too while locked; another address is not affected.
	assert.equal((await upload(env)).status, 429);
	assert.equal((await upload(env, {}, { ip: "203.0.113.8" })).status, 200);

	mock.timers.tick(10 * 60 * 1000);
	assert.equal((await (await upload(env)).json()).minutes, 5);
	mock.timers.tick(5 * 60 * 1000 + 1000);
	assert.equal((await upload(env)).status, 200);
	assert.equal([...env.store.keys()].filter((key) => key.startsWith("upload:")).length, 2);
});

test("uploads stay off until a staff code is configured, and the code is never echoed", async (t) => {
	const env = await staffEnv(t, { code: "" });
	const res = await upload(env);
	assert.equal(res.status, 503);
	assert.equal((await res.json()).reason, "not-configured");
	const on = env;
	on.STAFF_CODE = STAFF_CODE;
	for (const response of [await upload(on, {}, { code: "1111" }), await upload(on)]) {
		assert.equal((await response.text()).includes(STAFF_CODE), false);
	}
	assert.equal((await call(on, "/api/upload")).status, 405);
});

test("only real PDF, .chordpro and .md files up to 25 MB are accepted", async (t) => {
	const env = await staffEnv(t);
	const reason = async (res) => [res.status, (await res.json()).reason];
	assert.deepEqual(await reason(await upload(env, {}, { filename: "notes.docx" })), [415, "type"]);
	assert.deepEqual(await reason(await upload(env, {}, { filename: "run.html", file: "<script>alert(1)</script>" })), [415, "type"]);
	assert.deepEqual(await reason(await upload(env, {}, { filename: "fake.pdf", file: "<html>not a pdf</html>" })), [415, "type"]);
	assert.deepEqual(await reason(await upload(env, {}, { filename: "binary.md", file: new Uint8Array([0x23, 0x00, 0xff, 0xfe]) })), [415, "type"]);
	assert.deepEqual(await reason(await upload(env, {}, { filename: "empty.md", file: new Uint8Array(0) })), [400, "empty"]);
	assert.deepEqual(await reason(await upload(env, {}, { file: null })), [400, "form"]);
	const big = new Uint8Array(uploads.MAX_UPLOAD_BYTES + 1);
	big.set(PDF_BYTES);
	assert.deepEqual(await reason(await upload(env, {}, { file: big })), [413, "size"]);
	assert.equal((await upload(env, {}, { filename: "Song.chordpro", file: "{title: Song}\n[D]Come thou fount" })).status, 200);
	assert.equal((await upload(env, {}, { filename: "Family News.MD", file: "# News\nPotluck Sunday." })).status, 200);
});

test("the uploader's name and the file name are cleaned before they are stored", async (t) => {
	const env = await staffEnv(t);
	const sent = await (await upload(env, { name: "  Pastor [[x|y]] O’Neil-Smith Jr. <b>#1  " }, { filename: "../../etc/Sermon [final]|v2#.pdf" })).json();
	assert.equal(sent.pending.name, "Pastor x y O'Neil-Smith Jr. b");
	assert.equal(sent.pending.filename, "Sermon final v2 .pdf".replace(" .pdf", ".pdf"));
	assert.equal((await (await upload(env, { name: "12345 !!" })).json()).reason, "name");
	assert.equal(uploads.sanitizeName("A".repeat(60)).length, 40);
	assert.equal((await (await upload(env, { mode: "sideways" })).json()).reason, "mode");
	assert.equal((await (await upload(env, { mode: "append" })).json()).reason, "category");
	assert.equal((await (await upload(env, { slotIndex: "-3" })).json()).reason, "slot");
});

test("the inbox lists, serves and deletes uploads for the plugin, behind the publish token", async (t) => {
	const env = await staffEnv(t);
	const first = (await (await upload(env)).json()).id;
	mock.timers.tick(1000);
	const second = (await (await upload(env, { slot: "Welcome", slotIndex: "0", mode: "after" }, { filename: "Family News.md", file: "# News" })).json()).id;

	assert.equal((await call(env, "/api/inbox")).status, 401);
	assert.equal((await call(env, `/api/inbox/${first}`)).status, 401);
	assert.equal((await call(env, `/api/inbox/${first}`, { method: "DELETE" })).status, 401);

	const listed = await (await inbox(env)).json();
	assert.deepEqual(listed.items.map((item) => [item.id, item.slot, item.mode, item.filename]), [
		[first, "Sermon", "replace", "Sermon draft.pdf"],
		[second, "Welcome", "after", "Family News.md"]
	]);
	assert.deepEqual(new Uint8Array(await (await inbox(env, `/${first}`)).arrayBuffer()), PDF_BYTES);
	assert.equal((await inbox(env, "/nope")).status, 400);
	assert.equal((await inbox(env, "/zzzzzzzzzzzz")).status, 404);

	// Filed: the row goes back to what is published and the file is gone.
	assert.deepEqual(await (await inbox(env, `/${first}`, { method: "DELETE" })).json(), { ok: true, id: first, existed: true });
	assert.deepEqual(await (await inbox(env, `/${first}`, { method: "DELETE" })).json(), { ok: true, id: first, existed: false });
	const set = await (await call(env, "/api/set/2026-11-22")).json();
	assert.deepEqual(set.elements.map((el) => el.title), ["Welcome", "Family News", "Song 1", "Sermon", "Be Thou My Vision"]);
	assert.equal(set.elements[3].pending, undefined);
	assert.equal((await call(env, `/assets/pending-${first}.pdf`)).status, 404);

	await inbox(env, `/${second}`, { method: "DELETE" });
	assert.equal(env.store.has("inbox:index"), false);
	assert.equal((await (await call(env, "/api/set/2026-11-22")).json()).pendingRev, undefined);
});

test("an inbox scan rebuilds the list from the stored files", async (t) => {
	const env = await staffEnv(t);
	const id = (await (await upload(env)).json()).id;
	env.store.delete("inbox:index"); // as if two uploads raced and one entry was lost
	assert.deepEqual((await (await inbox(env)).json()).items, []);
	assert.deepEqual((await (await inbox(env, "?scan=1")).json()).items.map((item) => item.id), [id]);
	assert.deepEqual((await (await inbox(env)).json()).items.map((item) => item.id), [id]);
});

test("pending uploads replace a row, sit before or after it, or go last", () => {
	const set = JSON.parse(serviceSet("2026-11-22"));
	const item = (extra) => ({
		id: "aaaaaaaaaaaa", date: "2026-11-22", slot: "Sermon", slotIndex: 2, song: false, songOrdinal: 0, mode: "replace",
		category: "", name: "Preacher", filename: "Sermon.pdf", ext: "pdf", bytes: 10, time: "2026-11-15T20:00:00.000Z", ...extra
	});
	const titles = (pending) => uploads.mergePending(set, pending).elements.map((el) => `${el.title}${el.pending ? "*" : ""}`);

	assert.equal(uploads.mergePending(set, []), set);
	assert.deepEqual(titles([item({})]), ["Welcome", "Song 1", "Sermon*", "Be Thou My Vision"]);
	assert.deepEqual(titles([item({ mode: "before", filename: "2026-11-22 Scripture_Reading.pdf" })]), ["Welcome", "Song 1", "Scripture Reading*", "Sermon", "Be Thou My Vision"]);
	assert.deepEqual(titles([item({ mode: "after", filename: "Prayer.md", ext: "md", text: "Pray." })]), ["Welcome", "Song 1", "Sermon", "Prayer*", "Be Thou My Vision"]);
	assert.deepEqual(titles([item({ mode: "append", slotIndex: -1, slot: "", category: "Other", filename: "Notices.pdf" })]), ["Welcome", "Song 1", "Sermon", "Be Thou My Vision", "Notices*"]);
	// The set was republished in a new order: the row is found by name. A row that is gone sends the file last.
	assert.deepEqual(titles([item({ slotIndex: 0 })]), ["Welcome", "Song 1", "Sermon*", "Be Thou My Vision"]);
	assert.deepEqual(titles([item({ slot: "Homily", filename: "Homily.pdf" })]), ["Welcome", "Song 1", "Sermon", "Be Thou My Vision", "Homily*"]);
	// Two files on one row: the later replaces the earlier, and before/after still find the row.
	assert.deepEqual(titles([
		item({ id: "bbbbbbbbbbbb", time: "2026-11-15T20:05:00.000Z" }),
		item({}),
		item({ id: "cccccccccccc", time: "2026-11-15T20:06:00.000Z", mode: "after", filename: "Response.pdf" })
	]), ["Welcome", "Song 1", "Sermon*", "Response*", "Be Thou My Vision"]);
	// Published rows keep their published position; rows that only exist as pending have none.
	assert.deepEqual(uploads.mergePending(set, [item({ mode: "before", filename: "Reading.pdf" })]).elements.map((el) => el.origin), [0, 1, undefined, 2, 3]);
	assert.notEqual(uploads.mergePending(set, [item({})]).pendingRev, uploads.mergePending(set, [item({ id: "bbbbbbbbbbbb" })]).pendingRev);
});

test("a pending row shows what it can: PDF in the viewer, Markdown as text, charts as charts", () => {
	const base = { title: "Song 1", kind: "Song", time: "10:03 AM", mins: "3m", host: "Worship Team" };
	const item = (extra) => ({
		id: "aaaaaaaaaaaa", date: "2026-11-22", slot: "Song 1", slotIndex: 1, song: true, songOrdinal: 1, mode: "replace",
		category: "", name: "Song Leader", filename: "Come Thou Fount.chordpro", ext: "chordpro", bytes: 10, time: "t", ...extra
	});
	const chart = uploads.pendingElement(item({ text: "{title: Come Thou Fount}\n{key: D}\n[D]Come thou fount" }), base);
	// Drawn like a published chart, not as raw text.
	assert.equal(chart.type, "song");
	assert.equal(chart.title, "Come Thou Fount");
	assert.equal(chart.key, "D");
	assert.equal(chart.host, "Worship Team"); // a song row keeps its band
	assert.equal(chart.songRow, true);
	assert.equal(chart.pending, true);
	assert.deepEqual(chart.sections[0].lines[0], [["D", "Come thou fount"]]);
	assert.equal(chart.markdown, undefined);
	const untitled = uploads.pendingElement(item({ text: "{key: G}\n\n{comment: Verse 1}\n[G]Amazing grace\n\n{comment: Chorus}\n[C]How sweet" }), base);
	assert.deepEqual([untitled.type, untitled.title, untitled.key, untitled.sections[0].label], ["song", "Come Thou Fount", "G", "Verse 1"]);

	const script = uploads.pendingElement(item({ song: false, slot: "Welcome", ext: "md", filename: "Welcome.md", text: "---\ncolumns: 2\n---\n# Welcome\nHello." }),
		{ title: "Welcome", host: "Host", time: "10:00 AM", mins: "3m" });
	assert.deepEqual([script.type, script.kind, script.title, script.markdown, script.host], ["prose", "Liturgy", "Welcome", "# Welcome\nHello.", "Host"]);

	const waiting = uploads.pendingElement(item({ text: null }), base);
	assert.equal(waiting.type, "card");
	assert.match(waiting.note, /It will show here once it is filed/);
});
