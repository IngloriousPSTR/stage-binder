// stage-sets: the St. Thomas stage app + set publishing API.
//
//   GET  /                   -> app shell (static asset)
//   GET  /YYYY-MM-DD         -> shell; the page fetches that date's set
//   GET  /api/set/current    -> the current service, chosen by date: the
//                               nearest set dated today or later (Pacific
//                               time), else the most recent past one
//   GET  /api/set/YYYY-MM-DD -> KV set:<date>
//   GET  /api/sets           -> index of published sets, newest first, plus
//                               today's date and which set is current
//   PUT  /api/set/YYYY-MM-DD -> write set:<date> only (Bearer auth)
//   DELETE /api/set/YYYY-MM-DD -> unpublish that one date (Bearer auth)
//   GET  /assets/<name>      -> static asset, else KV asset:<name> (weekly
//                               PDFs publish alongside the set; no redeploy)
//   PUT  /api/asset/<name>   -> write KV asset:<name> (Bearer auth)
//   POST /api/upload         -> a staff member's file for one row of a set
//                               dated today or later (X-Staff-Code header;
//                               5 wrong codes per address lock it for 15 min)
//   GET  /assets/pending-<id>.<ext> -> that file, until the plugin files it
//   GET  /api/inbox          -> uploads waiting to be filed (Bearer auth)
//   GET  /api/inbox/<id>     -> one upload's bytes (Bearer auth)
//   DELETE /api/inbox/<id>   -> remove it once filed (Bearer auth)
//
// A set read (GET /api/set/...) lays the pending uploads for that date over
// their rows, so a file shows on the site before it reaches the vault.
//
// Every response carries X-Robots-Tag: noindex, nofollow. The set contains
// licensed SongSelect lyrics; St. Thomas holds the CCLI licenses, and the
// page stays unlisted (not access-controlled) by design. Referrer-Policy
// keeps the unlisted URL from leaking to any site a link points at.
//
// .app is HSTS-preloaded: this is HTTPS-only, always. No http:// path exists.

import { DATE_RE, pickCurrentDate, serviceToday } from "./sets";
import {
	contentMatchesType,
	LOCK_WINDOW_MS,
	LockState,
	lockStatus,
	MAX_INLINE_TEXT,
	MAX_UPLOAD_BYTES,
	mergePending,
	PENDING_ASSET_RE,
	PendingItem,
	registerMiss,
	sanitizeFilename,
	sanitizeName,
	UPLOAD_CATEGORIES,
	UPLOAD_ID_RE,
	UPLOAD_MODES,
	UploadCategory,
	uploadExtension,
	UploadMeta,
	UploadMode
} from "./uploads";

interface KvListKey {
	name: string;
	metadata?: unknown;
}

interface Env {
	SETS: {
		get(key: string, type: "text"): Promise<string | null>;
		getWithMetadata(key: string, type: "arrayBuffer"): Promise<{ value: ArrayBuffer | null; metadata: AssetMetadata | null }>;
		put(key: string, value: string | ArrayBuffer, opts?: { metadata?: Record<string, unknown>; expirationTtl?: number }): Promise<void>;
		delete(key: string): Promise<void>;
		list(opts: { prefix: string; cursor?: string }): Promise<{ keys: KvListKey[]; list_complete: boolean; cursor?: string }>;
	};
	ASSETS: { fetch(request: Request): Promise<Response> };
	PUBLISH_TOKEN?: string;
	/** The 4-digit code staff type to upload. A Worker secret: never in the page or the repo. */
	STAFF_CODE?: string;
}

interface AssetMetadata {
	ct?: string;
	etag?: string;
}

/** What /api/sets returns per set. Stored as KV metadata at publish time. */
interface SetIndexEntry {
	title?: string;
	series?: string;
	start?: string;
	elements?: number;
	songs?: number;
	generatedAt?: string;
}

const ASSET_NAME_RE = /^[\w.-]+$/;
const DOT_ONLY_RE = /^\.+$/;
const MAX_SET_BYTES = 2 * 1024 * 1024;
const MAX_ASSET_BYTES = 20 * 1024 * 1024;

/** Published assets are PDFs and images. Anything else downloads as opaque bytes. */
const SERVABLE_ASSET_TYPES = new Set([
	"application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml", "image/bmp", "image/avif"
]);

const SHELL_CSP = [
	"default-src 'self'",
	"script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
	"style-src 'self' 'unsafe-inline'",
	"img-src 'self' data: blob: https:",
	"font-src 'self'",
	"connect-src 'self'",
	"worker-src 'self' blob:",
	"manifest-src 'self'",
	"object-src 'none'",
	"base-uri 'none'",
	"form-action 'none'",
	"frame-ancestors 'none'"
].join("; ");

/** Constant-time secret check: hash both sides, XOR-compare digests. */
async function secretsMatch(provided: string, secret: string): Promise<boolean> {
	const enc = new TextEncoder();
	const [a, b] = await Promise.all([
		crypto.subtle.digest("SHA-256", enc.encode(provided)),
		crypto.subtle.digest("SHA-256", enc.encode(secret))
	]);
	const av = new Uint8Array(a);
	const bv = new Uint8Array(b);
	let diff = 0;
	for (let i = 0; i < av.length; i++) diff |= av[i] ^ bv[i];
	return diff === 0;
}

async function authorized(request: Request, env: Env): Promise<boolean> {
	const secret = env.PUBLISH_TOKEN;
	if (!secret) return false; // no token configured -> publishing disabled
	const header = request.headers.get("Authorization") ?? "";
	return secretsMatch(header.startsWith("Bearer ") ? header.slice(7) : "", secret);
}

async function sha256Hex(data: ArrayBuffer | string): Promise<string> {
	const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
	return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function withHeaders(res: Response, extra: Record<string, string> = {}): Response {
	const out = new Response(res.body, res);
	out.headers.set("X-Robots-Tag", "noindex, nofollow");
	out.headers.set("X-Content-Type-Options", "nosniff");
	out.headers.set("Referrer-Policy", "no-referrer");
	for (const [k, v] of Object.entries(extra)) out.headers.set(k, v);
	return out;
}

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
	return withHeaders(
		new Response(JSON.stringify(body), {
			status,
			headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra }
		})
	);
}

/** True when the client already holds this exact representation. */
function notModified(request: Request, etag: string): boolean {
	const header = request.headers.get("If-None-Match");
	if (!header) return false;
	return header.split(",").some((candidate) => {
		const tag = candidate.trim().replace(/^W\//, "");
		return tag === etag || tag === "*";
	});
}

/** Answer a GET or HEAD with a validator, so a slow network can skip the body. */
function conditional(request: Request, body: ArrayBuffer | string, etag: string, headers: Record<string, string>): Response {
	const all = { ...headers, ETag: etag };
	if (notModified(request, etag)) return withHeaders(new Response(null, { status: 304, headers: all }));
	return withHeaders(new Response(request.method === "HEAD" ? null : body, { headers: all }));
}

async function serveShell(request: Request, env: Env, status = 200): Promise<Response> {
	const shellUrl = new URL("/index.html", request.url);
	const res = await env.ASSETS.fetch(new Request(shellUrl, { headers: request.headers }));
	if (!res.ok && res.status !== 304) return withHeaders(res);
	// The shell must revalidate so a redeploy reaches everyone next load;
	// the service worker handles the offline case.
	const shell = status === 200 ? res : new Response(res.body, { status, headers: res.headers });
	return withHeaders(shell, { "Cache-Control": "no-cache", "Content-Security-Policy": SHELL_CSP });
}

function setIndexEntry(parsed: { service?: Record<string, unknown>; generatedAt?: unknown; elements: unknown[] }): SetIndexEntry {
	const text = (value: unknown) => (typeof value === "string" ? value.slice(0, 160) : "");
	return {
		title: text(parsed.service?.title),
		series: text(parsed.service?.series),
		start: text(parsed.service?.startLabel),
		elements: parsed.elements.length,
		songs: parsed.elements.filter((element) => {
			const type = (element as { type?: unknown } | null)?.type;
			return type === "song" || type === "chords" || type === "pdf";
		}).length,
		generatedAt: text(parsed.generatedAt)
	};
}

function legacyDate(stored: string): string | null {
	try {
		const date = (JSON.parse(stored) as { service?: { date?: unknown } } | null)?.service?.date;
		return typeof date === "string" ? date : null;
	} catch {
		return null;
	}
}

async function listSets(env: Env): Promise<Array<SetIndexEntry & { date: string }>> {
	const sets: Array<SetIndexEntry & { date: string }> = [];
	let cursor: string | undefined;
	do {
		const page = await env.SETS.list({ prefix: "set:", ...(cursor ? { cursor } : {}) });
		for (const key of page.keys) {
			const date = key.name.slice("set:".length);
			if (DATE_RE.test(date)) sets.push({ date, ...((key.metadata as SetIndexEntry | null) ?? {}) });
		}
		cursor = page.list_complete ? undefined : page.cursor;
	} while (cursor);
	return sets.sort((a, b) => b.date.localeCompare(a.date));
}

/** How many sets the index returns: everything upcoming, then the most recent past ones. */
const MAX_INDEX_SETS = 60;

/**
 * The KV key of the current service. Sets published before this rule existed
 * only have the legacy "set:current" pointer, so that still answers when no
 * dated set is stored.
 */
async function currentSetKey(env: Env): Promise<string> {
	const current = pickCurrentDate((await listSets(env)).map((set) => set.date), serviceToday());
	return current ? `set:${current}` : "set:current";
}

// --- staff uploads -------------------------------------------------------------

/**
 * Every pending upload's details live in one KV value, so a set read and the
 * plugin's once-a-minute inbox check each cost one KV read, never a KV list.
 * GET /api/inbox?scan=1 rebuilds it from the stored files themselves.
 */
const INBOX_INDEX = "inbox:index";
const UPLOAD_CONTENT_TYPES: Record<string, string> = {
	pdf: "application/pdf",
	md: "text/plain; charset=utf-8",
	chordpro: "text/plain; charset=utf-8"
};

function isUploadMeta(value: unknown): value is UploadMeta {
	const meta = value as Partial<UploadMeta> | null;
	return Boolean(meta) && typeof meta === "object" && UPLOAD_ID_RE.test(String(meta!.id ?? "")) && DATE_RE.test(String(meta!.date ?? ""));
}

async function readInbox(env: Env): Promise<UploadMeta[]> {
	const stored = await env.SETS.get(INBOX_INDEX, "text");
	if (!stored) return [];
	try {
		const parsed = JSON.parse(stored) as unknown;
		return Array.isArray(parsed) ? parsed.filter(isUploadMeta) : [];
	} catch {
		return [];
	}
}

async function writeInbox(env: Env, items: UploadMeta[]): Promise<void> {
	if (items.length === 0) await env.SETS.delete(INBOX_INDEX);
	else await env.SETS.put(INBOX_INDEX, JSON.stringify(items));
}

/** The slow, exact answer: list the stored uploads and rewrite the index from them. */
async function scanInbox(env: Env): Promise<UploadMeta[]> {
	const items: UploadMeta[] = [];
	let cursor: string | undefined;
	do {
		const page = await env.SETS.list({ prefix: "upload:", ...(cursor ? { cursor } : {}) });
		for (const key of page.keys) if (isUploadMeta(key.metadata)) items.push(key.metadata);
		cursor = page.list_complete ? undefined : page.cursor;
	} while (cursor);
	items.sort((a, b) => a.time.localeCompare(b.time) || a.id.localeCompare(b.id));
	await writeInbox(env, items);
	return items;
}

/** A stored set with that date's pending uploads laid over their rows. */
async function withPending(env: Env, stored: string, date: string | null): Promise<string> {
	const inbox = await readInbox(env);
	if (inbox.length === 0) return stored;
	let parsed: { elements?: unknown; service?: { date?: unknown } };
	try {
		parsed = JSON.parse(stored);
	} catch {
		return stored;
	}
	const setDate = date ?? (typeof parsed?.service?.date === "string" ? parsed.service.date : "");
	const mine = inbox.filter((item) => item.date === setDate);
	if (mine.length === 0 || !Array.isArray(parsed?.elements)) return stored;
	const pending: PendingItem[] = [];
	for (const item of mine) {
		const inline = item.ext !== "pdf" && item.bytes <= MAX_INLINE_TEXT;
		pending.push({ ...item, text: inline ? await env.SETS.get(`upload:${item.id}`, "text") : null });
	}
	return JSON.stringify(mergePending(parsed as { elements: Array<Record<string, unknown>> }, pending));
}

function clientAddress(request: Request): string {
	return (request.headers.get("CF-Connecting-IP") ?? "unknown").slice(0, 64);
}

async function readLock(env: Env, address: string): Promise<LockState | null> {
	try {
		return JSON.parse((await env.SETS.get(`lock:${address}`, "text")) ?? "null") as LockState | null;
	} catch {
		return null;
	}
}

function newUploadId(): string {
	const random = [...crypto.getRandomValues(new Uint8Array(6))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
	return `${Date.now().toString(36).padStart(9, "0")}${random}`;
}

async function handleUpload(request: Request, env: Env): Promise<Response> {
	if (request.method !== "POST") return json({ error: "method not allowed" }, 405, { Allow: "POST" });
	if (!env.STAFF_CODE) return json({ error: "uploads are not set up", reason: "not-configured" }, 503);

	// The code is checked before the body is read, so a wrong code costs nothing.
	const address = clientAddress(request);
	const now = Date.now();
	const lock = await readLock(env, address);
	const status = lockStatus(lock, now);
	if (status.locked) return json({ error: "too many wrong codes", reason: "locked", minutes: status.minutesLeft }, 429);
	if (!(await secretsMatch(request.headers.get("X-Staff-Code") ?? "", env.STAFF_CODE))) {
		const next = registerMiss(lock, now);
		await env.SETS.put(`lock:${address}`, JSON.stringify(next), { expirationTtl: Math.ceil(LOCK_WINDOW_MS / 1000) });
		const after = lockStatus(next, now);
		if (after.locked) return json({ error: "too many wrong codes", reason: "locked", minutes: after.minutesLeft }, 429);
		return json({ error: "wrong staff code", reason: "code", triesLeft: after.triesLeft }, 401);
	}

	// Multipart framing adds a little on top of the file itself.
	if (Number(request.headers.get("Content-Length") ?? 0) > MAX_UPLOAD_BYTES + 64 * 1024) {
		return json({ error: "file too large", reason: "size" }, 413);
	}
	let form: FormData;
	try {
		form = await request.formData();
	} catch {
		return json({ error: "expected a form with a file", reason: "form" }, 400);
	}
	const field = (name: string) => {
		const value = form.get(name);
		return typeof value === "string" ? value : "";
	};
	const date = field("date");
	if (!DATE_RE.test(date)) return json({ error: "date must be YYYY-MM-DD", reason: "date" }, 400);
	if (date < serviceToday()) return json({ error: "uploads are closed for past services", reason: "past" }, 403);
	const name = sanitizeName(field("name"));
	if (!name) return json({ error: "a name is required", reason: "name" }, 400);
	const mode = field("mode") as UploadMode;
	if (!UPLOAD_MODES.includes(mode)) return json({ error: "unknown mode", reason: "mode" }, 400);
	const category = field("category") as UploadCategory | "";
	if (category !== "" && !UPLOAD_CATEGORIES.includes(category)) return json({ error: "unknown category", reason: "category" }, 400);
	if (mode === "append" && category === "") return json({ error: "an added item needs a category", reason: "category" }, 400);
	const slotIndex = mode === "append" ? -1 : Number(field("slotIndex"));
	if (!Number.isInteger(slotIndex) || slotIndex < -1 || slotIndex > 500 || (mode !== "append" && slotIndex < 0)) {
		return json({ error: "bad row", reason: "slot" }, 400);
	}
	const songOrdinal = Number(field("songOrdinal") || 0);

	const file = form.get("file");
	if (!file || typeof file === "string") return json({ error: "no file", reason: "form" }, 400);
	const filename = sanitizeFilename((file as File).name);
	const ext = uploadExtension(filename);
	if (!ext) return json({ error: "only PDF, .chordpro and .md files are accepted", reason: "type" }, 415);
	const buf = await (file as File).arrayBuffer();
	if (buf.byteLength === 0) return json({ error: "the file is empty", reason: "empty" }, 400);
	if (buf.byteLength > MAX_UPLOAD_BYTES) return json({ error: "file too large", reason: "size" }, 413);
	if (!contentMatchesType(ext, new Uint8Array(buf))) return json({ error: `that does not look like a .${ext} file`, reason: "type" }, 415);
	if ((await env.SETS.get(`set:${date}`, "text")) === null) return json({ error: "no set published for that date", reason: "date" }, 404);

	const song = mode === "append" ? category === "Song" : field("song") === "1";
	const meta: UploadMeta = {
		id: newUploadId(),
		date,
		slot: field("slot").replace(/\s+/g, " ").trim().slice(0, 80),
		slotIndex,
		song,
		songOrdinal: song && Number.isInteger(songOrdinal) && songOrdinal > 0 && songOrdinal < 100 ? songOrdinal : 0,
		mode,
		category,
		name,
		filename,
		ext,
		bytes: buf.byteLength,
		time: new Date(now).toISOString()
	};
	await env.SETS.put(`upload:${meta.id}`, buf, { metadata: meta as unknown as Record<string, unknown> });
	await writeInbox(env, [...(await readInbox(env)).filter((item) => item.id !== meta.id), meta]);
	return json({ ok: true, id: meta.id, pending: meta });
}

async function handleInbox(request: Request, env: Env, url: URL): Promise<Response> {
	if (!(await authorized(request, env))) return json({ error: "unauthorized" }, 401);
	const id = url.pathname.slice("/api/inbox".length).replace(/^\//, "");
	if (id === "") {
		if (request.method !== "GET") return json({ error: "method not allowed" }, 405, { Allow: "GET" });
		return json({ items: url.searchParams.get("scan") === "1" ? await scanInbox(env) : await readInbox(env) });
	}
	if (!UPLOAD_ID_RE.test(id)) return json({ error: "bad upload id" }, 400);
	if (request.method === "GET") {
		const { value } = await env.SETS.getWithMetadata(`upload:${id}`, "arrayBuffer");
		if (!value) return json({ error: "no such upload" }, 404);
		return withHeaders(new Response(value, { headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store" } }));
	}
	if (request.method === "DELETE") {
		const inbox = await readInbox(env);
		const { value } = await env.SETS.getWithMetadata(`upload:${id}`, "arrayBuffer");
		await env.SETS.delete(`upload:${id}`);
		if (inbox.some((item) => item.id === id)) await writeInbox(env, inbox.filter((item) => item.id !== id));
		return json({ ok: true, id, existed: value !== null });
	}
	return json({ error: "method not allowed" }, 405, { Allow: "GET, DELETE" });
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);
		const path = url.pathname;
		const reading = request.method === "GET" || request.method === "HEAD";

		// --- API: index of published sets ------------------------------------
		if (path === "/api/sets") {
			if (!reading) return json({ error: "method not allowed" }, 405, { Allow: "GET, HEAD" });
			const all = await listSets(env);
			const today = serviceToday();
			const upcoming = all.filter((set) => set.date >= today);
			// Newest first. Every upcoming set is listed; the cap only trims old ones.
			const sets = all.slice(0, Math.max(MAX_INDEX_SETS, upcoming.length));
			return json({ sets, today, current: pickCurrentDate(all.map((set) => set.date), today) });
		}

		// --- API: staff uploads and the plugin's inbox ------------------------
		if (path === "/api/upload") return handleUpload(request, env);
		if (path === "/api/inbox" || path.startsWith("/api/inbox/")) return handleInbox(request, env, url);

		// --- API: sets -------------------------------------------------------
		const setMatch = path.match(/^\/api\/set\/([\w-]+)$/);
		if (setMatch) {
			const key = setMatch[1];
			if (reading) {
				if (key === "device-test") {
					const fixtureUrl = new URL("/device-test-set.json", request.url);
					const fixture = await env.ASSETS.fetch(new Request(fixtureUrl, { headers: request.headers }));
					return withHeaders(fixture, { "Cache-Control": "no-store" });
				}
				const name = key === "current" ? await currentSetKey(env) : DATE_RE.test(key) ? `set:${key}` : null;
				if (!name) return json({ error: "bad set id" }, 400);
				const published = await env.SETS.get(name, "text");
				if (published === null) return json({ error: "no set published" }, 404);
				const stored = await withPending(env, published, name === "set:current" ? null : name.slice("set:".length));
				return conditional(request, stored, `"${(await sha256Hex(stored)).slice(0, 32)}"`, {
					"Content-Type": "application/json; charset=utf-8",
					"Cache-Control": "no-cache"
				});
			}
			if (request.method === "PUT") {
				if (!(await authorized(request, env))) return json({ error: "unauthorized" }, 401);
				if (!DATE_RE.test(key)) return json({ error: "set id must be YYYY-MM-DD" }, 400);
				const body = await request.text();
				if (new TextEncoder().encode(body).byteLength > MAX_SET_BYTES) return json({ error: "set too large" }, 413);
				let parsed: { elements?: unknown[]; service?: Record<string, unknown>; generatedAt?: unknown };
				try {
					parsed = JSON.parse(body);
				} catch {
					return json({ error: "body is not JSON" }, 400);
				}
				if (parsed === null || typeof parsed !== "object" || !Array.isArray(parsed.elements) || parsed.elements.length === 0) {
					return json({ error: "set has no elements" }, 400);
				}
				const declared = parsed.service?.date;
				if (typeof declared === "string" && DATE_RE.test(declared) && declared !== key) {
					return json({ error: `set is dated ${declared} but was sent to ${key}` }, 400);
				}
				const metadata = { metadata: setIndexEntry(parsed as { elements: unknown[] }) as Record<string, unknown> };
				// One write, one date. Which set is "current" is worked out from the
				// dates at read time, so publishing an old service never takes over
				// the home page.
				await env.SETS.put(`set:${key}`, body, metadata);
				return json({ ok: true, date: key, elements: parsed.elements.length });
			}
			if (request.method === "DELETE") {
				if (!(await authorized(request, env))) return json({ error: "unauthorized" }, 401);
				if (!DATE_RE.test(key)) return json({ error: "set id must be YYYY-MM-DD" }, 400);
				const existed = (await env.SETS.get(`set:${key}`, "text")) !== null;
				await env.SETS.delete(`set:${key}`);
				// A leftover legacy pointer for this same date must not bring it back.
				// Assets stay: another date's set may link the same file.
				const legacy = await env.SETS.get("set:current", "text");
				if (legacy !== null && legacyDate(legacy) === key) await env.SETS.delete("set:current");
				return json({ ok: true, date: key, existed });
			}
			return json({ error: "method not allowed" }, 405, { Allow: "GET, HEAD, PUT, DELETE" });
		}

		// --- API: weekly assets (PDFs referenced by the set) ------------------
		const assetPut = path.match(/^\/api\/asset\/([^/]+)$/);
		if (assetPut) {
			if (request.method !== "PUT") return json({ error: "method not allowed" }, 405, { Allow: "PUT" });
			if (!(await authorized(request, env))) return json({ error: "unauthorized" }, 401);
			const name = assetPut[1];
			if (!ASSET_NAME_RE.test(name) || DOT_ONLY_RE.test(name)) return json({ error: "bad asset name" }, 400);
			const declaredLength = Number(request.headers.get("Content-Length") ?? 0);
			if (declaredLength > MAX_ASSET_BYTES) return json({ error: "asset too large" }, 413);
			const buf = await request.arrayBuffer();
			if (buf.byteLength === 0) return json({ error: "empty body" }, 400);
			if (buf.byteLength > MAX_ASSET_BYTES) return json({ error: "asset too large" }, 413);
			const ct = (request.headers.get("Content-Type") ?? "application/octet-stream").split(";")[0].trim().toLowerCase();
			const etag = `"${(await sha256Hex(buf)).slice(0, 32)}"`;
			await env.SETS.put(`asset:${name}`, buf, { metadata: { ct, etag } });
			return json({ ok: true, name, bytes: buf.byteLength });
		}

		if (!reading) return json({ error: "method not allowed" }, 405, { Allow: "GET, HEAD" });

		// --- static assets, with KV fallback for published ones ---------------
		if (path.startsWith("/assets/")) {
			const staticRes = await env.ASSETS.fetch(request);
			if (staticRes.status !== 404) {
				return withHeaders(staticRes, { "Cache-Control": "public, max-age=86400" });
			}
			const name = path.slice("/assets/".length);
			const pendingFile = PENDING_ASSET_RE.exec(name);
			if (pendingFile) {
				// A staff upload waiting to be filed. Same rules as a published file: data only, no script.
				const { value } = await env.SETS.getWithMetadata(`upload:${pendingFile[1]}`, "arrayBuffer");
				if (value) {
					return conditional(request, value, `"${(await sha256Hex(value)).slice(0, 32)}"`, {
						"Content-Type": UPLOAD_CONTENT_TYPES[pendingFile[2]] ?? "application/octet-stream",
						"Cache-Control": "no-cache",
						"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox"
					});
				}
			} else if (ASSET_NAME_RE.test(name) && !DOT_ONLY_RE.test(name)) {
				const { value, metadata } = await env.SETS.getWithMetadata(`asset:${name}`, "arrayBuffer");
				if (value) {
					const stored = metadata?.ct ?? "application/octet-stream";
					const headers = {
						"Content-Type": SERVABLE_ASSET_TYPES.has(stored) ? stored : "application/octet-stream",
						// A republish may replace a PDF under the same name: always revalidate,
						// but let the ETag turn an unchanged file into an empty 304.
						"Cache-Control": "no-cache",
						// Published files are data. Never let one run script on this origin.
						"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox"
					};
					const etag = metadata?.etag ?? `"${(await sha256Hex(value)).slice(0, 32)}"`;
					return conditional(request, value, etag, headers);
				}
			}
			return withHeaders(staticRes);
		}

		// --- shell: /, /device-test, and /YYYY-MM-DD ---------------------------
		if (path === "/" || path === "/index.html" || /^\/device-test\/?$/.test(path) || DATE_RE.test(path.slice(1).replace(/\/$/, ""))) {
			return serveShell(request, env);
		}

		// --- everything else: static (sw.js, manifest, robots.txt, fonts) ------
		const res = await env.ASSETS.fetch(request);
		if (res.status === 404 && (request.headers.get("Accept") ?? "").includes("text/html")) {
			// A mistyped set link still lands in the app, which explains itself.
			return serveShell(request, env, 404);
		}
		if (path === "/sw.js") return withHeaders(res, { "Cache-Control": "no-cache" });
		return withHeaders(res);
	}
};
