#!/usr/bin/env node
// Seed a LOCAL wrangler dev server with a synthetic, names-free Sunday set.
//
// Usage:   npm run dev            (in one terminal)
//          npm run seed           (in another; publishes through the real API)
//          npm run seed -- --date 2026-11-22 --port 8787
//          npm run seed -- --demo   (several services, to try the set picker)
//
// --demo publishes six services around today: two past Sundays, this Sunday
// (today when today is a Sunday), the Wednesday Prayer and Practice after it,
// and the next two Sundays.
//
// What it does: builds a schema-v2 set from the public-domain hymns below,
// uploads one sample PDF as a published asset, then PUTs the set. It goes
// through the same /api/asset and /api/set routes Stage Binder uses, so a
// seed run is also a smoke test of the publishing path.
//
// Safety: only ever talks to localhost. It cannot publish to the live site.
// Content: public-domain lyrics and role labels only. No member or volunteer
// names, so screenshots of this set are safe to share.
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const webDir = join(dirname(fileURLToPath(import.meta.url)), "..");

function arg(name, fallback) {
	const at = process.argv.indexOf(`--${name}`);
	return at >= 0 && process.argv[at + 1] ? process.argv[at + 1] : fallback;
}

const port = arg("port", "8787");
const date = arg("date", "2026-11-22");
const host = `http://localhost:${port}`;

async function devToken() {
	try {
		const vars = await readFile(join(webDir, ".dev.vars"), "utf8");
		const match = vars.match(/^PUBLISH_TOKEN\s*=\s*"?([^"\n]+)"?\s*$/m);
		if (match) return match[1];
	} catch {
		// fall through to the message below
	}
	throw new Error('Missing web/.dev.vars. Create it with one line: PUBLISH_TOKEN=dev-local-token');
}

/** "[D]Come thou [G]fount" -> [["D","Come thou "],["G","fount"]] (same shape web-set.ts emits). */
function line(source) {
	const segments = [];
	let chord = "";
	let lyric = "";
	const push = () => { if (chord || lyric.length > 0) segments.push([chord, lyric]); };
	for (const part of source.split(/(\[[^\]]*\])/)) {
		if (part.startsWith("[") && part.endsWith("]")) {
			push();
			chord = part.slice(1, -1).trim();
			lyric = "";
		} else {
			lyric += part;
		}
	}
	push();
	return segments;
}

const section = (label, lines) => ({ label, lines: lines.map(line) });

const elements = [
	{ type: "card", kind: "Gathering", title: "Gathering Music", note: "", time: "10:00 AM", mins: "3m", host: "Worship Team" },
	{ type: "card", kind: "Welcome", title: "Welcome", note: "", time: "10:03 AM", mins: "4m", host: "Host" },
	{
		type: "prose", kind: "Liturgy", title: "Call to Worship", time: "10:07 AM", mins: "3m", host: "Reader",
		markdown: [
			"## Leader",
			"Come, all who are weary. Come, all who are curious. Come, all who are not sure why they came.",
			"",
			"## All",
			"We come as we are, and we are welcome here.",
			"",
			"## Leader",
			"The table is wide, the door is open, and there is room for doubt and for hope.",
			"",
			"## All",
			"Let us seek the Kindom of Shalom together."
		].join("\n")
	},
	{
		type: "song", kind: "Song", title: "Come Thou Fount", artist: "Robert Robinson, John Wyeth", key: "D", tempo: "3/4 · 82",
		rights: "Public Domain", time: "10:10 AM", mins: "4m", host: "Worship Team",
		sections: [
			section("Verse 1", [
				"[D]Come Thou fount of [A]ev'ry blessing",
				"[G]Tune my [D]heart to [A]sing Thy [D]grace",
				"[D]Streams of mercy [A]never ceasing",
				"[G]Call for [D]songs of [A]loudest [D]praise"
			]),
			section("Chorus", [
				"[D]Teach me [Bm]some me[G]lodious [D]sonnet",
				"[D]Sung by [Bm]flaming [G]tongues a[A]bove",
				"[D]Praise the mount I'm [A]fixed upon it",
				"[G]Mount of [D]Thy re[A]deeming [D]love"
			]),
			section("Verse 2", [
				"[D]Here I raise my [A]Ebenezer",
				"[G]Hither [D]by Thy [A]help I'm [D]come",
				"[D]And I hope by [A]Thy good pleasure",
				"[G]Safely [D]to ar[A]rive at [D]home"
			]),
			section("Verse 3", [
				"[D]O to grace how [A]great a debtor",
				"[G]Daily [D]I'm con[A]strained to [D]be",
				"[D]Let Thy goodness [A]like a fetter",
				"[G]Bind my [D]wand'ring [A]heart to [D]Thee"
			]),
			section("Bridge", [
				"[Bm]Prone to wander [G]Lord I feel it",
				"[D/F#]Prone to leave the [A7sus]God I [A]love",
				"[Bm]Here's my heart Lord [G]take and seal it",
				"[D/A]Seal it [A7]for Thy courts a[D]bove"
			])
		]
	},
	{
		type: "song", kind: "Song", title: "Be Thou My Vision", artist: "Irish hymn, tr. Mary Byrne, Eleanor Hull", key: "Eb", tempo: "3/4 · 96",
		rights: "Public Domain", time: "10:14 AM", mins: "4m", host: "Worship Team",
		sections: [
			section("Verse 1", [
				"[Eb]Be Thou my [Ab]vision O [Bb]Lord of my [Eb]heart",
				"[Bb]Naught be all [Cm]else to me [Ab]save that Thou [Bb]art",
				"[Ab]Thou my best [Eb]thought by [Cm]day or by [Bb]night",
				"[Cm]Waking or [Ab]sleeping Thy [Bb]presence my [Eb]light"
			]),
			section("Verse 2", [
				"[Eb]Be Thou my [Ab]wisdom and [Bb]Thou my true [Eb]Word",
				"[Bb]I ever [Cm]with Thee and [Ab]Thou with me [Bb]Lord",
				"[Ab]Thou my great [Eb]Father and [Cm]I Thy true [Bb]son",
				"[Cm]Thou in me [Ab]dwelling and [Bb]I with Thee [Eb]one"
			]),
			section("Verse 3", [
				"[Eb]Riches I [Ab]heed not nor [Bb]vain empty [Eb]praise",
				"[Bb]Thou mine in[Cm]heritance [Ab]now and al[Bb]ways",
				"[Ab]Thou and Thou [Eb]only [Cm]first in my [Bb]heart",
				"[Cm]High King of [Ab]heaven my [Bb]treasure Thou [Eb]art"
			])
		]
	},
	{ type: "card", kind: "Kids", title: "Kids Questions", note: "", time: "10:18 AM", mins: "5m", host: "Kids Team" },
	{
		type: "prose", kind: "Liturgy", title: "Scripture Reading", time: "10:23 AM", mins: "3m", host: "Reader",
		markdown: [
			"## Reader",
			"A reading from Psalm 23.",
			"",
			"> The Lord is my shepherd; I shall not want.",
			"> He maketh me to lie down in green pastures:",
			"> he leadeth me beside the still waters.",
			"",
			"## All",
			"Thanks be to God."
		].join("\n")
	},
	{ type: "card", kind: "Sermon", title: "Sermon", note: "Band returns during the closing prayer. Pad in C under the last minute.", time: "10:26 AM", mins: "25m", host: "Pastor" },
	{
		type: "song", kind: "Song", title: "It Is Well With My Soul", artist: "Horatio Spafford, Philip Bliss", key: "C", tempo: "4/4 · 70",
		rights: "Public Domain", time: "10:51 AM", mins: "5m", host: "Worship Team",
		sections: [
			section("Verse 1", [
				"[C]When peace like a [F]river at[C]tendeth my way",
				"When [Am]sorrows like [D7]sea billows [G]roll",
				"What[C]ever my [F]lot Thou hast [D]taught me to [G]say",
				"It is [C]well it is [F]well [G]with my [C]soul"
			]),
			section("Chorus", [
				"It is [C]well [G]with my soul",
				"It is [F]well it is [C]well [G]with my [C]soul"
			]),
			section("Verse 2", [
				"[C]Though Satan should [F]buffet though [C]trials should come",
				"Let [Am]this blest as[D7]surance con[G]trol",
				"That [C]Christ hath re[F]garded my [D]helpless e[G]state",
				"And hath [C]shed His own [F]blood [G]for my [C]soul"
			]),
			section("Verse 3", [
				"[C]And Lord haste the [F]day when my [C]faith shall be sight",
				"The [Am]clouds be rolled [D7]back as a [G]scroll",
				"The [C]trump shall re[F]sound and the [D]Lord shall de[G]scend",
				"Even [C]so it is [F]well [G]with my [C]soul"
			])
		]
	},
	{ type: "pdf", kind: "PDF", title: "Doxology (lead sheet)", src: "assets/Doxology-Lead-Sheet.pdf", time: "10:56 AM", mins: "2m", host: "Worship Team" },
	{ type: "card", kind: "Communion", title: "Communion", note: "All are welcome at the table. Music continues quietly throughout.", time: "10:58 AM", mins: "12m", host: "Pastor" },
	{
		type: "song", kind: "Song", title: "Amazing Grace", artist: "John Newton", key: "G", tempo: "3/4 · 78",
		rights: "Public Domain", time: "11:10 AM", mins: "5m", host: "Worship Team",
		sections: [
			section("Verse 1", [
				"A[G]mazing grace how [C]sweet the [G]sound",
				"That saved a wretch like [D]me",
				"I [G]once was lost but [C]now am [G]found",
				"Was [Em]blind but [D]now I [G]see"
			]),
			section("Verse 2", [
				"'Twas [G]grace that taught my [C]heart to [G]fear",
				"And grace my fears re[D]lieved",
				"How [G]precious did that [C]grace ap[G]pear",
				"The [Em]hour I [D]first be[G]lieved"
			]),
			section("Verse 3", [
				"Through [G]many dangers [C]toils and [G]snares",
				"I have already [D]come",
				"'Tis [G]grace hath brought me [C]safe thus [G]far",
				"And [Em]grace will [D]lead me [G]home"
			]),
			section("Verse 4", [
				"When [G]we've been there ten [C]thousand [G]years",
				"Bright shining as the [D]sun",
				"We've [G]no less days to [C]sing God's [G]praise",
				"Than [Em]when we [D]first be[G]gun"
			])
		]
	},
	{ type: "card", kind: "Benediction", title: "Benediction", note: "", time: "11:15 AM", mins: "2m", host: "Pastor" }
];

function buildSet(setDate, title, list, { series = "Ordinary Time", startLabel = "10:00 AM", footer = "St. Thomas · Sunday Service 10:00-11:20a" } = {}) {
	return {
		schemaVersion: 2,
		service: { title: `${setDate} ${title}`, series, date: setDate, startLabel, footer },
		generatedAt: new Date().toISOString(),
		elements: list
	};
}

const isSong = (element) => element.type === "song" || element.type === "pdf";

/** The same Sunday with its songs in a different order, so each demo week looks like its own plan. */
function sundayVariant(turn) {
	const songs = elements.filter(isSong);
	const rotated = songs.map((_, index) => songs[(index + turn) % songs.length]);
	let next = 0;
	// Each slot keeps its own time and length; only the music moves.
	return elements.map((element) => {
		if (!isSong(element)) return element;
		const song = rotated[next++];
		return { ...song, time: element.time, mins: element.mins };
	});
}

/** A short midweek gathering, built from the same public-domain material. */
function prayerAndPractice() {
	const byTitle = (title) => elements.find((element) => element.title === title);
	const at = (element, time, mins, extra = {}) => ({ ...element, time, mins, ...extra });
	return [
		{ type: "card", kind: "Welcome", title: "Welcome", note: "Chairs in a circle. Tea is on.", time: "6:30 PM", mins: "5m", host: "Host" },
		at(byTitle("Be Thou My Vision"), "6:35 PM", "4m"),
		at(byTitle("Scripture Reading"), "6:39 PM", "5m", { title: "Evening Psalm" }),
		{ type: "card", kind: "Prayer", title: "Silent Prayer", note: "Ten minutes of quiet. A bell opens and closes it.", time: "6:44 PM", mins: "10m", host: "Prayer Leader" },
		{ type: "card", kind: "Practice", title: "Practice: Sunday's New Song", note: "Teach the chorus by ear first, then hand out charts.", time: "6:54 PM", mins: "20m", host: "Worship Team" },
		at(byTitle("Amazing Grace"), "7:14 PM", "5m"),
		{ type: "card", kind: "Benediction", title: "Sending", note: "", time: "7:19 PM", mins: "2m", host: "Host" }
	];
}

function isoDate(value) {
	return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}
function shifted(from, days) {
	return new Date(from.getFullYear(), from.getMonth(), from.getDate() + days);
}

/** Six services around today (see the header). */
function demoSets() {
	const today = new Date();
	const sunday = shifted(today, (7 - today.getDay()) % 7);
	const sets = [-14, -7, 0, 7, 14].map((offset, turn) => buildSet(isoDate(shifted(sunday, offset)), "Sunday Service", sundayVariant(turn)));
	sets.push(buildSet(isoDate(shifted(sunday, 3)), "Prayer and Practice", prayerAndPractice(), {
		series: "", startLabel: "6:30 PM", footer: "St. Thomas · Prayer and Practice, Wednesdays 6:30p"
	}));
	return sets.sort((a, b) => a.service.date.localeCompare(b.service.date));
}

async function put(path, body, contentType, token) {
	const response = await fetch(`${host}${path}`, {
		method: "PUT",
		headers: { Authorization: `Bearer ${token}`, "Content-Type": contentType },
		body
	});
	const text = await response.text();
	if (!response.ok) throw new Error(`PUT ${path} failed (${response.status}): ${text}`);
	return text;
}

const token = await devToken();
const pdf = await readFile(join(webDir, "public", "device-test-pages.pdf"));
const sets = process.argv.includes("--demo") ? demoSets() : [buildSet(date, "Sunday Service", elements)];
console.log(await put("/api/asset/Doxology-Lead-Sheet.pdf", pdf, "application/pdf", token));
for (const set of sets) console.log(await put(`/api/set/${set.service.date}`, JSON.stringify(set), "application/json", token));
console.log(`Seeded ${host}/ with ${sets.length} synthetic set${sets.length === 1 ? "" : "s"}: ${sets.map((set) => set.service.date).join(", ")}.`);
