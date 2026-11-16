// Which setlist notes fall inside the publishing window. Pure: no Obsidian
// imports, dates are plain YYYY-MM-DD strings so there is no time-zone math.

export interface SetlistNoteRef {
	path: string;
	/** File name without the extension, e.g. "2026-11-22 Sunday Service". */
	basename: string;
}

export interface DatedSetlist extends SetlistNoteRef {
	date: string;
	/** What follows the date in the name, e.g. "Sunday Service". */
	label: string;
}

export interface UpcomingSelection {
	/** One note per date, oldest first. */
	selected: DatedSetlist[];
	/** Notes inside the window that lost to another note on the same date. */
	skipped: Array<DatedSetlist & { keptPath: string }>;
}

/** The service types the plugin creates. Order is the tie-break when two notes share a date. */
export const SERVICE_TYPES = ["Sunday Service", "Prayer and Practice", "Special Service"] as const;
export type ServiceType = (typeof SERVICE_TYPES)[number];

const DATED_NAME_RE = /^(\d{4})-(\d{2})-(\d{2})(?:\s+(.*))?$/;

/** YYYY-MM-DD for a Date, read in the machine's own time zone. */
export function localISODate(date: Date): string {
	const pad = (value: number) => String(value).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Shift an ISO date by whole days. Works in UTC so daylight saving never skips a day. */
export function addDays(iso: string, days: number): string {
	const match = DATED_NAME_RE.exec(iso);
	if (!match) throw new Error(`Not an ISO date: ${iso}`);
	const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days));
	return date.toISOString().slice(0, 10);
}

/** True for a real calendar date written YYYY-MM-DD. */
export function isISODate(value: string): boolean {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (!match) return false;
	const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
	return date.toISOString().slice(0, 10) === value;
}

/** Split "2026-11-22 Sunday Service" into its date and label; null when the name has no leading date. */
export function parseDatedName(basename: string): { date: string; label: string } | null {
	const match = DATED_NAME_RE.exec(basename.trim());
	if (!match) return null;
	const date = `${match[1]}-${match[2]}-${match[3]}`;
	return isISODate(date) ? { date, label: (match[4] ?? "").trim() } : null;
}

/** Lower sorts first: the three service types, then the older "Service" name, then anything else by length. */
function nameRank(label: string): number {
	const known = [...SERVICE_TYPES, "Service"].findIndex((type) => type.toLowerCase() === label.toLowerCase());
	return known >= 0 ? known : 100 + label.length;
}

/**
 * Setlist notes dated from `daysBack` days ago to `daysAhead` days ahead.
 * The web stage holds one set per date, so when two notes share a date the
 * standard service name wins and the other is reported, never silently lost.
 */
export function selectUpcomingSetlists(notes: SetlistNoteRef[], today: string, daysBack: number, daysAhead: number): UpcomingSelection {
	const from = addDays(today, -Math.max(0, Math.floor(daysBack)));
	const to = addDays(today, Math.max(0, Math.floor(daysAhead)));
	const byDate = new Map<string, DatedSetlist[]>();
	for (const note of notes) {
		const parsed = parseDatedName(note.basename);
		if (!parsed || parsed.date < from || parsed.date > to) continue;
		const list = byDate.get(parsed.date) ?? [];
		list.push({ ...note, ...parsed });
		byDate.set(parsed.date, list);
	}
	const selected: DatedSetlist[] = [];
	const skipped: UpcomingSelection["skipped"] = [];
	for (const date of [...byDate.keys()].sort()) {
		const ranked = byDate.get(date)!.sort((a, b) => nameRank(a.label) - nameRank(b.label) || a.basename.localeCompare(b.basename));
		selected.push(ranked[0]);
		for (const other of ranked.slice(1)) skipped.push({ ...other, keptPath: ranked[0].path });
	}
	return { selected, skipped };
}
