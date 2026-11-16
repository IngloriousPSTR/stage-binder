// Core tests for multiple sets and the weekly template. Bundled and run by
// scripts/run-tests.mjs next to core.test.ts; no Obsidian involved.
import { test } from "node:test";
import assert from "node:assert/strict";

import { addDays, isISODate, localISODate, parseDatedName, selectUpcomingSetlists } from "../src/core/upcoming";

const note = (basename: string, folder = "Setlists") => ({ path: `${folder}/${basename}.md`, basename });

test("dated names split into a date and a label, and impossible dates are refused", () => {
	assert.deepEqual(parseDatedName("2026-11-22 Sunday Service"), { date: "2026-11-22", label: "Sunday Service" });
	assert.deepEqual(parseDatedName("2026-11-22"), { date: "2026-11-22", label: "" });
	assert.equal(parseDatedName("Standard Sunday Order of Service"), null);
	assert.equal(parseDatedName("2026-13-40 Sunday Service"), null);
	assert.equal(parseDatedName("2026-11-22Sunday"), null);
	assert.equal(isISODate("2026-02-29"), false);
	assert.equal(isISODate("2028-02-29"), true);
});

test("day arithmetic crosses months, years, and daylight saving without drifting", () => {
	assert.equal(addDays("2026-11-15", -14), "2026-11-01"); // the fall-back night is inside this span
	assert.equal(addDays("2026-11-15", 35), "2026-12-20");
	assert.equal(addDays("2026-12-28", 7), "2027-01-04");
	assert.equal(addDays("2026-03-07", 1), "2026-03-08");
	assert.equal(addDays("2026-03-08", 1), "2026-03-09");
	assert.equal(localISODate(new Date(2026, 10, 5, 23, 59)), "2026-11-05");
});

test("upcoming setlists are the dated notes from 14 days back to 35 days ahead", () => {
	const notes = [
		note("2026-10-31 Sunday Service"),          // 15 days back: out
		note("2026-11-01 Sunday Service"),          // 14 days back: in
		note("2026-11-15 Sunday Service"),          // today
		note("2026-11-18 Prayer and Practice"),
		note("2026-12-20 Sunday Service"),          // 35 days ahead: in
		note("2026-12-21 Special Service"),         // 36 days ahead: out
		note("Standard Sunday Order of Service Without Links"),
		note("Order of Service Template")
	];
	const { selected, skipped } = selectUpcomingSetlists(notes, "2026-11-15", 14, 35);
	assert.deepEqual(selected.map((entry) => entry.date), ["2026-11-01", "2026-11-15", "2026-11-18", "2026-12-20"]);
	assert.equal(selected[2].label, "Prayer and Practice");
	assert.deepEqual(skipped, []);
	assert.deepEqual(selectUpcomingSetlists(notes, "2026-11-15", 0, 0).selected.map((entry) => entry.date), ["2026-11-15"]);
});

test("two notes on one date publish one set: the standard service name wins and the other is reported", () => {
	const { selected, skipped } = selectUpcomingSetlists([
		note("2026-11-18 Prayer and Practice Handout"),
		note("2026-11-18 Prayer and Practice"),
		note("2026-11-22 Service"),
		note("2026-11-22 Sunday Service"),
		note("2026-11-25 Thanksgiving Eve Run Sheet")
	], "2026-11-15", 14, 35);
	assert.deepEqual(selected.map((entry) => entry.basename), [
		"2026-11-18 Prayer and Practice",
		"2026-11-22 Sunday Service",
		"2026-11-25 Thanksgiving Eve Run Sheet"
	]);
	assert.deepEqual(skipped.map((entry) => [entry.basename, entry.keptPath]), [
		["2026-11-18 Prayer and Practice Handout", "Setlists/2026-11-18 Prayer and Practice.md"],
		["2026-11-22 Service", "Setlists/2026-11-22 Sunday Service.md"]
	]);
});

// --- Weekly template -----------------------------------------------------------
import { defaultServiceDate, nextSundays, SERVICE_TEMPLATE_DEFAULTS, serviceFolders, sundaysToCreate } from "../src/core/service-template";
import { buildServiceFromTemplate } from "../scripts/service-builder-core.mjs";
import { buildWebStageSet } from "../src/core/web-set";
import { parseRunsheet } from "../src/core/runsheet";

test("the next Sundays start today when today is a Sunday", () => {
	assert.deepEqual(nextSundays("2026-11-15", 2), ["2026-11-15", "2026-11-22"]); // a Sunday
	assert.deepEqual(nextSundays("2026-11-16", 2), ["2026-11-22", "2026-11-29"]); // Monday
	assert.deepEqual(nextSundays("2026-11-21", 3), ["2026-11-22", "2026-11-29", "2026-12-06"]); // Saturday
	assert.deepEqual(nextSundays("2026-12-28", 2), ["2027-01-03", "2027-01-10"]);
	assert.deepEqual(nextSundays("2026-11-15", 0), []);
	assert.equal(defaultServiceDate("2026-11-17", "Sunday Service"), "2026-11-22");
	assert.equal(defaultServiceDate("2026-11-17", "Prayer and Practice"), "2026-11-17");
});

test("only Sundays without a Sunday setlist are created; other notes on that date do not count", () => {
	const existing = [
		"2026-11-15 Sunday Service",
		"2026-11-22 Service",                 // the older name still covers its Sunday
		"2026-11-29 Prayer and Practice",     // a different service on a Sunday date
		"2026-12-06 Sunday Service Handout",
		"Standard Order"
	];
	assert.deepEqual(sundaysToCreate("2026-11-15", 4, existing), ["2026-11-29", "2026-12-06"]);
	assert.deepEqual(sundaysToCreate("2026-11-15", 2, existing), []);
});

test("service folders default to Service Assets beside the setlists folder and the note inside it", () => {
	assert.deepEqual(serviceFolders("Spheres/ST/Collections/Setlists/", SERVICE_TEMPLATE_DEFAULTS), {
		setlists: "Spheres/ST/Collections/Setlists",
		assets: "Spheres/ST/Collections/Service Assets",
		templateNote: "Spheres/ST/Collections/Setlists/Standard Order of Service.md"
	});
	assert.deepEqual(serviceFolders("", { ...SERVICE_TEMPLATE_DEFAULTS, serviceTemplateNote: "" }), {
		setlists: "Setlists",
		assets: "Service Assets",
		templateNote: "Setlists/Standard Order of Service.md"
	});
	assert.deepEqual(serviceFolders("Setlists", { ...SERVICE_TEMPLATE_DEFAULTS, serviceAssetsFolder: "/Church/Files/", serviceTemplateNote: "Templates/Order.md" }), {
		setlists: "Setlists",
		assets: "Church/Files",
		templateNote: "Templates/Order.md"
	});
	assert.equal(SERVICE_TEMPLATE_DEFAULTS.autoCreateSundays, false);
	assert.equal(SERVICE_TEMPLATE_DEFAULTS.autoCreateSundayCount, 2);
});

test("a setlist fresh from the template is a valid run sheet and publishes as it stands", () => {
	const plan = buildServiceFromTemplate({
		date: "2026-11-22", type: "Sunday Service", templateText: null, setlistsFolder: "Setlists", assetsFolder: "Service Assets"
	});
	const sheet = parseRunsheet(plan.serviceText);
	const items = sheet.items.filter((item) => item.kind === "item");
	assert.equal(items.length, 14);
	assert.equal(sheet.totalSeconds, (3 + 3 + 3 + 17 + 15 + 3 + 10 + 3 + 3 + 3 + 5 + 5 + 2 + 2) * 60);
	assert.ok(items.every((item) => item.seconds !== null && item.people.length === 1));

	const set = buildWebStageSet({ source: plan.serviceText, basename: plan.title, linked: [], generatedAt: "fixed" });
	assert.equal(set.service.date, "2026-11-22");
	assert.equal(set.service.title, "2026-11-22 Sunday Service");
	assert.equal(set.service.startLabel, "10:00 AM");
	assert.deepEqual(set.elements.map((element) => element.title), [
		"Gathering Music", "Welcome", "Song 1", "Sermon", "Discussion", "Song 2", "Communion",
		"Song 3", "Song 4", "Song 5", "Kids Questions", "Family News", "Benediction", "Doxology"
	]);
	assert.equal(set.elements[3].time, "10:09 AM");
});

// --- Staff uploads: placeholders, matching, filing paths, line rewrite ---------------
import {
	archivePath,
	datedSiblingPath,
	chartTitle,
	InboxUpload,
	isSongLine,
	matchRow,
	personToken,
	planFiling,
	setlistRows,
	slotMatchKey
} from "../src/core/inbox-filing";
import { isPlaceholderPerson } from "../src/core/runsheet";

const COLLECTIONS = "Spheres/ST/Collections";
const FOLDERS = {
	assets: `${COLLECTIONS}/Service Assets`,
	songsChordPro: `${COLLECTIONS}/Songs/ChordPro`,
	songsPdf: `${COLLECTIONS}/Songs/PDF`,
	songsText: `${COLLECTIONS}/Songs/Text`
};
const SETLIST = [
	"---",
	"title: 2026-11-22 Sunday Service",
	"date: 2026-11-22",
	"start: 10:00 AM",
	"---",
	"",
	"## Service",
	"",
	"- Gathering Music @Band (3 min)",
	`- ![[${COLLECTIONS}/Service Assets/Welcome Script.md|Welcome]] @Name (3 min)`,
	"- Song 1 @Song Leader Name (3 min)",
	"- Sermon @Preacher Name (17 min)",
	`- [[${COLLECTIONS}/Songs/ChordPro/Be Thou My Vision.chordpro|Be Thou My Vision]] in D @Band (3 min)`,
	"- Communion @Pastor Name (10 min)",
	"  - Song 3 @Band (3 min)",
	"- Kids Questions @Pastor Name (5 min)",
	"- Family News @Volunteer Name (5 min)",
	"- Benediction @Preacher (2 min)",
	""
].join("\n");

const sent = (extra: Partial<InboxUpload> = {}): InboxUpload => ({
	id: "aaaaaaaaaaaa", date: "2026-11-22", slot: "Sermon", slotIndex: 3, song: false, songOrdinal: 0, mode: "replace",
	category: "", name: "Pastor", filename: "Sermon draft.pdf", ext: "pdf", bytes: 10, time: "2026-11-15T20:00:00.000Z", ...extra
});
const plan = (upload: InboxUpload, extra: Record<string, unknown> = {}, source = SETLIST) =>
	planFiling({ source, setlistBasename: "2026-11-22 Sunday Service", upload, folders: FOLDERS, songsFolder: `${COLLECTIONS}/Songs`, ...extra });

test("a name placeholder of any length is one person and never leaks into the title", () => {
	const sheet = parseRunsheet([
		"- Welcome @Name (3 min)",
		"- Sermon @Preacher Name (17 min)",
		"- Song 1 @Song Leader Name (3 min)",
		"- Family News @Volunteer Name (5 min)",
		"- Communion @Pastor Name (10 min)",
		"- Doxology @Song Leader (2 min)",
		"- Song 2 @Band (3 min)",
		"- Benediction @Mary Smith (2 min)",
		"- Naming the day @Named (1 min)"
	].join("\n"));
	assert.deepEqual(sheet.items.map((item) => [item.text, item.people]), [
		["Welcome", ["Name"]],
		["Sermon", ["Preacher Name"]],
		["Song 1", ["Song Leader Name"]],
		["Family News", ["Volunteer Name"]],
		["Communion", ["Pastor Name"]],
		["Doxology", ["Song Leader"]],
		["Song 2", ["Band"]],
		["Benediction", ["Mary Smith"]],
		["Naming the day", ["Named"]]
	]);
	for (const blank of ["Name", "Preacher Name", "Song Leader Name"]) assert.equal(isPlaceholderPerson(blank), true, blank);
	for (const real of ["Band", "Song Leader", "Mary Smith", "Named"]) assert.equal(isPlaceholderPerson(real), false, real);
});

test("song rows are numbered placeholders, chart links, and links into the song library", () => {
	const rows = setlistRows(SETLIST, `${COLLECTIONS}/Songs`);
	assert.deepEqual(rows.map((row) => [row.index, row.label, row.song]), [
		[0, "Gathering Music", false], [1, "Welcome", false], [2, "Song 1", true], [3, "Sermon", false],
		[4, "Be Thou My Vision in D", true], [5, "Communion", false], [6, "Song 3", true],
		[7, "Kids Questions", false], [8, "Family News", false], [9, "Benediction", false]
	]);
	assert.equal(rows[6].indent, "  ");
	assert.equal(isSongLine("[[Songs/PDF/Doxology/Doxology lead.pdf|Doxology]] @Band"), true);
	assert.equal(isSongLine("[[Amazing Grace.chordpro]] in G (5 min)"), true);
	assert.equal(isSongLine("![[Service Assets/2026-11-22 Sunday Service/2026-11-22 Sermon.pdf|Sermon]] @Pastor"), false);
	assert.equal(isSongLine("Songs of praise reading @Reader"), false);

	// The published set carries the same answer, so the site counts song rows the way the filing pass does.
	const set = buildWebStageSet({ source: SETLIST, basename: "2026-11-22 Sunday Service", linked: [], songsFolder: `${COLLECTIONS}/Songs` });
	assert.deepEqual(set.songRows, [2, 4, 6]);
});

test("spoken slots match by name whatever the spelling; songs match by position", () => {
	const rows = setlistRows(SETLIST, `${COLLECTIONS}/Songs`);
	const label = (upload: InboxUpload) => matchRow(rows, upload)?.label ?? null;
	assert.equal(slotMatchKey("Kids Question"), slotMatchKey("  kids   QUESTIONS "));
	assert.equal(label(sent()), "Sermon");
	assert.equal(label(sent({ slot: "sermons", slotIndex: 0 })), "Sermon");
	assert.equal(label(sent({ slot: "Homily" })), "Sermon"); // a known alias
	assert.equal(label(sent({ slot: "Kids Question" })), "Kids Questions");
	assert.equal(label(sent({ slot: "family  news" })), "Family News");
	assert.equal(label(sent({ slot: "Offering" })), null);
	assert.equal(label(sent({ slot: "" })), null);

	assert.equal(label(sent({ slot: "Song 1", song: true, songOrdinal: 1 })), "Song 1");
	assert.equal(label(sent({ slot: "Be Thou My Vision", song: true, songOrdinal: 2 })), "Be Thou My Vision in D");
	assert.equal(label(sent({ slot: "Song 3" })), "Song 3"); // "Song N" is enough on its own
	assert.equal(label(sent({ slot: "Some Hymn", song: true, songOrdinal: 4 })), null);
	assert.equal(label(sent({ slot: "Some Hymn", song: true })), null);

	// The same slot name twice: only the row it was dropped on is certain.
	const twice = setlistRows("- Reading @Reader\n- Sermon @Preacher Name\n- Reading @Reader");
	assert.equal(matchRow(twice, sent({ slot: "Reading", slotIndex: 2 }))?.line, 2);
	assert.equal(matchRow(twice, sent({ slot: "Reading", slotIndex: 1 })), null);
});

test("a script fills its row: embed with the slot label, the uploader for the placeholder, the duration kept", () => {
	const filed = plan(sent());
	assert.equal(filed.matched, true);
	assert.equal(filed.kind, "script");
	assert.equal(filed.path, `${COLLECTIONS}/Service Assets/2026-11-22 Sunday Service/2026-11-22 Sermon.pdf`);
	assert.equal(filed.lineBefore, "- Sermon @Preacher Name (17 min)");
	assert.equal(filed.lineAfter, `- ![[${COLLECTIONS}/Service Assets/2026-11-22 Sunday Service/2026-11-22 Sermon.pdf|Sermon]] @Pastor (17 min)`);
	assert.deepEqual(filed.source.split("\n").filter((line, index) => line !== SETLIST.split("\n")[index]), [filed.lineAfter]);

	// A row that already links the weekly script gets this week's own file; a bare "@Name" is a placeholder too.
	const welcome = plan(sent({ slot: "Welcome", slotIndex: 1, name: "host", filename: "welcome.md", ext: "md" }));
	assert.equal(welcome.lineAfter, `- ![[${COLLECTIONS}/Service Assets/2026-11-22 Sunday Service/2026-11-22 Welcome.md|Welcome]] @Host (3 min)`);
	// A real name stays. An old spelling of the slot is filed under the standard name.
	const benediction = plan(sent({ slot: "Benediction", name: "Pastor" }));
	assert.match(benediction.lineAfter, /2026-11-22 Benediction\.pdf\|Benediction\]\] @Preacher \(2 min\)$/);
	const kids = plan(sent({ slot: "Kids Questions" }), {}, "- Kids Question (5 min)");
	assert.equal(kids.lineAfter, `- ![[${COLLECTIONS}/Service Assets/2026-11-22 Sunday Service/2026-11-22 Kids Questions.pdf|Kids Question]] @Pastor (5 min)`.replace("|Kids Question]]", "|Kids Questions]]"));
});

test("a song fills its row as a link: charts to ChordPro, PDFs to a folder per title, the band untouched", () => {
	const chart = plan(sent({ slot: "Song 3", song: true, songOrdinal: 3, name: "Song Leader", filename: "come_thou_fount.chordpro", ext: "chordpro" }),
		{ text: "{title: Come Thou Fount}\n[D]Come thou fount" });
	assert.equal(chart.kind, "song");
	assert.equal(chart.path, `${COLLECTIONS}/Songs/ChordPro/Come Thou Fount.chordpro`);
	assert.equal(chart.lineBefore, "  - Song 3 @Band (3 min)");
	assert.equal(chart.lineAfter, `  - [[${COLLECTIONS}/Songs/ChordPro/Come Thou Fount.chordpro|Come Thou Fount]] @Band (3 min)`);

	// A placeholder on a song row does take the uploader's name.
	const first = plan(sent({ slot: "Song 1", song: true, songOrdinal: 1, name: "Song Leader", filename: "It Is Well.pdf" }));
	assert.equal(first.path, `${COLLECTIONS}/Songs/PDF/It Is Well/It Is Well.pdf`);
	assert.equal(first.lineAfter, `- [[${COLLECTIONS}/Songs/PDF/It Is Well/It Is Well.pdf|It Is Well]] @Song Leader (3 min)`);

	// Replacing a linked song drops the old key note with the old chart.
	const second = plan(sent({ slot: "Be Thou My Vision", song: true, songOrdinal: 2, filename: "Amazing Grace.chordpro", ext: "chordpro" }));
	assert.equal(second.lineAfter, `- [[${COLLECTIONS}/Songs/ChordPro/Amazing Grace.chordpro|Amazing Grace]] @Band (3 min)`);

	// Markdown on a song row: a chart when the converter ran, otherwise kept as text.
	const md = sent({ slot: "Song 1", song: true, songOrdinal: 1, filename: "Amazing Grace.md", ext: "md" });
	assert.equal(plan(md).path, `${COLLECTIONS}/Songs/Text/Amazing Grace.md`);
	assert.equal(plan(md, { ext: "chordpro" }).path, `${COLLECTIONS}/Songs/ChordPro/Amazing Grace.chordpro`);
	assert.equal(chartTitle("title: Be Thou My Vision\nartist: Trad."), "Be Thou My Vision");
	assert.equal(chartTitle("[D]No title here"), null);
});

test("add before and after insert a line with the row's indentation; add item goes last", () => {
	const before = plan(sent({ mode: "before", filename: "2026-11-22 Scripture_Reading.pdf", name: "Reader" }));
	const lines = before.source.split("\n");
	const at = lines.indexOf(before.lineAfter);
	assert.equal(before.lineAfter, `- ![[${COLLECTIONS}/Service Assets/2026-11-22 Sunday Service/2026-11-22 Scripture Reading.pdf|Scripture Reading]] @Reader`);
	assert.equal(lines[at + 1], "- Sermon @Preacher Name (17 min)");
	assert.equal(before.lineBefore, null);
	assert.equal(lines.length, SETLIST.split("\n").length + 1);

	const after = plan(sent({ slot: "Song 3", song: true, songOrdinal: 3, mode: "after", filename: "Doxology.chordpro", ext: "chordpro" }));
	const afterLines = after.source.split("\n");
	assert.equal(after.lineAfter, `  - [[${COLLECTIONS}/Songs/ChordPro/Doxology.chordpro|Doxology]] @Band`);
	assert.equal(afterLines[afterLines.indexOf(after.lineAfter) - 1], "  - Song 3 @Band (3 min)");

	const added = plan(sent({ mode: "append", slot: "", slotIndex: -1, category: "Liturgy", filename: "Closing Prayer.md", ext: "md", name: "Reader" }));
	const addedLines = added.source.split("\n");
	assert.equal(added.lineAfter, `- ![[${COLLECTIONS}/Service Assets/2026-11-22 Sunday Service/2026-11-22 Closing Prayer.md|Closing Prayer]] @Reader`);
	assert.equal(addedLines[addedLines.indexOf(added.lineAfter) - 1], "- Benediction @Preacher (2 min)");
	assert.match(plan(sent({ mode: "append", slot: "", slotIndex: -1, category: "Sermon", filename: "notes final.pdf" })).lineAfter, /2026-11-22 Sermon\.pdf\|Sermon\]\] @Pastor$/);
	assert.match(plan(sent({ mode: "append", slot: "", slotIndex: -1, category: "Song", filename: "Doxology.chordpro", ext: "chordpro" })).lineAfter, /^- \[\[.*Songs\/ChordPro\/Doxology\.chordpro\|Doxology\]\] @Band$/);
});

test("an uncertain match is never guessed: the file stays with the service under Needs a spot", () => {
	const lost = plan(sent({ slot: "Offering", filename: "Offering talk.pdf", name: "Volunteer" }));
	assert.equal(lost.matched, false);
	assert.equal(lost.path, `${COLLECTIONS}/Service Assets/2026-11-22 Sunday Service/2026-11-22 Offering talk.pdf`);
	assert.equal(lost.source, `${SETLIST}\n## Needs a spot\n\n${lost.lineAfter}\n`);
	assert.equal(lost.lineAfter, `- ![[${lost.path}|Offering talk]] @Volunteer`);
	assert.match(lost.summary, /no certain match for "Offering"/);

	// A second one joins the same heading, and an added item still lands above it.
	const again = plan(sent({ slot: "Song 9", song: true, songOrdinal: 9, filename: "Mystery.chordpro", ext: "chordpro" }), {}, lost.source);
	assert.equal(again.source.match(/## Needs a spot/g)?.length, 1);
	assert.ok(again.source.endsWith(`${lost.lineAfter}\n${again.lineAfter}\n`));
	assert.match(again.path, /Service Assets\/2026-11-22 Sunday Service\/2026-11-22 Mystery\.chordpro$/);
	const added = plan(sent({ mode: "append", slot: "", slotIndex: -1, category: "Other", filename: "Notices.pdf" }), {}, lost.source);
	assert.ok(added.source.indexOf(added.lineAfter) < added.source.indexOf("## Needs a spot"));
});

test("names become one @ token, and a replaced file is archived beside itself with a timestamp", () => {
	assert.equal(personToken("pastor"), "Pastor");
	assert.equal(personToken("mary ann smith"), "Mary Ann");
	assert.equal(personToken("J. O'Neil-Smith Jr."), "J O'Neil-Smith");
	assert.equal(personToken("José"), "Jose");
	assert.equal(personToken(" .. "), "Staff");
	const stamp = new Date(2026, 10, 15, 9, 5, 7);
	assert.equal(archivePath("Service Assets/2026-11-22 Sunday Service/2026-11-22 Sermon.pdf", stamp),
		"Service Assets/2026-11-22 Sunday Service/Archive/2026-11-22 Sermon 20261115-090507.pdf");
	assert.equal(archivePath("Notes.md", stamp), "Archive/Notes 20261115-090507.md");
	// Windows line endings survive a rewrite.
	assert.equal(plan(sent(), {}, "- Sermon @Preacher Name (17 min)\r\n- Benediction\r\n").source.split("\r\n").length, 3);
});

test("a song whose title is already in the library is saved beside it with the service date, never over it", () => {
	const library = `${COLLECTIONS}/Songs/ChordPro/Amazing Grace.chordpro`;
	const dated = `${COLLECTIONS}/Songs/ChordPro/Amazing Grace (2026-11-22).chordpro`;
	const has = (...paths: string[]) => (path: string) => paths.includes(path);
	const song = sent({ slot: "Song 1", slotIndex: 2, song: true, songOrdinal: 1, name: "Song Leader", filename: "amazing grace new key.chordpro", ext: "chordpro" });
	const text = "{title: Amazing Grace}\n[A]Amazing grace";

	// Nothing there yet: the usual path.
	const first = plan(song, { text, exists: has() });
	assert.equal(first.path, library);
	assert.equal(first.beside, null);

	// Same title already in the library: a dated copy, and only this setlist's line points at it.
	const second = plan(song, { text, exists: has(library) });
	assert.equal(second.path, dated);
	assert.equal(second.beside, library);
	assert.equal(second.lineAfter, `- [[${dated}|Amazing Grace]] @Song Leader (3 min)`);
	assert.match(second.summary, /Amazing Grace\.chordpro is already in the library, so this one was saved beside it as Amazing Grace \(2026-11-22\)\.chordpro\.$/);

	// Sent again for the same service: another name, still nothing replaced.
	assert.equal(plan(song, { text, exists: has(library, dated) }).path, `${COLLECTIONS}/Songs/ChordPro/Amazing Grace (2026-11-22 2).chordpro`);

	// PDFs and added songs follow the same rule.
	const pdf = `${COLLECTIONS}/Songs/PDF/Amazing Grace/Amazing Grace.pdf`;
	assert.equal(plan({ ...song, filename: "Amazing Grace.pdf", ext: "pdf" }, { exists: has(pdf) }).path, `${COLLECTIONS}/Songs/PDF/Amazing Grace/Amazing Grace (2026-11-22).pdf`);
	const added = plan(sent({ mode: "append", slot: "", slotIndex: -1, category: "Song", filename: "Amazing Grace.chordpro", ext: "chordpro" }), { text, exists: has(library) });
	assert.equal(added.path, dated);
	assert.equal(added.lineAfter.trim(), `- [[${dated}|Amazing Grace]] @Band`);

	// A script for this one service keeps its path: the plugin archives the earlier one instead.
	const sermon = `${COLLECTIONS}/Service Assets/2026-11-22 Sunday Service/2026-11-22 Sermon.pdf`;
	const script = plan(sent(), { exists: has(sermon) });
	assert.equal(script.path, sermon);
	assert.equal(script.beside, null);

	// The dated name reads back cleanly: still a song row, with its title, people and length.
	const reread = second.source;
	assert.equal(setlistRows(reread, `${COLLECTIONS}/Songs`)[2].song, true);
	assert.equal(setlistRows(reread, `${COLLECTIONS}/Songs`)[2].label, "Amazing Grace");
	const item = parseRunsheet(reread).items.filter((entry) => entry.kind === "item")[2];
	assert.deepEqual([item.text, item.people, item.seconds], [`[[${dated}|Amazing Grace]]`, ["Song Leader"], 180]);

	assert.equal(datedSiblingPath("Songs/A.b.chordpro", "2026-11-22", has("Songs/A.b.chordpro")), "Songs/A.b (2026-11-22).chordpro");
	assert.equal(datedSiblingPath("Songs/A.chordpro", "2026-11-22", has()), "Songs/A.chordpro");
});
