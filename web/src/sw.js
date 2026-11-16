// St. Thomas Stage service worker: a phone or iPad that loaded the set once
// keeps working when the sanctuary wifi drops mid-service.
//
// SOURCE FILE. `npm run build` stamps this into public/sw.js with a version
// hash of every precached file (scripts/build-sw.mjs). Edit here, not there.
//
// Two caches, on purpose:
//  - SHELL (versioned): the app itself. It is replaced as one unit, so new
//    markup never runs against old code. Served cache-first: the app opens
//    instantly with no network at all.
//  - DATA (long-lived): published sets and their PDFs/images. An app update
//    must never throw away the set a player needs this Sunday.
//
// Strategy:
//  - navigations            -> cached shell, network only when nothing is cached
//  - /api/set/*, /api/sets  -> network first (4s budget), else the last good
//                              copy, marked X-Stage-Cache: 1 so the page can
//                              say "showing the saved set"
//  - /api/set/current       -> offline, the saved set that is current TODAY
//                              (worked out from the saved index by date), so a
//                              phone that was last online on Tuesday still
//                              opens Sunday's set on Sunday
//  - /assets/* (published)  -> cached copy at once, refreshed in the background
//
// Upcoming sets: when the page sends {type:"cache-sets"}, every upcoming set
// and its PDFs and images are stored in DATA, not just the one on screen.
// Files no kept set needs any more are removed in the same pass.
//  - everything else        -> cached shell file, else network
const VERSION = "__VERSION__";
const SHELL = `st-stage-shell-${VERSION}`;
const DATA = "st-stage-data-v1"; // shared with index.html
const REQUIRED = __REQUIRED__;
// Brand images are generated at build time and gitignored. A deploy that
// lacks them must still install: these are fetched best-effort.
const OPTIONAL = __OPTIONAL__;
// The device rehearsal page (/device-test) must work with no network even on
// a device that never opened it, so its synthetic set is stored up front.
const FIXTURES = ["/api/set/device-test"];
const NETWORK_BUDGET_MS = 4000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_UPCOMING = 8; // sets kept ahead of time; a month of Sundays plus midweek services

self.addEventListener("install", (event) => {
	event.waitUntil((async () => {
		const cache = await caches.open(SHELL);
		await cache.addAll(REQUIRED.map((url) => new Request(url, { cache: "reload" })));
		await Promise.all(OPTIONAL.map((url) => cache.add(new Request(url, { cache: "reload" })).catch(() => {})));
		const data = await caches.open(DATA);
		await Promise.all(FIXTURES.map((url) => data.add(new Request(url, { cache: "reload" })).catch(() => {})));
		await self.skipWaiting();
	})());
});

self.addEventListener("activate", (event) => {
	event.waitUntil((async () => {
		const keys = await caches.keys();
		await Promise.all(keys
			.filter((key) => key.startsWith("st-stage-") && key !== SHELL && key !== DATA)
			.map((key) => caches.delete(key)));
		await self.clients.claim();
	})());
});

function offlineResponse() {
	return new Response(JSON.stringify({ error: "offline and nothing cached" }), {
		status: 503,
		headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
	});
}

/** Today as YYYY-MM-DD in Salem. Mirrors serviceToday() in the Worker (src/sets.ts). */
function serviceToday(now = new Date()) {
	const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
	const part = (type) => parts.find((entry) => entry.type === type)?.value ?? "";
	return `${part("year")}-${part("month")}-${part("day")}`;
}

/** Nearest date today or later, else the latest past one. Mirrors pickCurrentDate() in the Worker. */
function pickCurrentDate(dates, today) {
	const valid = dates.filter((date) => DATE_RE.test(date)).sort();
	if (valid.length === 0) return null;
	return valid.find((date) => date >= today) ?? valid[valid.length - 1];
}

const dataUrl = (path) => new URL(path, self.location.origin).href;

/** Offline answer for /api/set/current: the saved set whose date is current now. */
async function savedCurrentSet(cache) {
	try {
		const index = await cache.match(dataUrl("/api/sets"));
		if (!index) return null;
		const dates = ((await index.json()).sets ?? []).map((set) => set?.date ?? "");
		// Walk forward from the best date: an upcoming set may be listed but not saved yet.
		const today = serviceToday();
		const current = pickCurrentDate(dates, today);
		const candidates = [current, ...dates.filter((date) => DATE_RE.test(date) && date < today).sort().reverse()];
		for (const date of candidates) {
			const saved = date ? await cache.match(dataUrl(`/api/set/${date}`)) : null;
			if (saved) return saved;
		}
	} catch {
		// fall through to the last response saved for /api/set/current itself
	}
	return null;
}

/** Freshest copy within the budget; otherwise the last good one, labeled as cached. */
async function networkFirst(request) {
	const cache = await caches.open(DATA);
	try {
		const response = await fetch(request, { signal: AbortSignal.timeout(NETWORK_BUDGET_MS) });
		if (response.ok) await cache.put(request.url, response.clone());
		return response;
	} catch {
		const isCurrent = new URL(request.url).pathname === "/api/set/current";
		const cached = (isCurrent ? await savedCurrentSet(cache) : null) ?? await cache.match(request.url);
		if (!cached) return offlineResponse();
		const headers = new Headers(cached.headers);
		headers.set("X-Stage-Cache", "1");
		return new Response(cached.body, { status: cached.status, statusText: cached.statusText, headers });
	}
}

/** Published PDFs and images: answer from the device, refresh quietly for next time. */
async function staleWhileRevalidate(request) {
	const cached = await caches.match(request.url);
	const refresh = fetch(request).then(async (response) => {
		if (response.ok) await (await caches.open(DATA)).put(request.url, response.clone());
		return response;
	});
	if (cached) {
		refresh.catch(() => {});
		return cached;
	}
	return refresh;
}

/** A published file path from a set element ("assets/Name.pdf"), or null for anything off-site. */
function assetPath(src) {
	if (typeof src !== "string" || !src || /^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith("//")) return null;
	const path = "/" + src.replace(/^\.?\/+/, "");
	return path.startsWith("/assets/") ? path : null;
}

function setAssetPaths(set) {
	return (Array.isArray(set?.elements) ? set.elements : [])
		.filter((element) => element?.type === "pdf" || element?.type === "image")
		.map((element) => assetPath(element.src))
		.filter(Boolean);
}

/** Store one published file, asking the server only whether it changed when a copy is already here. */
async function storeAsset(cache, path) {
	const url = dataUrl(path);
	const cached = await cache.match(url);
	const etag = cached?.headers.get("ETag");
	const response = await fetch(url, etag ? { headers: { "If-None-Match": etag } } : {});
	if (response.status === 304) return true;
	if (!response.ok) return Boolean(cached);
	await cache.put(url, response);
	return true;
}

/**
 * Keep every upcoming set, and its files, on the device: the current service
 * plus the next MAX_UPCOMING. `keep` lists files the open page still needs
 * (it may be showing an older set). Returns the dates stored and whether
 * every one of them is complete.
 */
async function cacheUpcomingSets(keep = []) {
	const cache = await caches.open(DATA);
	let index;
	try {
		const response = await fetch(dataUrl("/api/sets"), { cache: "no-cache" });
		if (!response.ok) return { dates: [], complete: false };
		await cache.put(dataUrl("/api/sets"), response.clone());
		index = await response.json();
	} catch {
		return { dates: [], complete: false };
	}
	const published = (Array.isArray(index?.sets) ? index.sets : []).map((set) => set?.date ?? "").filter((date) => DATE_RE.test(date));
	const today = DATE_RE.test(index?.today ?? "") ? index.today : serviceToday();
	const current = pickCurrentDate(published, today);
	const upcoming = published.filter((date) => date >= today).sort().slice(0, MAX_UPCOMING);
	const dates = [...new Set([current, ...upcoming].filter(Boolean))].sort();

	let complete = true;
	const needed = new Set(keep.map(assetPath).filter(Boolean));
	for (const date of dates) {
		const url = dataUrl(`/api/set/${date}`);
		let set = null;
		try {
			const response = await fetch(url, { cache: "no-cache" });
			if (response.ok) {
				await cache.put(url, response.clone());
				set = await response.json();
			}
		} catch {
			// offline mid-pass: fall back to the saved copy below
		}
		if (!set) {
			complete = false;
			set = await (await cache.match(url))?.json().catch(() => null);
		}
		for (const path of setAssetPaths(set)) needed.add(path);
	}
	for (const path of needed) {
		if (!(await storeAsset(cache, path).catch(() => false))) complete = false;
	}

	// Tidy only after a clean pass, so a flaky network never deletes a file a
	// player needs. Unpublished sets go; files no kept set links go.
	if (complete) {
		for (const request of await cache.keys()) {
			const path = new URL(request.url).pathname;
			const date = path.match(/^\/api\/set\/(\d{4}-\d{2}-\d{2})$/)?.[1];
			if (date && !published.includes(date)) await cache.delete(request);
			if (path.startsWith("/assets/") && !needed.has(path)) await cache.delete(request);
		}
	}
	return { dates, complete };
}

self.addEventListener("message", (event) => {
	if (event.data?.type !== "cache-sets") return;
	const keep = Array.isArray(event.data.keep) ? event.data.keep.filter((item) => typeof item === "string") : [];
	event.waitUntil(cacheUpcomingSets(keep).then((result) => {
		event.source?.postMessage({ type: "sets-cached", ...result });
	}));
});

/** App files: the versioned copy, else the network (and keep what the network returns). */
async function shellFirst(request) {
	const cache = await caches.open(SHELL);
	const cached = await cache.match(request.url);
	if (cached) return cached;
	const response = await fetch(request);
	if (response.ok && response.type === "basic") await cache.put(request.url, response.clone());
	return response;
}

async function shellPage(request) {
	const cache = await caches.open(SHELL);
	const cached = await cache.match("/");
	if (cached) return cached;
	return fetch(request);
}

self.addEventListener("fetch", (event) => {
	const request = event.request;
	if (request.method !== "GET") return;
	const url = new URL(request.url);
	if (url.origin !== self.location.origin) return;

	if (url.pathname.startsWith("/api/")) {
		event.respondWith(networkFirst(request));
		return;
	}
	// Every page (/, /device-test, /YYYY-MM-DD, print previews) is the same shell.
	if (request.mode === "navigate") {
		event.respondWith(shellPage(request));
		return;
	}
	if (url.pathname.startsWith("/assets/")) {
		event.respondWith(staleWhileRevalidate(request));
		return;
	}
	event.respondWith(shellFirst(request));
});
