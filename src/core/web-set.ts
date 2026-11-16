// Pure web-stage payload generation. Vault link resolution and network I/O
// stay in the Obsidian layer; this module turns resolved run-sheet entries
// into the JSON schema already consumed by web/public/index.html.
import { detectKey } from "./chordpro";
import { parseServiceDate } from "./ccli";
import { parseSections } from "./form";
import { splitFrontmatter } from "./frontmatter";
import { isSongLine } from "./inbox-filing";
import { displayText, formatClock, parseRunsheet, RunsheetItem } from "./runsheet";
import { prepareSongText } from "./share";

export type WebLinkedKind = "song" | "prose" | "pdf" | "image";

export interface WebLinkedInput {
	line: number;
	kind: WebLinkedKind;
	basename: string;
	alias?: string | null;
	raw?: string;
	targetKey?: string | null;
	assetName?: string;
}

export interface BuildWebSetInput {
	source: string;
	basename: string;
	linked: WebLinkedInput[];
	generatedAt?: string;
	/** The song library root, for marking which rows are song rows. Default "Songs". */
	songsFolder?: string;
}

export interface WebStageSet {
	schemaVersion: 2;
	service: { title: string; series: string; date: string; startLabel: string; footer: string };
	generatedAt: string;
	elements: Array<Record<string, unknown>>;
	/**
	 * Which elements are song rows, by position. Staff uploads name a song row
	 * by its place among these, and the filing pass counts them the same way.
	 */
	songRows: number[];
}

const DIRECTIVE_LINE_RE = /^\s*\{[^}]*\}\s*$/;
const CHORD_TOKEN_RE = /^\(?[A-G][#b]?[^\s[\]]*\)?$/;

function directive(source: string, name: string): string | null {
	const match = source.match(new RegExp(`\\{\\s*${name}\\s*:\\s*([^}]*)\\}`, "i"));
	const value = match?.[1].trim() ?? "";
	return value.length > 0 ? value : null;
}

function publishedColumns(source: string): number | null {
	const { meta } = splitFrontmatter(source);
	const value = directive(source, "columns") ?? directive(source, "col") ?? meta.columns;
	const columns = Number(value);
	return Number.isInteger(columns) && columns >= 1 && columns <= 3 ? columns : null;
}

function titleCase(text: string): string {
	return text
		.split(/([ -])/)
		.map((word) => (/^[A-Za-z]/.test(word) ? word.charAt(0).toUpperCase() + word.slice(1) : word))
		.join("");
}

function timing(item: RunsheetItem, sheet: ReturnType<typeof parseRunsheet>): Record<string, string> {
	const mins = item.seconds === null ? "" : item.seconds % 60 === 0 ? `${item.seconds / 60}m` : `${Math.floor(item.seconds / 60)}:${String(item.seconds % 60).padStart(2, "0")}`;
	return {
		time: formatClock(sheet, item.offsetSeconds),
		mins,
		host: item.people.map((person) => (person === "Band" ? "Worship Team" : person)).join(", ")
	};
}

function parseChordLine(line: string): string[][] {
	const parts = line.split(/(\[[^\]]*\])/);
	const segments: string[][] = [];
	let chord = "";
	let lyric = "";
	const push = () => {
		if (chord || lyric.length > 0) segments.push([chord, lyric]);
	};
	for (const part of parts) {
		if (part.startsWith("[") && part.endsWith("]")) {
			const token = part.slice(1, -1).trim();
			if (CHORD_TOKEN_RE.test(token)) {
				push();
				chord = token;
				lyric = "";
			} else {
				lyric += token + " ";
			}
		} else {
			lyric += part;
		}
	}
	push();
	return segments;
}

/**
 * A ChordPro chart as the web stage's song element (no time, length or host).
 * Shared by publishing and by the Worker, which shows a staff upload this way
 * while it waits for the plugin to file it.
 */
export function chordproSongElement(raw: string, options: { title?: string | null; targetKey?: string | null } = {}): Record<string, unknown> {
	const columns = publishedColumns(raw);
	const prepared = prepareSongText(raw, options.targetKey ?? null);
	const parsed = parseSections(prepared);
	const usablePreamble = parsed.preamble.filter((line) => line.trim() && !DIRECTIVE_LINE_RE.test(line));
	const bodies = parsed.sections.length > 0
		? parsed.sections.map((section) => ({
			label: titleCase(section.name) + (section.number ? ` ${section.number}` : ""),
			content: section.content
		}))
		: [{ label: "Song", content: usablePreamble.join("\n") }];
	const sections = bodies.map((section) => ({
		label: section.label,
		lines: section.content
			.split(/\r?\n/)
			.filter((line) => line.trim().length > 0 && !DIRECTIVE_LINE_RE.test(line))
			.map(parseChordLine)
	}));
	const key = detectKey(prepared);
	const ccli = directive(prepared, "ccli");
	const license = directive(prepared, "ccli_license");
	return {
		type: "song",
		kind: "Song",
		title: options.title || directive(prepared, "title") || "Song",
		artist: directive(prepared, "artist") ?? "",
		key: key?.tonic ?? "C",
		tempo: [directive(prepared, "time"), directive(prepared, "tempo")].filter(Boolean).join(" · "),
		rights: ccli ? `CCLI Song #${ccli}${license ? ` · CCLI License #${license}` : ""}` : "Public Domain",
		sections,
		...(columns ? { columns } : {})
	};
}

function songElement(input: WebLinkedInput, item: RunsheetItem, sheet: ReturnType<typeof parseRunsheet>): Record<string, unknown> {
	const raw = input.raw ?? "";
	const title = input.alias ?? directive(prepareSongText(raw, input.targetKey ?? null), "title") ?? input.basename;
	return { ...chordproSongElement(raw, { title, targetKey: input.targetKey }), ...timing(item, sheet) };
}

function proseElement(input: WebLinkedInput, item: RunsheetItem, sheet: ReturnType<typeof parseRunsheet>): Record<string, unknown> {
	const raw = input.raw ?? "";
	const markdown = splitFrontmatter(raw).body.trim();
	const columns = publishedColumns(raw);
	return { type: "prose", kind: "Liturgy", title: input.alias ?? input.basename, markdown, ...(columns ? { columns } : {}), ...timing(item, sheet) };
}

/** Build the complete payload for one resolved run sheet. */
export function buildWebStageSet(input: BuildWebSetInput): WebStageSet {
	const { meta } = splitFrontmatter(input.source);
	const date = parseServiceDate(meta.date, input.basename);
	if (!date) throw new Error("The service needs a date property or an ISO date in its filename.");
	const sheet = parseRunsheet(input.source);
	const linkedByLine = new Map(input.linked.map((entry) => [entry.line, entry]));
	const lines = input.source.split(/\r?\n/);
	const items = sheet.items.filter((item) => item.kind === "item");
	const songRows = items
		.map((item, index) => (isSongLine((lines[item.line] ?? "").replace(/^\s*(?:[-*+]|\d+[.)])\s+/, ""), input.songsFolder) ? index : -1))
		.filter((index) => index >= 0);
	const elements = items.map((item) => {
		const linked = linkedByLine.get(item.line);
		if (!linked) {
			const title = displayText(item.text);
			return { type: "card", kind: title.split(/\s+/)[0] || "Item", title, note: "", ...timing(item, sheet) };
		}
		if (linked.kind === "song") return songElement(linked, item, sheet);
		if (linked.kind === "prose") return proseElement(linked, item, sheet);
		return {
			type: linked.kind,
			kind: linked.kind === "pdf" ? "PDF" : "Image",
			title: linked.alias ?? linked.basename,
			src: `assets/${linked.assetName ?? linked.basename}`,
			...timing(item, sheet)
		};
	});
	return {
		schemaVersion: 2,
		service: {
			title: meta.title ?? input.basename,
			series: meta.series ?? "",
			date,
			startLabel: meta.start ?? "",
			footer: meta.footer ?? ""
		},
		generatedAt: input.generatedAt ?? new Date().toISOString(),
		elements,
		songRows
	};
}
