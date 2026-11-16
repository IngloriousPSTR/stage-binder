// The staff-upload inbox: fetch what staff dropped on the web stage, file each
// one in the vault, point the setlist line at it, and republish that set.
// Compiled out of the community build (only register.ts imports it, inside
// the web-stage hook). The rules live in core/inbox-filing.ts; this file does
// the vault and network work, with both injectable so it is tested without
// Obsidian or a server.
import { App, TFile, requestUrl } from "obsidian";
import { archivePath, FilingFolders, InboxUpload, planFiling } from "../core/inbox-filing";
import { selectUpcomingSetlists } from "../core/upcoming";
import { setlistNotesIn } from "./upcoming";

export interface InboxRequest {
	url: string;
	method: "GET" | "DELETE";
	headers: Record<string, string>;
}

export interface InboxResponse {
	status: number;
	json?: unknown;
	arrayBuffer?: ArrayBuffer;
}

export type InboxRequester = (request: InboxRequest) => Promise<InboxResponse>;

/** One line of the filing log (kept in the plugin's own data folder, never in the vault's notes). */
export interface FilingLogEntry {
	time: string;
	id: string;
	date: string;
	slot: string;
	mode: string;
	name: string;
	filename: string;
	/** Where the file was written. */
	path: string;
	setlist: string;
	matched: boolean;
	/** Where the file that was already at `path` went, when there was one. */
	archived: string | null;
	lineBefore: string | null;
	lineAfter: string;
	summary: string;
}

export interface InboxDeps {
	app: App;
	host: string;
	token: string;
	setlistsFolder: string;
	songsFolder: string;
	folders: FilingFolders;
	/** Ids this device already filed: a retry only finishes the hand-off, it never files twice. */
	filed: Set<string>;
	log: (entry: FilingLogEntry) => Promise<void>;
	/** Publish one setlist again so the site shows the filed version. */
	republish: (setlist: TFile) => Promise<void>;
	/** Turns a Markdown song into a ChordPro chart when the private converter is in the build. */
	convertMdSong?: ((text: string) => string) | null;
	request?: InboxRequester;
	now?: () => Date;
	/** Ask the site to rebuild its list from the stored files (slower; used now and then). */
	scan?: boolean;
	/** Republish attempts that failed so far, per upload id. Kept by the caller between passes. */
	republishFailures?: Map<string, number>;
}

export interface InboxPassResult {
	filed: FilingLogEntry[];
	/** Uploads left in the inbox, with the reason. */
	waiting: Array<{ id: string; reason: string }>;
	republished: string[];
	problems: string[];
}

/** After this many failed republishes the upload leaves the inbox anyway: the file is safe in the vault. */
export const MAX_REPUBLISH_TRIES = 5;

export async function obsidianInboxRequest(request: InboxRequest): Promise<InboxResponse> {
	const response = await requestUrl({ ...request, throw: false });
	let json: unknown;
	try { json = JSON.parse(response.text); } catch { json = undefined; }
	return { status: response.status, json, arrayBuffer: response.arrayBuffer };
}

const ok = (response: InboxResponse) => response.status >= 200 && response.status < 300;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

function isUpload(value: unknown): value is InboxUpload {
	const item = value as Partial<InboxUpload> | null;
	return Boolean(item) && typeof item === "object"
		&& /^[a-z0-9]{10,32}$/.test(String(item!.id ?? ""))
		&& /^\d{4}-\d{2}-\d{2}$/.test(String(item!.date ?? ""))
		&& ["replace", "before", "after", "append"].includes(String(item!.mode))
		&& ["pdf", "chordpro", "md"].includes(String(item!.ext))
		&& typeof item!.filename === "string" && typeof item!.name === "string";
}

async function ensureFolder(app: App, folder: string): Promise<void> {
	let path = "";
	for (const part of folder.split("/").filter(Boolean)) {
		path = path ? `${path}/${part}` : part;
		if (app.vault.getAbstractFileByPath(path)) continue;
		try {
			await app.vault.createFolder(path);
		} catch {
			// Created meanwhile (sync, another device): nothing to do.
		}
	}
}

const parentFolder = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** The setlist note for a date: the same note "Publish upcoming sets" would publish for it. */
export function setlistForDate(app: App, setlistsFolder: string, date: string): TFile | null {
	const notes = setlistNotesIn(app, setlistsFolder);
	const chosen = selectUpcomingSetlists(notes, date, 0, 0).selected[0];
	return chosen ? notes.find((note) => note.path === chosen.path) ?? null : null;
}

/** File one upload. Returns the log entry; throws before anything is written if it cannot. */
async function fileOne(deps: InboxDeps, upload: InboxUpload, setlist: TFile, bytes: ArrayBuffer): Promise<FilingLogEntry> {
	const { app } = deps;
	const now = (deps.now ?? (() => new Date()))();
	// Case does not tell two files apart on a Mac, so a path taken in any casing counts as taken.
	const vault = app.vault as typeof app.vault & { getAbstractFileByPathInsensitive?(path: string): unknown };
	const taken = (path: string) => Boolean(vault.getAbstractFileByPath(path) ?? vault.getAbstractFileByPathInsensitive?.(path));
	const base = {
		setlistBasename: setlist.basename,
		upload,
		folders: deps.folders,
		songsFolder: deps.songsFolder,
		exists: taken
	};
	let text = upload.ext === "pdf" ? null : new TextDecoder().decode(bytes);
	let ext: string = upload.ext;
	const source = await app.vault.read(setlist);
	let plan = planFiling({ ...base, source, ext, text });
	if (upload.ext === "md" && plan.kind === "song" && plan.matched && deps.convertMdSong && text !== null) {
		// A Markdown song becomes a chart when the converter is in this build.
		try {
			const converted = deps.convertMdSong(text);
			if (converted.trim()) {
				text = converted;
				ext = "chordpro";
				plan = planFiling({ ...base, source, ext, text });
			}
		} catch (err) {
			console.error("Stage Binder: converting an uploaded song failed; filing it as Markdown", err);
		}
	}

	// Never overwrite. A song never lands on an existing file at all (the plan picked a dated
	// name beside it, and the library chart stays put for the other setlists that link it).
	// A script for this one service replaces the earlier one, which moves to Archive/ first.
	let archived: string | null = null;
	const existing = plan.kind === "script" ? app.vault.getAbstractFileByPath(plan.path) : null;
	if (existing) {
		archived = archivePath(plan.path, now);
		await ensureFolder(app, parentFolder(archived));
		await app.vault.rename(existing, archived);
	}
	await ensureFolder(app, parentFolder(plan.path));
	if (text === null) await app.vault.createBinary(plan.path, bytes);
	else await app.vault.create(plan.path, text);

	// Rewrite against the note as it is at this instant, in case it changed while the file was written.
	await app.vault.process(setlist, (current) => (current === source
		? plan.source
		// The file just written is this upload's own: it must not count as taken.
		: planFiling({ ...base, exists: (path) => path !== plan.path && taken(path), source: current, ext, text }).source));
	return {
		time: now.toISOString(),
		id: upload.id,
		date: upload.date,
		slot: upload.slot,
		mode: upload.mode,
		name: upload.name,
		filename: upload.filename,
		path: plan.path,
		setlist: setlist.path,
		matched: plan.matched,
		archived,
		lineBefore: plan.lineBefore,
		lineAfter: plan.lineAfter,
		summary: plan.summary
	};
}

/**
 * One pass over the inbox. For each waiting upload: download, file, log, then
 * republish its set and remove it from the inbox. The upload is removed only
 * after the site has the filed version, so the row never goes blank between.
 */
export async function runInboxPass(deps: InboxDeps): Promise<InboxPassResult> {
	const request = deps.request ?? obsidianInboxRequest;
	const host = deps.host.trim().replace(/\/+$/, "");
	const token = deps.token.trim();
	if (!/^https:\/\//i.test(host)) throw new Error("Publish host must use HTTPS.");
	if (!token) throw new Error("Publish token is missing.");
	const headers = { Authorization: `Bearer ${token}` };
	const result: InboxPassResult = { filed: [], waiting: [], republished: [], problems: [] };

	const listed = await request({ url: `${host}/api/inbox${deps.scan ? "?scan=1" : ""}`, method: "GET", headers });
	if (!ok(listed)) throw new Error(`Reading the upload inbox failed (${listed.status}).`);
	const raw = (listed.json as { items?: unknown } | undefined)?.items;
	const items = (Array.isArray(raw) ? raw : []).filter(isUpload).sort((a, b) => a.time.localeCompare(b.time) || a.id.localeCompare(b.id));

	/** Setlists to republish, each with the uploads that leave the inbox once it is out. */
	const touched = new Map<string, { setlist: TFile; ids: string[] }>();
	const touch = (setlist: TFile, id: string) => {
		const entry = touched.get(setlist.path) ?? { setlist, ids: [] };
		entry.ids.push(id);
		touched.set(setlist.path, entry);
	};

	for (const upload of items) {
		const setlist = setlistForDate(deps.app, deps.setlistsFolder, upload.date);
		if (deps.filed.has(upload.id)) {
			// Filed on an earlier pass that could not finish: only the hand-off is left.
			if (setlist) touch(setlist, upload.id);
			else await request({ url: `${host}/api/inbox/${upload.id}`, method: "DELETE", headers });
			continue;
		}
		if (!setlist) {
			result.waiting.push({ id: upload.id, reason: `No setlist note dated ${upload.date} in ${deps.setlistsFolder}.` });
			continue;
		}
		try {
			const file = await request({ url: `${host}/api/inbox/${upload.id}`, method: "GET", headers });
			if (!ok(file) || !file.arrayBuffer || file.arrayBuffer.byteLength === 0) {
				result.waiting.push({ id: upload.id, reason: `Downloading ${upload.filename} failed (${file.status}).` });
				continue;
			}
			const entry = await fileOne(deps, upload, setlist, file.arrayBuffer);
			deps.filed.add(upload.id);
			await deps.log(entry);
			result.filed.push(entry);
			touch(setlist, upload.id);
		} catch (err) {
			result.problems.push(`${upload.filename}: ${message(err)}`);
			result.waiting.push({ id: upload.id, reason: message(err) });
		}
	}

	for (const { setlist, ids } of touched.values()) {
		let published = false;
		try {
			await deps.republish(setlist);
			published = true;
			result.republished.push(setlist.path);
		} catch (err) {
			result.problems.push(`Republishing ${setlist.basename} failed: ${message(err)}`);
		}
		const tracker = deps.republishFailures;
		for (const id of ids) {
			if (!published && tracker) {
				// Keep the pending copy on the site and try again next pass, a few times.
				const failures = (tracker.get(id) ?? 0) + 1;
				if (failures < MAX_REPUBLISH_TRIES) {
					tracker.set(id, failures);
					result.waiting.push({ id, reason: "Filed. Waiting for the set to republish." });
					continue;
				}
			}
			tracker?.delete(id);
			const removed = await request({ url: `${host}/api/inbox/${id}`, method: "DELETE", headers });
			if (!ok(removed)) result.problems.push(`Removing upload ${id} from the inbox failed (${removed.status}).`);
		}
	}
	return result;
}

/** Read the ids already filed out of the log text (one JSON object per line). */
export function filedIdsFromLog(logText: string): Set<string> {
	const ids = new Set<string>();
	for (const line of logText.split(/\r?\n/)) {
		if (!line.trim()) continue;
		try {
			const id = (JSON.parse(line) as { id?: unknown }).id;
			if (typeof id === "string") ids.add(id);
		} catch {
			// A damaged line is skipped, not fatal.
		}
	}
	return ids;
}
