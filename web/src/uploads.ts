// Staff uploads: the pure rules. A staff member drops a file on a row of the
// order of service; the Worker keeps it in KV as "pending" and lays it over
// that row for everyone until the Obsidian plugin files it in the vault.
// No Worker or KV types here, so the tests can import it directly.
import { chordproSongElement } from "../../src/core/web-set";

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const UPLOAD_EXTENSIONS = ["pdf", "chordpro", "md"] as const;
export type UploadExtension = (typeof UPLOAD_EXTENSIONS)[number];
export const UPLOAD_MODES = ["replace", "before", "after", "append"] as const;
export type UploadMode = (typeof UPLOAD_MODES)[number];
export const UPLOAD_CATEGORIES = ["Song", "Sermon", "Liturgy", "Other"] as const;
export type UploadCategory = (typeof UPLOAD_CATEGORIES)[number];

/** Wrong staff codes allowed per address before a lockout, and how long the count lasts. */
export const LOCK_TRIES = 5;
export const LOCK_WINDOW_MS = 15 * 60 * 1000;
/** Markdown and chord charts are shown inline while pending; anything longer waits for filing. */
export const MAX_INLINE_TEXT = 300 * 1024;

export const UPLOAD_ID_RE = /^[a-z0-9]{10,32}$/;
export const PENDING_ASSET_RE = /^pending-([a-z0-9]{10,32})\.(pdf|chordpro|md)$/;

/** Stored as KV metadata on upload:{id} (1024 bytes at most, so every text field is capped). */
export interface UploadMeta {
	id: string;
	/** Service date, YYYY-MM-DD. */
	date: string;
	/** The row's title on the site when the file was dropped ("Sermon", "Song 2"). */
	slot: string;
	/** The row's position in the published order, 0-based. -1 for "Add item". */
	slotIndex: number;
	/** True when the row is a song row. */
	song: boolean;
	/** 1-based position among the song rows, 0 when the row is not a song. */
	songOrdinal: number;
	mode: UploadMode;
	/** What an added item is. Empty for a file dropped on an existing row. */
	category: UploadCategory | "";
	/** The uploader's name, already sanitized. */
	name: string;
	filename: string;
	ext: UploadExtension;
	bytes: number;
	/** ISO time the Worker accepted it. */
	time: string;
}

/**
 * The name ends up as "@Name" in a Markdown line, so only letters, spaces,
 * apostrophes, hyphens and periods survive. 40 characters at most.
 */
export function sanitizeName(raw: unknown): string {
	return String(raw ?? "")
		.normalize("NFC")
		.replace(/[‘’ʼ]/g, "'")
		.replace(/[^\p{L}\p{M} '.-]/gu, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 40)
		.trim();
}

/** A file name safe to store and to put in a wikilink: no folders, no link syntax. */
export function sanitizeFilename(raw: unknown): string {
	const base = String(raw ?? "").split(/[\\/]/).pop() ?? "";
	const clean = base
		.normalize("NFC")
		.replace(/[\u0000-\u001f\u007f]/g, "")
		.replace(/[[\]|#^:*?"<>]/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/^\.+/, "");
	const dot = clean.lastIndexOf(".");
	if (dot <= 0) return clean.slice(0, 100);
	const ext = clean.slice(dot).toLowerCase();
	return clean.slice(0, dot).trim().slice(0, 100 - ext.length) + ext;
}

export function uploadExtension(filename: string): UploadExtension | null {
	const ext = filename.includes(".") ? filename.slice(filename.lastIndexOf(".") + 1).toLowerCase() : "";
	return (UPLOAD_EXTENSIONS as readonly string[]).includes(ext) ? (ext as UploadExtension) : null;
}

/** A PDF must start with the PDF signature; text files must be real UTF-8 text. */
export function contentMatchesType(ext: UploadExtension, bytes: Uint8Array): boolean {
	if (ext === "pdf") {
		const head = String.fromCharCode(...bytes.subarray(0, 5));
		return head === "%PDF-";
	}
	if (bytes.subarray(0, 8192).includes(0)) return false;
	try {
		new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		return true;
	} catch {
		return false;
	}
}

/** "2026-11-22 sermon_final-v2.pdf" -> "sermon final v2": a readable title for a new row. */
export function titleFromFilename(filename: string): string {
	const stem = filename.replace(/\.[^.]+$/, "");
	const text = stem
		.replace(/^\s*\d{4}-\d{2}-\d{2}\s*/, "")
		.replace(/[_]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	return text || stem.trim() || "New file";
}

// --- lockout -----------------------------------------------------------------

export interface LockState {
	count: number;
	/** Epoch ms of the first wrong try in this window. */
	first: number;
}

export interface LockStatus {
	locked: boolean;
	triesLeft: number;
	/** Whole minutes until the lockout ends, 0 when not locked. */
	minutesLeft: number;
}

function liveLock(state: LockState | null, now: number): LockState | null {
	if (!state || !Number.isFinite(state.count) || !Number.isFinite(state.first)) return null;
	return now - state.first < LOCK_WINDOW_MS ? state : null;
}

export function lockStatus(state: LockState | null, now: number): LockStatus {
	const live = liveLock(state, now);
	if (!live) return { locked: false, triesLeft: LOCK_TRIES, minutesLeft: 0 };
	const locked = live.count >= LOCK_TRIES;
	return {
		locked,
		triesLeft: Math.max(0, LOCK_TRIES - live.count),
		minutesLeft: locked ? Math.max(1, Math.ceil((live.first + LOCK_WINDOW_MS - now) / 60000)) : 0
	};
}

/** One more wrong try. The window starts at the first miss and does not slide. */
export function registerMiss(state: LockState | null, now: number): LockState {
	const live = liveLock(state, now);
	return live ? { count: live.count + 1, first: live.first } : { count: 1, first: now };
}

// --- the pending overlay ---------------------------------------------------------

export interface PendingItem extends UploadMeta {
	/** The file's text, for Markdown and chord charts small enough to show inline. */
	text?: string | null;
}

type SetElement = Record<string, unknown>;

const plain = (value: unknown) => (typeof value === "string" ? value : "");
const sameTitle = (a: unknown, b: unknown) => plain(a).trim().toLowerCase() === plain(b).trim().toLowerCase() && plain(a).trim() !== "";
/** "@Preacher Name" publishes as the host "Preacher Name": a blank waiting for a person. */
const isPlaceholderHost = (host: string) => host.trim() === "" || /(?:^|\s)Name$/.test(host.trim());

function stripFrontmatter(text: string): string {
	const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(text);
	return (match ? text.slice(match[0].length) : text).trim();
}

/** What a pending upload looks like as a row of the set. `base` is the row it was dropped on. */
export function pendingElement(item: PendingItem, base: SetElement | null): SetElement {
	const onRow = item.mode === "replace" && base !== null;
	const title = onRow && !item.song ? plain(base.title) || item.slot : titleFromFilename(item.filename);
	const host = item.song && base ? plain(base.host) : onRow && !isPlaceholderHost(plain(base.host)) ? plain(base.host) : item.name;
	const common: SetElement = {
		title,
		time: base ? plain(base.time) : "",
		mins: onRow ? plain(base.mins) : "",
		host,
		// The published row this file sits on, by its published name: a later drop on it still finds the row.
		...(onRow ? { slot: plain(base.title) } : {}),
		// A song row stays a song row while its new chart is pending.
		...(item.song ? { songRow: true } : {}),
		pending: true,
		pendingId: item.id,
		pendingBy: item.name,
		pendingFile: item.filename
	};
	const spokenKind = item.category && item.category !== "Song" ? item.category : "Liturgy";
	if (item.ext === "pdf") {
		return { type: "pdf", kind: "PDF", src: `assets/pending-${item.id}.pdf`, ...common };
	}
	if (typeof item.text !== "string") {
		return { type: "card", kind: "New", note: `${item.filename} was just sent. It will show here once it is filed, in a minute or two.`, ...common };
	}
	if (item.ext === "md") {
		return { type: "prose", kind: item.song ? "Song" : spokenKind, markdown: stripFrontmatter(item.text), ...common };
	}
	// A chord chart is drawn like a published one (same converter as the plugin), in its own key.
	try {
		const chart = chordproSongElement(item.text);
		return { ...chart, ...common, title: plain(chart.title) !== "Song" ? plain(chart.title) : common.title };
	} catch {
		return { type: "prose", kind: "Song", markdown: `~~~~\n${item.text.replace(/~~~~/g, "~~~")}\n~~~~`, ...common };
	}
}

function revision(ids: string[]): string {
	let hash = 2166136261;
	for (const char of ids.join(".")) {
		hash ^= char.charCodeAt(0);
		hash = Math.imul(hash, 16777619);
	}
	return `${ids.length}-${(hash >>> 0).toString(16)}`;
}

/**
 * Lay pending uploads over a published set, oldest first. The stored set is
 * not changed. A row is found by its position, then by its title if the set
 * was republished in a different order; a file with no row left goes last.
 */
export function mergePending<T extends { elements: SetElement[] }>(set: T, pending: PendingItem[]): T & { pendingRev?: string } {
	if (pending.length === 0) return set;
	const rows = set.elements.map((el, origin) => ({ origin: origin as number | null, el, original: el }));
	const ordered = [...pending].sort((a, b) => a.time.localeCompare(b.time) || a.id.localeCompare(b.id));
	for (const item of ordered) {
		let at = -1;
		if (item.mode !== "append") {
			at = rows.findIndex((row) => row.origin === item.slotIndex && sameTitle(row.original.title, item.slot));
			if (at < 0) at = rows.findIndex((row) => row.origin !== null && sameTitle(row.original.title, item.slot));
		}
		if (at < 0) {
			rows.push({ origin: null, el: pendingElement({ ...item, mode: "append" }, null), original: {} });
		} else if (item.mode === "replace") {
			rows[at].el = pendingElement(item, rows[at].original);
		} else {
			const el = pendingElement(item, rows[at].original);
			rows.splice(item.mode === "before" ? at : at + 1, 0, { origin: null, el, original: {} });
		}
	}
	// "origin" is each row's place in the published order, so a later drop still
	// names the right row once pending rows have been slotted in around it.
	const elements = rows.map((row) => (row.origin === null ? row.el : { ...row.el, origin: row.origin }));
	return { ...set, elements, pendingRev: revision(ordered.map((item) => item.id)) };
}
