// Stage-ready song text for print notes and team share exports (v0.4.0).
// One resolver: frontmatter properties become directives, the form/roadmap
// expands into performance order, and the chart transposes into the setlist's
// performance key. What the band reads on paper matches what the setlist
// plays. No Obsidian imports.
import { detectKey, semitonesBetween, transposeSource } from "./chordpro";
import { applyFrontmatter } from "./frontmatter";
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

// --- print note (Setlist: create print note) -------------------------------

/** One song as it appears in a print note. */
export interface PrintSongEntry {
	/** Heading text: the song's title (usually the file basename). */
	title: string;
	/** Performance key shown in the heading ("G", "F#m"), or null. */
	keyLabel: string | null;
	/** Prepared ChordPro text for the block (prepareSongText output). */
	text: string;
}

function escapeHtmlText(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

/**
 * Heading that opens one song's page. Emitted as raw HTML, not a "##" line, so
 * it can carry the page-break class. An HTML block is self-contained (it ends
 * at the blank line), so it renders even though Obsidian wraps each block in
 * its own section: a <div> wrapper around the chart would be split off and end
 * up empty, which is why the break lives on the heading itself.
 */
export function printSongHeading(entry: PrintSongEntry, startsPage: boolean): string {
	const key = entry.keyLabel ? ` (${escapeHtmlText(entry.keyLabel)})` : "";
	const cls = startsPage ? "sb-print-song sb-print-song-page" : "sb-print-song";
	return `<h2 class="${cls}">${escapeHtmlText(entry.title)}${key}</h2>`;
}

/**
 * Drop the {title: ...} directive from prepared song text. The print note's
 * heading already names the song and carries the key, so the chart's own
 * h1 would print the title a second time; subtitle and artist stay.
 */
export function stripTitleDirective(text: string): string {
	return text
		.split(/\r?\n/)
		.filter((line) => !/^\s*\{\s*title\s*:/i.test(line))
		.join("\n")
		.replace(/^\s*\n/, "");
}

/**
 * Markdown lines for one song: heading, blank line (which closes the HTML
 * block), then the fenced ChordPro block. startsPage adds the class that
 * breaks to a new sheet in print; the first song follows the note's intro.
 */
export function printSongLines(entry: PrintSongEntry, startsPage: boolean): string[] {
	return ["", printSongHeading(entry, startsPage), "", "```chordpro", stripTitleDirective(entry.text).trimEnd(), "```"];
}
