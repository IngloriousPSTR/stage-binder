// Stage-ready song text for print notes and team share exports (v0.4.0).
// One resolver: frontmatter properties become directives, the form/roadmap
// expands into performance order, and the chart transposes into the setlist's
// performance key. What the band reads on paper matches what the setlist
// plays. No Obsidian imports.
import { detectKey, semitonesBetween, transposeSource } from "./chordpro";
import { applyFrontmatter, splitFrontmatter } from "./frontmatter";
import { expandForm } from "./form";

/**
 * Resolve a raw .md/.chordpro source into a self-contained ChordPro text:
 * directives up top, sections in form order, chords in targetKey (a tonic
 * like "G"; null keeps the song's own key).
 */
export function prepareSongText(raw: string, targetKey: string | null = null): string {
	const resolved = applyFrontmatter(raw);
	let text = expandForm(resolved);
	if (targetKey) {
		const key = detectKey(text);
		if (key) {
			const semitones = semitonesBetween(key.tonic, targetKey);
			if (semitones !== 0) text = transposeSource(text, semitones, key);
		}
	}
	return text.replace(/\s+$/, "") + "\n";
}

/**
 * File name for one exported song: "03 Amazing Grace (G).chordpro".
 * The order prefix keeps any file browser showing the set in set order.
 */
export function shareFileName(index: number, title: string, keyLabel: string | null): string {
	const safe = title.replace(/[\\/:#^[\]|?*]/g, "").trim() || "Untitled song";
	const num = String(index + 1).padStart(2, "0");
	return `${num} ${safe}${keyLabel ? ` (${keyLabel})` : ""}.chordpro`;
}

// --- print notes --------------------------------------------------------------

/**
 * Class a generated print note carries in its `cssclasses` property. Obsidian
 * puts it on the rendered note, in reading view and in Export to PDF, so the
 * stylesheet and the code block renderer can tell a print note from any other
 * note with a chordpro block. Older plugin versions ignore the property.
 */
export const PRINT_NOTE_CLASS = "sb-print-note";

/** Class on the how-to line of a print note: read on screen, left off paper. */
const PRINT_HELP_CLASS = "sb-print-help";

const PAGE_BREAK_HTML = '<div class="sb-page-break"></div>';

/** One song on paper, or a line explaining why it is missing. */
export type PrintNoteItem = { song: string } | { problem: string };

/**
 * Markdown for a print note: each song as a rendered chordpro block. The first
 * song follows the heading; every later one starts on a new page. sourcePath is
 * the setlist or song the note is made from; it goes into the stamp that
 * isUnchangedPrintNote checks. Without a title there is no heading.
 */
export function buildPrintNote(sourcePath: string, title: string | null, intro: string, items: PrintNoteItem[]): string {
	const lines = title === null ? [] : ["", `# ${title}`];
	// Hidden on paper. A block of its own leaves no gap there, but a link only
	// works on screen when the line is a normal paragraph.
	const tag = intro.includes("[[") ? "span" : "div";
	lines.push("", `<${tag} class="${PRINT_HELP_CLASS}">${intro}</${tag}>`);
	let songs = 0;
	for (const item of items) {
		if ("problem" in item) {
			lines.push("", `> ${item.problem}`);
			continue;
		}
		lines.push("", "---");
		if (songs > 0) lines.push("", PAGE_BREAK_HTML);
		// Longer than any fence in the song, so no line of it can close the block.
		const runs = (item.song.match(/`{3,}/g) ?? []).map((run) => run.length + 1);
		const fence = "`".repeat(Math.max(3, ...runs));
		lines.push("", `${fence}chordpro`, item.song.trimEnd(), fence);
		songs++;
	}
	const body = lines.join("\n") + "\n";
	return `${STAMP_HEAD}${printStamp(sourcePath, body)}\n---\n${body}`;
}

/** The one next step, at the top of every print note. On screen only. */
const READY = "Ready to export. Open this note's menu and choose Export to PDF.";

/** The how-to line of a setlist's print note. It links back to the setlist. */
function setlistIntro(setlist: string): string {
	return `<strong>${READY}</strong> <small>Generated from [[${setlist}]] by Stage Binder. Changed the set? Run "Setlist: create print note" again.</small>`;
}

// Names no file: a link would make the note look like a setlist.
const SONG_INTRO = `<strong>${READY}</strong>`;

export function buildSetlistPrintNote(sourcePath: string, setlist: string, items: PrintNoteItem[]): string {
	return buildPrintNote(sourcePath, setlist, setlistIntro(setlist), items);
}

/** One song's print note. The chart shows its own title; only an untitled one needs a heading. */
export function buildSongPrintNote(sourcePath: string, name: string, song: string): string {
	const titled = /\{\s*(?:title|t)\s*:\s*[^}\s]/i.test(song);
	return buildPrintNote(sourcePath, titled ? null : name, SONG_INTRO, [{ song }]);
}

const PRINT_INTRO_RE = /Generated (?:from \[\[([^\]]+)\]\] by Stage Binder\.|by Stage Binder from the chart Preview\.)/;
const PRINT_HELP_RE = new RegExp(`^<(?:span|div) class="${PRINT_HELP_CLASS}">`);

/**
 * Whether a file's full text is a generated print note, edited or not. Notes
 * from 1.0.2 and earlier have no properties, so the how-to line at the top
 * counts too. A user's own note that only quotes one does not.
 */
export function isPrintNoteText(text: string): boolean {
	const { meta, body } = splitFrontmatter(text);
	if ("stage-binder-print" in meta) return true;
	const top = body.split(/\r?\n/).filter((line) => line.trim().length > 0 && !line.startsWith("# "))[0] ?? "";
	return PRINT_HELP_RE.test(top) || PRINT_INTRO_RE.exec(top)?.index === 0;
}

/** Name of the setlist a print note was made from, or null for a song's. */
export function printNoteSetlist(text: string): string | null {
	return PRINT_INTRO_RE.exec(text)?.[1] ?? null;
}

/** The source name behind "Sunday - Print", "Sunday - Print 2" or "Sunday - Print - Print". */
export function printNoteSourceName(basename: string): string {
	return basename.replace(/(?: - Print(?: \d+)?)+$/, "") || basename;
}

const STAMP_HEAD = `---\ncssclasses:\n  - ${PRINT_NOTE_CLASS}\nstage-binder-print: `;

/** Fingerprint of a print note's source and text (32-bit FNV-1a). */
function printStamp(sourcePath: string, body: string): string {
	let hash = 0x811c9dc5;
	for (const char of `${sourcePath}\n${body.trimEnd()}`) {
		hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193);
	}
	// The prefix keeps an all-digit stamp from being read as a YAML number.
	return "v1-" + (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * Whether a file's full text is a print note made from sourcePath that nobody
 * has edited since: the only kind a new print note may replace. A note that
 * mentions or uses the print note class, has an edit of any size, comes from
 * another setlist or song, or predates the stamp (1.0.2) is not one.
 */
export function isUnchangedPrintNote(text: string, sourcePath: string): boolean {
	const normal = text.replace(/\r\n/g, "\n");
	if (!normal.startsWith(STAMP_HEAD)) return false;
	const match = /^(v1-[0-9a-f]{8})\n---\n([\s\S]*)$/.exec(normal.slice(STAMP_HEAD.length));
	return match !== null && match[1] === printStamp(sourcePath, match[2]);
}

// --- capo shapes on paper -------------------------------------------------------

const SHAPE_CHORDS_RE = /\{\s*x_stage_binder_shapes\s*\}/i;

/**
 * Mark song text whose chords are capo shapes, not sounding chords. A custom
 * ChordPro directive ("x_"), so other renderers ignore it.
 */
export function markShapeChords(text: string): string {
	return "{x_stage_binder_shapes}\n" + text;
}

export function hasShapeChords(text: string): boolean {
	return SHAPE_CHORDS_RE.test(text);
}

/** Whether a note's frontmatter marks it as a generated print note. */
export function isPrintNote(frontmatter: Record<string, unknown> | null | undefined): boolean {
	const value = frontmatter?.cssclasses;
	const classes: unknown[] = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[\s,]+/) : [];
	return classes.includes(PRINT_NOTE_CLASS);
}
