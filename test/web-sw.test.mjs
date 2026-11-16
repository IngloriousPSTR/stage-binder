// Behavior tests for the stage service worker (web/public/sw.js, stamped from
// web/src/sw.js). The real file runs against in-memory caches and a scripted
// network: no browser involved.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { mock } from "node:test";

const ORIGIN = "https://stage.test";
const SOURCE = readFileSync("web/public/sw.js", "utf8");

function memoryCaches() {
	const stores = new Map();
	const keyOf = (request) => new URL(typeof request === "string" ? request : request.url, ORIGIN).href;
	const open = async (name) => {
		if (!stores.has(name)) stores.set(name, new Map());
		const store = stores.get(name);
		return {
			async match(request) {
				const hit = store.get(keyOf(request));
				return hit ? new Response(hit.body, { status: hit.status, headers: hit.headers }) : undefined;
			},
			async put(request, response) {
				store.set(keyOf(request), { body: await response.arrayBuffer(), status: response.status, headers: [...response.headers] });
			},
			async delete(request) { return store.delete(keyOf(request)); },
			async keys() { return [...store.keys()].map((url) => ({ url })); },
			async add() {},
			async addAll() {}
		};
	};
	return {
		stores,
		open,
		async keys() { return [...stores.keys()]; },
		async delete(name) { return stores.delete(name); },
		async match(request) {
			for (const name of stores.keys()) {
				const hit = await (await open(name)).match(request);
				if (hit) return hit;
			}
			return undefined;
		}
	};
}

/** Load the worker with a network made of `routes`: path -> (request init) => Response, or absent for 404. */
function loadWorker(routes) {
	const listeners = {};
	const caches = memoryCaches();
	const net = { online: true, calls: [] };
	const fetch = async (input, init = {}) => {
		const url = new URL(typeof input === "string" ? input : input.url, ORIGIN);
		net.calls.push({ path: url.pathname, headers: init.headers ?? {} });
		if (!net.online) throw new TypeError("offline");
		const route = routes[url.pathname];
		return route ? route(init) : new Response("missing", { status: 404 });
	};
	const self = {
		location: { origin: ORIGIN },
		addEventListener: (type, handler) => { listeners[type] = handler; },
		skipWaiting: async () => {},
		clients: { claim: async () => {} }
	};
	new Function("self", "caches", "fetch", SOURCE)(self, caches, fetch);
	const data = () => caches.stores.get("st-stage-data-v1") ?? new Map();
	return {
		net,
		routes,
		caches,
		cachedPaths: () => [...data().keys()].map((url) => new URL(url).pathname).sort(),
		/** Send the page's "cache-sets" message and wait for the reply. */
		async cacheSets(keep = []) {
			let done;
			const replies = [];
			listeners.message({
				data: { type: "cache-sets", keep },
				source: { postMessage: (message) => replies.push(message) },
				waitUntil: (promise) => { done = promise; }
			});
			await done;
			return replies[0];
		},
		async get(path) {
			let response;
			listeners.fetch({
				request: { method: "GET", url: `${ORIGIN}${path}`, mode: "cors", headers: new Headers() },
				respondWith: (promise) => { response = promise; }
			});
			return response;
		}
	};
}

const json = (body) => () => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
const pdf = (etag) => (init) => (init.headers?.["If-None-Match"] === etag
	? new Response(null, { status: 304, headers: { ETag: etag } })
	: new Response("%PDF", { headers: { "Content-Type": "application/pdf", ETag: etag } }));
const set = (date, files = []) => ({
	schemaVersion: 2,
	service: { date, title: `${date} Sunday Service` },
	elements: [{ type: "card", title: "Welcome" }, ...files.map((name) => ({ type: "pdf", title: name, src: `assets/${name}` }))]
});

/** Five published services around Sunday 2026-11-15, each with its own PDF. */
function publishedWeek() {
	const dates = ["2026-11-01", "2026-11-08", "2026-11-15", "2026-11-18", "2026-11-22"];
	const routes = {
		"/api/sets": json({ sets: dates.map((date) => ({ date })).reverse(), today: "2026-11-15", current: "2026-11-15" })
	};
	for (const date of dates) {
		routes[`/api/set/${date}`] = json(set(date, [`${date}-Sermon.pdf`, "Doxology.pdf"]));
		routes[`/assets/${date}-Sermon.pdf`] = pdf(`"${date}"`);
	}
	routes["/assets/Doxology.pdf"] = pdf('"dox"');
	return routes;
}

test("every upcoming set and its files are saved, not just the current one", async () => {
	const sw = loadWorker(publishedWeek());
	const reply = await sw.cacheSets();
	assert.deepEqual(reply, { type: "sets-cached", dates: ["2026-11-15", "2026-11-18", "2026-11-22"], complete: true });
	assert.deepEqual(sw.cachedPaths(), [
		"/api/set/2026-11-15",
		"/api/set/2026-11-18",
		"/api/set/2026-11-22",
		"/api/sets",
		"/assets/2026-11-15-Sermon.pdf",
		"/assets/2026-11-18-Sermon.pdf",
		"/assets/2026-11-22-Sermon.pdf",
		"/assets/Doxology.pdf"
	]);
});

test("when nothing is upcoming, the most recent past set is the one kept", async () => {
	const routes = publishedWeek();
	routes["/api/sets"] = json({ sets: [{ date: "2026-11-08" }, { date: "2026-11-01" }], today: "2026-11-15", current: "2026-11-08" });
	const sw = loadWorker(routes);
	assert.deepEqual((await sw.cacheSets()).dates, ["2026-11-08"]);
	assert.ok(sw.cachedPaths().includes("/assets/2026-11-08-Sermon.pdf"));
});

test("a clean pass removes unpublished sets and files nothing needs, and keeps what the open page asked for", async () => {
	const sw = loadWorker(publishedWeek());
	const data = await sw.caches.open("st-stage-data-v1");
	await data.put(`${ORIGIN}/api/set/2026-10-25`, new Response(JSON.stringify(set("2026-10-25")))); // since unpublished
	await data.put(`${ORIGIN}/api/set/2026-11-08`, new Response(JSON.stringify(set("2026-11-08")))); // past but still published
	await data.put(`${ORIGIN}/assets/Old-Anthem.pdf`, new Response("%PDF"));
	await data.put(`${ORIGIN}/assets/2026-11-08-Sermon.pdf`, new Response("%PDF")); // the page is showing last week's set
	await data.put(`${ORIGIN}/api/set/device-test`, new Response("{}"));

	await sw.cacheSets(["/assets/2026-11-08-Sermon.pdf"]);
	const paths = sw.cachedPaths();
	assert.equal(paths.includes("/api/set/2026-10-25"), false);
	assert.equal(paths.includes("/assets/Old-Anthem.pdf"), false);
	assert.equal(paths.includes("/api/set/2026-11-08"), true);
	assert.equal(paths.includes("/assets/2026-11-08-Sermon.pdf"), true);
	assert.equal(paths.includes("/api/set/device-test"), true);
});

test("a flaky pass reports incomplete and deletes nothing", async () => {
	const routes = publishedWeek();
	routes["/assets/2026-11-22-Sermon.pdf"] = () => new Response("nope", { status: 500 });
	const sw = loadWorker(routes);
	const data = await sw.caches.open("st-stage-data-v1");
	await data.put(`${ORIGIN}/assets/Old-Anthem.pdf`, new Response("%PDF"));
	const reply = await sw.cacheSets();
	assert.equal(reply.complete, false);
	assert.ok(sw.cachedPaths().includes("/assets/Old-Anthem.pdf"));
	assert.ok(sw.cachedPaths().includes("/assets/2026-11-18-Sermon.pdf"));

	const offline = loadWorker(publishedWeek());
	offline.net.online = false;
	assert.deepEqual(await offline.cacheSets(), { type: "sets-cached", dates: [], complete: false });
});

test("a second pass only asks whether saved files changed", async () => {
	const sw = loadWorker(publishedWeek());
	await sw.cacheSets();
	sw.net.calls.length = 0;
	sw.routes["/assets/2026-11-22-Sermon.pdf"] = pdf('"revised"'); // the preacher replaced the script
	const reply = await sw.cacheSets();
	assert.equal(reply.complete, true);
	const asked = Object.fromEntries(sw.net.calls.filter((call) => call.path.startsWith("/assets/")).map((call) => [call.path, call.headers["If-None-Match"]]));
	assert.equal(asked["/assets/Doxology.pdf"], '"dox"');
	assert.equal(asked["/assets/2026-11-22-Sermon.pdf"], '"2026-11-22"');
	const saved = await (await sw.caches.open("st-stage-data-v1")).match(`${ORIGIN}/assets/2026-11-22-Sermon.pdf`);
	assert.equal(saved.headers.get("ETag"), '"revised"');
});

test("offline, the current set is chosen by today's date from what is saved", async (t) => {
	const sw = loadWorker(publishedWeek());
	mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-15T20:00:00Z") });
	t.after(() => mock.timers.reset());
	const online = await sw.get("/api/set/current"); // not routed: the network 404s, nothing saved under "current"
	assert.equal(online.status, 404);
	await sw.cacheSets();
	sw.net.online = false;

	const dateOf = async (response) => (await response.json()).service.date;
	const sunday = await sw.get("/api/set/current");
	assert.equal(sunday.headers.get("X-Stage-Cache"), "1");
	assert.equal(await dateOf(sunday), "2026-11-15");

	// The phone stays offline into the week: Wednesday's service, then next Sunday's.
	mock.timers.setTime(new Date("2026-11-17T20:00:00Z").getTime());
	assert.equal(await dateOf(await sw.get("/api/set/current")), "2026-11-18");
	mock.timers.setTime(new Date("2026-11-22T20:00:00Z").getTime());
	assert.equal(await dateOf(await sw.get("/api/set/current")), "2026-11-22");
	// Past everything saved: the most recent one, never an error.
	mock.timers.setTime(new Date("2026-12-25T20:00:00Z").getTime());
	assert.equal(await dateOf(await sw.get("/api/set/current")), "2026-11-22");

	const dated = await sw.get("/api/set/2026-11-18");
	assert.equal(await dateOf(dated), "2026-11-18");
	assert.equal((await sw.get("/api/set/2026-12-06")).status, 503);
});
