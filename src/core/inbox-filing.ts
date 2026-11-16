// Filing a staff upload: where the file goes in the vault and how the setlist
// line that points at it is rewritten. Pure (no Obsidian imports, no I/O):
// the Obsidian adapter in stage-web/inbox.ts does the reading and writing.
//
//   - Sermon @Preacher Name (17 min)
//     + "Sermon.pdf" from Pastor ->
//   - ![[Service Assets/2026-11-22 Sunday Service/2026-11-22 Sermon.pdf|Sermon]] @Pastor (17 min)
import { canonicalSlot } from "../../scripts/service-builder-core.mjs";
import { displayText, parseRunsheet, PLACEHOLDER_PERSON_RE } from "./runsheet";

export type InboxMode = "replace" | "before" | "after" | "append";

/** One waiting upload, as GET /api/inbox lists it. */
export interface InboxUpload {
	id: string;
	date: string;
	/** The row's title on the site when the file was dropped. */
	slot: string;
	/** The row's position among the list items of the setlist, 0-based. -1 for an added item. */
	slotIndex: number;
	song: boolean;
	/** 1-based position among the song rows, 0 when unknown. */
	songOrdinal: number;
	mode: InboxMode;
	category: string;
	name: string;
	filename: string;
	ext: string;
	bytes: number;
	time: string;
}

export interface FilingFolders {
	/** Per-service files live in a folder named like the setlist inside this one. */
	assets: string;
	songsChordPro: string;
	songsPdf: string;
	songsText: string;
}

export interface SetlistRow {
	/** 0-based line number in the note. */
	line: number;
	/** Position among the list items: the same number the site uses for the row. */
	index: number;
	indent: string;
	marker: string;
	/** Everything after the list marker. */
	body: string;
	/** What the row is called: "Sermon", "Song 2", or a linked song's title. */
	label: string;
	song: boolean;
}

export interface FilingPlan {
	/** False when no row could be matched with certainty: the file goes under "Needs a spot". */
	matched: boolean;
	kind: "script" | "song";
	/** Vault path the file is written to. */
	path: string;
	/** The setlist with its line rewritten or added. */
	source: string;
	/** The line as it was (null when a line was added). */
	lineBefore: string | null;
	lineAfter: string;
	/** A sentence for the log and the notice. */
	summary: string;
	/** The library file that already had this song's usual path. It is left exactly as it was. */
	beside: string | null;
}

const LIST_LINE_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const FIRST_LINK_RE = /!?\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/;
const SONG_LABEL_RE = /^song\s*(\d+)$/i;
const CHART_EXTENSION_RE = /\.(?:chordpro|cho|chopro|pro|crd)$/i;
export const NEEDS_A_SPOT = "Needs a spot";

function cleanFolder(folder: string): string {
	return folder.trim().replace(/^\/+|\/+$/g, "");
}

/** Case, spacing, punctuation, and a plural "s" never decide a match; known aliases mean their slot. */
export function slotMatchKey(label: string): string {
	const text = canonicalSlot(label) ?? label;
	return String(text).normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "").replace(/s$/, "");
}

/**
 * Is this list line a song row? "Song 2" placeholders, links to chord charts,
 * and links into the song library are. The site and the filing pass both use
 * this one rule, so "the second song row" means the same row to each.
 */
export function isSongLine(body: string, songsFolder = "Songs"): boolean {
	const head = rowHead(body).head;
	if (SONG_LABEL_RE.test(displayText(head).trim())) return true;
	const target = FIRST_LINK_RE.exec(head)?.[1].trim();
	if (!target) return false;
	if (CHART_EXTENSION_RE.test(target)) return true;
	const root = cleanFolder(songsFolder) || "Songs";
	const leaf = root.split("/").pop() as string;
	return target.startsWith(`${root}/`) || target.split("/").slice(0, -1).includes(leaf);
}

/** Split "Sermon @Preacher Name (17 min)" into what the row is and everything after it. */
function rowHead(body: string): { head: string; tail: string } {
	// A link's own text is never the cut: "Amazing Grace (2026-11-22).chordpro" has a space and "(2" in its path.
	const cut = body.replace(/\[\[[^\]]*\]\]/g, (link) => "_".repeat(link.length)).search(/\s+(?:@|\(\s*~?\s*\d)/);
	return cut < 0 ? { head: body.trim(), tail: "" } : { head: body.slice(0, cut).trim(), tail: body.slice(cut).trim() };
}

/** The list items of a setlist, in order, with what the filing pass needs to know about each. */
export function setlistRows(source: string, songsFolder = "Songs"): SetlistRow[] {
	const lines = source.split(/\r?\n/);
	return parseRunsheet(source).items.filter((item) => item.kind === "item").map((item, index) => {
		const match = LIST_LINE_RE.exec(lines[item.line]) as RegExpExecArray;
		const body = match[3];
		return {
			line: item.line,
			index,
			indent: match[1],
			marker: match[2],
			body,
			label: displayText(rowHead(body).head),
			song: isSongLine(body, songsFolder)
		};
	});
}

/**
 * The uploader's name as an "@" token the run sheet reads back as one person:
 * no periods, each word capitalized, two words at most.
 */
export function personToken(name: string): string {
	const words = name
		.normalize("NFKD")
		.replace(/[̀-ͯ]/g, "")
		.replace(/[^A-Za-z' -]/g, " ")
		.split(/\s+/)
		.map((word) => word.replace(/^['-]+|['-]+$/g, ""))
		.filter(Boolean)
		.slice(0, 2)
		.map((word) => word.charAt(0).toUpperCase() + word.slice(1));
	return words.join(" ") || "Staff";
}

/** A file or folder name the vault and a wikilink both accept. */
export function safeFileStem(text: string): string {
	return text
		.replace(/[\\/:*?"<>|#^[\]]/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/^\.+|\.+$/g, "")
		.slice(0, 80)
		.trim();
}

/** "2026-11-22 family_news.pdf" -> "family news". */
export function titleFromFilename(filename: string): string {
	const stem = filename.replace(/\.[^.]+$/, "");
	const text = stem.replace(/^\s*\d{4}-\d{2}-\d{2}\s*/, "").replace(/_+/g, " ").replace(/\s+/g, " ").trim();
	return safeFileStem(text) || safeFileStem(stem) || "New file";
}

/** A chart's own {title: ...}, when it has one. */
export function chartTitle(text: string | null | undefined): string | null {
	const match = /\{\s*(?:title|t)\s*:\s*([^}]+)\}/i.exec(text ?? "") ?? /^title\s*:\s*(.+)$/im.exec((text ?? "").slice(0, 600));
	const title = safeFileStem(match?.[1].replace(/^["']|["']$/g, "") ?? "");
	return title || null;
}

/** Where a replaced file is kept: an Archive folder beside it, stamped so nothing is ever overwritten. */
export function archivePath(path: string, now: Date): string {
	const slash = path.lastIndexOf("/");
	const folder = slash < 0 ? "" : path.slice(0, slash + 1);
	const name = path.slice(slash + 1);
	const dot = name.lastIndexOf(".");
	const stem = dot > 0 ? name.slice(0, dot) : name;
	const ext = dot > 0 ? name.slice(dot) : "";
	const pad = (value: number) => String(value).padStart(2, "0");
	const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
	return `${folder}Archive/${stem} ${stamp}${ext}`;
}

/**
 * Where a song file goes when its usual path is taken: beside the one already
 * there, with the service date in its name ("Amazing Grace (2026-11-22).chordpro").
 * The shared library chart is never replaced or moved, since other setlists link it.
 */
export function datedSiblingPath(path: string, date: string, exists: (path: string) => boolean): string {
	if (!exists(path)) return path;
	const slash = path.lastIndexOf("/");
	const folder = path.slice(0, slash + 1);
	const name = path.slice(slash + 1);
	const dot = name.lastIndexOf(".");
	const stem = dot > 0 ? name.slice(0, dot) : name;
	const ext = dot > 0 ? name.slice(dot) : "";
	for (let copy = 1; ; copy++) {
		const candidate = `${folder}${stem} (${date}${copy > 1 ? ` ${copy}` : ""})${ext}`;
		if (!exists(candidate)) return candidate;
	}
}

/** The row an upload belongs to, or null when that is not certain. */
export function matchRow(rows: SetlistRow[], upload: InboxUpload): SetlistRow | null {
	if (upload.mode === "append") return null;
	const numbered = SONG_LABEL_RE.exec(upload.slot.trim());
	if (upload.song || numbered) {
		// Songs go by position: "Song 2" is the second song row, whatever it is called by now.
		const ordinal = upload.songOrdinal > 0 ? upload.songOrdinal : numbered ? Number(numbered[1]) : 0;
		return ordinal > 0 ? rows.filter((row) => row.song)[ordinal - 1] ?? null : null;
	}
	const key = slotMatchKey(upload.slot);
	if (!key) return null;
	const named = rows.filter((row) => slotMatchKey(row.label) === key);
	if (named.length === 1) return named[0];
	// The same name twice (two readings, say): only the row at the very position it was dropped on counts.
	return named.find((row) => row.index === upload.slotIndex) ?? null;
}

export interface PlanFilingInput {
	/** The setlist note's text. */
	source: string;
	/** The setlist's file name without ".md", e.g. "2026-11-22 Sunday Service". */
	setlistBasename: string;
	upload: InboxUpload;
	folders: FilingFolders;
	/** The song library root, for telling song rows from spoken ones. */
	songsFolder?: string;
	/** The file's final extension, when a converter changed it (.md -> .chordpro). */
	ext?: string;
	/** The file's text, for charts: its own title wins over the file name. */
	text?: string | null;
	/** Is there already a file at this vault path? Song files never land on one. */
	exists?: (path: string) => boolean;
}

/** Decide where one upload is filed and what the setlist looks like afterwards. Reads and writes nothing. */
export function planFiling(input: PlanFilingInput): FilingPlan {
	const { upload } = input;
	const ext = (input.ext ?? upload.ext).toLowerCase().replace(/^\./, "");
	const folders = {
		assets: cleanFolder(input.folders.assets),
		songsChordPro: cleanFolder(input.folders.songsChordPro),
		songsPdf: cleanFolder(input.folders.songsPdf),
		songsText: cleanFolder(input.folders.songsText)
	};
	const eol = input.source.includes("\r\n") ? "\r\n" : "\n";
	const lines = input.source.split(/\r?\n/);
	const rows = setlistRows(input.source, input.songsFolder);
	const row = matchRow(rows, upload);
	const person = personToken(upload.name);
	const dateFolder = `${folders.assets}/${input.setlistBasename}`;
	const fileTitle = titleFromFilename(upload.filename);

	const scriptPath = (label: string) => {
		const stem = safeFileStem(label) || fileTitle;
		return `${dateFolder}/${stem.startsWith(upload.date) ? stem : `${upload.date} ${stem}`}.${ext}`;
	};
	const songPath = (title: string) =>
		ext === "pdf" ? `${folders.songsPdf}/${title}/${safeFileStem(upload.filename.replace(/\.[^.]+$/, "")) || title}.pdf`
			: ext === "md" ? `${folders.songsText}/${title}.md`
				: `${folders.songsChordPro}/${title}.${ext}`;
	const finish = (plan: Omit<FilingPlan, "source">, next: string[]): FilingPlan => ({ ...plan, source: next.join(eol) });

	// --- no certain row: keep the file with the service and ask a person to place it ---
	if (upload.mode !== "append" && !row) {
		const path = scriptPath(fileTitle);
		const lineAfter = `- ![[${path}|${fileTitle}]] @${person}`;
		const next = [...lines];
		while (next.length > 0 && next[next.length - 1].trim() === "") next.pop();
		const hasHeading = next.some((line) => new RegExp(`^#{1,6}\\s+${NEEDS_A_SPOT}\\s*$`, "i").test(line));
		if (!hasHeading) next.push("", `## ${NEEDS_A_SPOT}`, "");
		next.push(lineAfter, "");
		return finish({
			matched: false, kind: "script", path, lineBefore: null, lineAfter, beside: null,
			summary: `${upload.filename} from ${upload.name}: no certain match for "${upload.slot}", added under "${NEEDS_A_SPOT}".`
		}, next);
	}

	const song = upload.mode === "append" ? upload.category === "Song" : upload.song || Boolean(row?.song);
	const kind = song ? "song" : "script";
	const replacing = upload.mode === "replace" && row;
	// A filled row keeps its slot name; anything added is named after its file.
	const label = song ? chartTitle(input.text) ?? fileTitle
		: replacing ? canonicalSlot(row.label) ?? row.label
			: upload.mode === "append" && upload.category === "Sermon" ? "Sermon" : fileTitle;
	// A song with a title the library already has is saved beside that chart, never over it:
	// only this setlist's line points at the new file, and every other setlist keeps the old one.
	const usual = song ? songPath(safeFileStem(label) || fileTitle) : scriptPath(label);
	const path = song ? datedSiblingPath(usual, upload.date, input.exists ?? (() => false)) : usual;
	const beside = path === usual ? null : usual;
	const kept = beside ? ` ${usual.split("/").pop()} is already in the library, so this one was saved beside it as ${path.split("/").pop()}.` : "";
	const link = song ? `[[${path}|${label}]]` : `![[${path}|${label}]]`;

	if (replacing) {
		const { tail } = rowHead(row.body);
		let rest = tail;
		if (PLACEHOLDER_PERSON_RE.test(rest)) rest = rest.replace(PLACEHOLDER_PERSON_RE, `@${person}`);
		else if (!song && !rest.includes("@")) rest = `@${person}${rest ? ` ${rest}` : ""}`;
		const lineAfter = `${row.indent}${row.marker} ${link}${rest ? ` ${rest}` : ""}`;
		const next = [...lines];
		next[row.line] = lineAfter;
		return finish({
			matched: true, kind, path, beside, lineBefore: lines[row.line], lineAfter,
			summary: `${upload.filename} from ${upload.name}: filed on ${row.label}.${kept}`
		}, next);
	}

	const added = `${link} @${song ? "Band" : person}`;
	const next = [...lines];
	if (row) {
		const lineAfter = `${row.indent}${row.marker} ${added}`;
		next.splice(upload.mode === "before" ? row.line : row.line + 1, 0, lineAfter);
		return finish({
			matched: true, kind, path, beside, lineBefore: null, lineAfter,
			summary: `${upload.filename} from ${upload.name}: added ${upload.mode} ${row.label}.${kept}`
		}, next);
	}
	// An added item goes after the last row of the order, above anything waiting for a spot.
	const spot = lines.findIndex((line) => new RegExp(`^#{1,6}\\s+${NEEDS_A_SPOT}\\s*$`, "i").test(line));
	const last = [...rows].reverse().find((entry) => spot < 0 || entry.line < spot);
	const lineAfter = `${last?.indent ?? ""}${last?.marker ?? "-"} ${added}`;
	if (last) next.splice(last.line + 1, 0, lineAfter);
	else {
		while (next.length > 0 && next[next.length - 1].trim() === "") next.pop();
		next.push(...(next.length > 0 ? [""] : []), lineAfter, "");
	}
	return finish({
		matched: true, kind, path, beside, lineBefore: null, lineAfter,
		summary: `${upload.filename} from ${upload.name}: added at the end as ${upload.category || "an item"}.${kept}`
	}, next);
}
