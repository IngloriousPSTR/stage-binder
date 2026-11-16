// Pure planning-vault -> CPS performance-edition transformer.
// Filesystem discovery, preview, archiving, and writes live in service-build.mjs.

const WIKILINK_RE = /(!?)\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/;
const SPOKEN_LABEL_RE = /^(welcome|call to worship|kids questions|sermon|discussion|communion|family news|benediction)$/i;

export function splitFrontmatter(source) {
	const lines = source.split(/\r?\n/);
	const meta = {};
	if (lines[0]?.trim() !== "---") return { meta, body: source };
	let end = -1;
	for (let i = 1; i < lines.length; i++) {
		if (lines[i].trim() === "---") {
			end = i;
			break;
		}
		const match = lines[i].match(/^([A-Za-z][\w-]*)\s*:\s*(.*)$/);
		if (match) meta[match[1].toLowerCase()] = unquote(match[2].trim());
	}
	return end < 0 ? { meta, body: source } : { meta, body: lines.slice(end + 1).join("\n") };
}

function unquote(value) {
	if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
		return value.slice(1, -1);
	}
	return value;
}

export function headingBody(source, heading) {
	const wanted = heading.trim().toLowerCase();
	const lines = splitFrontmatter(source).body.split(/\r?\n/);
	let level = 0;
	let start = -1;
	for (let i = 0; i < lines.length; i++) {
		const match = lines[i].match(/^(#{1,6})\s+(.+?)\s*$/);
		if (!match) continue;
		const label = stripMarkdown(match[2]).toLowerCase();
		if (start < 0 && label === wanted) {
			level = match[1].length;
			start = i + 1;
			continue;
		}
		if (start >= 0 && match[1].length <= level) {
			return trimBlankLines(lines.slice(start, i)).join("\n");
		}
	}
	return start < 0 ? null : trimBlankLines(lines.slice(start)).join("\n");
}

export function orderLines(source) {
	const body = headingBody(source, "Order of Worship and Roles");
	if (body === null) return [];
	return body
		.split(/\r?\n/)
		.map((line) => line.match(/^\s*\d+[.)]\s+(.+)$/)?.[1]?.trim() ?? null)
		.filter(Boolean);
}

function trimBlankLines(lines) {
	while (lines[0]?.trim() === "") lines.shift();
	while (lines.at(-1)?.trim() === "") lines.pop();
	return lines;
}

function stripMarkdown(text) {
	return text.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/[*_`]/g, "").trim();
}

function titleFromLine(line) {
	const withoutLink = line.replace(WIKILINK_RE, (_, _embed, target, alias) => alias || target.split("#").at(-1));
	return stripMarkdown(withoutLink)
		.replace(/\([^)]*(?:min|sec|\d:\d)[^)]*\)/gi, "")
		.replace(/@[A-Za-z][\w'-]*(?:\s[A-Z][\w'-]*)?/g, "")
		.replace(/\s{2,}/g, " ")
		.trim();
}

export function normalizeSongName(value) {
	return value
		.replace(/\.(?:md|chordpro)$/i, "")
		.normalize("NFKD")
		.replace(/[’']/g, "")
		.replace(/[^A-Za-z0-9]+/g, "")
		.toLowerCase();
}

function songMatch(target, songs) {
	const wanted = normalizeSongName(target);
	const exact = songs.filter((song) => normalizeSongName(song.basename) === wanted);
	if (exact.length === 1) return { song: exact[0], fuzzy: false };
	if (exact.length > 1) return { ambiguous: exact };
	const prefix = songs.filter((song) => {
		const candidate = normalizeSongName(song.basename);
		return wanted.startsWith(candidate) || candidate.startsWith(wanted);
	});
	if (prefix.length === 1) return { song: prefix[0], fuzzy: true };
	return prefix.length > 1 ? { ambiguous: prefix } : {};
}

function safeAssetLabel(label) {
	return label.replace(/[\\/:#^[\]|?*]/g, "").replace(/\s+/g, " ").trim() || "Spoken Element";
}

function proseAsset(date, label, body, sourceLabel) {
	const safe = safeAssetLabel(label);
	return {
		path: `Service Assets/${date}/${safe}.md`,
		text: [
			"---",
			`title: ${safe}`,
			`date: ${date}`,
			"generated: stage-binder-service-builder",
			`source: ${sourceLabel}`,
			"---",
			"",
			`# ${safe}`,
			"",
			body.trim(),
			""
		].join("\n")
	};
}

/** Build one performance edition without reading or writing the filesystem. */
export function buildPerformanceEdition(input) {
	const { meta } = splitFrontmatter(input.sourceText);
	const date = input.date;
	const lines = orderLines(input.sourceText);
	const warnings = [];
	const assets = [];
	const rendered = [];

	if (lines.length === 0) warnings.push('Missing or empty "Order of Worship and Roles" section.');

	for (const line of lines) {
		const link = line.match(WIKILINK_RE);
		if (!link) {
			const label = titleFromLine(line);
			rendered.push(`- ${line}`);
			if (SPOKEN_LABEL_RE.test(label)) warnings.push(`${label}: no linked spoken content.`);
			continue;
		}

		const [whole, , rawTarget, rawAlias] = link;
		const target = rawTarget.trim();
		const alias = (rawAlias || target.split("#").at(-1)).trim();
		const heading = target.startsWith("#") ? target.slice(1).trim() : null;
		if (heading) {
			const body = headingBody(input.sourceText, heading);
			if (body === null || body.trim() === "") {
				warnings.push(`${alias}: linked heading has no content.`);
				rendered.push(`- ${line.replace(whole, alias)}`);
				continue;
			}
			const asset = proseAsset(date, alias, body, `${input.sourcePath}#${heading}`);
			assets.push(asset);
			rendered.push(`- ${line.replace(whole, `![[${asset.path}|${alias}]]`)}`);
			continue;
		}

		const matched = songMatch(target, input.songs);
		if (matched.song) {
			if (matched.fuzzy) warnings.push(`${alias}: matched song file ${matched.song.basename}.`);
			rendered.push(`- ${line.replace(whole, `[[${matched.song.path}|${alias}]]`)}`);
			continue;
		}
		if (matched.ambiguous) {
			warnings.push(`${alias}: ambiguous song match (${matched.ambiguous.map((song) => song.basename).join(", ")}).`);
			rendered.push(`- ${line.replace(whole, alias)}`);
			continue;
		}

		const note = input.sourceNotes.get(normalizeSongName(target));
		if (note) {
			const body = splitFrontmatter(note.text).body;
			const asset = proseAsset(date, alias, body, note.path);
			assets.push(asset);
			rendered.push(`- ${line.replace(whole, `![[${asset.path}|${alias}]]`)}`);
			continue;
		}

		warnings.push(`${alias}: unresolved link ${target}.`);
		rendered.push(`- ${line.replace(whole, alias)}`);
	}

	const title = meta.title || `${date} Service`;
	const serviceText = [
		"---",
		`title: ${title}`,
		`date: ${date}`,
		`start: ${meta.start || ""}`,
		`series: ${meta.series || ""}`,
		"generated: stage-binder-service-builder",
		`source: ${input.sourcePath}`,
		"---",
		"",
		`# ${title}`,
		"",
		"## Service",
		"",
		...rendered,
		""
	].join("\n");

	return { servicePath: `Setlists/${date} Service.md`, serviceText, assets, warnings };
}

// --- Weekly template ---------------------------------------------------------
// A new, empty setlist for one service, made from the standard order note.
// Same generator family as buildPerformanceEdition above (same frontmatter,
// same `generated: stage-binder-service-builder` marker): the plugin command "New
// service from template" and `npm run service:new` both call this.

/** The service types a setlist can be created as. */
export const SERVICE_TYPES = ["Sunday Service", "Prayer and Practice", "Special Service"];

/** The standard slot names, in service order. */
export const STANDARD_SLOTS = [
	"Gathering Music", "Welcome", "Song 1", "Song 2", "Song 3", "Song 4", "Song 5",
	"Sermon", "Discussion", "Communion", "Kids Questions", "Family News", "Benediction", "Doxology"
];

/** Older spellings and near-misses that mean a standard slot. */
const SLOT_ALIASES = {
	"Gathering Music": ["Gathering", "Gathering Song", "Prelude"],
	Welcome: ["Welcome Script", "Welcome and Announcements"],
	Sermon: ["Homily", "Message"],
	Discussion: ["Congregational Discussion", "Discussion Questions", "Discussion Question", "Table Discussion"],
	Communion: ["Communion Liturgy", "Eucharist", "Holy Communion"],
	"Kids Questions": ["Kids Question", "Kid Questions", "Kid Question", "Kids' Questions", "Children's Questions", "Childrens Question"],
	"Family News": ["Announcements", "Family Announcements"],
	Benediction: ["Benidiction", "Blessing"],
	Doxology: ["The Doxology"]
};

/** Slots whose script is the same file every week, relative to the Service Assets folder. */
export const RECURRING_SLOT_FILES = {
	Welcome: "Welcome Script.md",
	Discussion: "Discussion Questions.md",
	Communion: "Communion Liturgy.md"
};

/** Case, spacing, punctuation, and a plural "s" never decide a match. */
function slotKey(label) {
	return String(label).normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "").replace(/s$/, "");
}

const SLOT_BY_KEY = new Map();
for (const slot of STANDARD_SLOTS) {
	SLOT_BY_KEY.set(slotKey(slot), slot);
	for (const alias of SLOT_ALIASES[slot] ?? []) SLOT_BY_KEY.set(slotKey(alias), slot);
}

/** The standard slot a label means ("Kids Question" -> "Kids Questions"), or null. */
export function canonicalSlot(label) {
	return SLOT_BY_KEY.get(slotKey(label)) ?? null;
}

/** The built-in order, used when the standard order note is missing or has no list. */
export function defaultOrderLines() {
	const people = {
		"Gathering Music": "@Band (3 min)", Welcome: "@Name (3 min)", Sermon: "@Preacher Name (17 min)",
		Discussion: "@Preacher Name (15 min)", Communion: "@Pastor Name (10 min)", "Kids Questions": "@Pastor Name (5 min)",
		"Family News": "@Volunteer Name (5 min)", Benediction: "@Preacher Name (2 min)", Doxology: "@Song Leader (2 min)"
	};
	const order = [
		"Gathering Music", "Welcome", "Song 1", "Sermon", "Discussion", "Song 2", "Communion",
		"Song 3", "Song 4", "Song 5", "Kids Questions", "Family News", "Benediction", "Doxology"
	];
	return order.map((slot) => `- ${slot} ${people[slot] ?? "@Band (3 min)"}`);
}

const TEMPLATE_LIST_RE = /^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/;

/** "(~17 min)" and "(3min)" become "(17 min)" and "(3 min)": the form the run sheet clock reads. */
function tidyDuration(text) {
	return text.replace(/\(\s*~?\s*(\d+(?:\.\d+)?)\s*(min|m|sec|s)\s*\)/gi, (_, amount, unit) => `(${amount} ${unit.toLowerCase()})`);
}

/** Split "Sermon @Preacher Name (17 min)" into its label and everything after it. */
function splitTemplateLine(text) {
	const cut = text.search(/\s+[@(]/);
	return cut < 0 ? { label: text.trim(), rest: "" } : { label: text.slice(0, cut).trim(), rest: text.slice(cut).trim() };
}

function cleanFolder(folder) {
	return String(folder ?? "").trim().replace(/^\/+|\/+$/g, "");
}

/**
 * Build one new setlist from the standard order. Pure: reads and writes nothing.
 *
 * input: { date, type, templateText?, templatePath?, setlistsFolder, assetsFolder,
 *          start?, series?, hasFile?(vaultPath) -> boolean }
 *
 * Recurring slots (Welcome, Discussion, Communion) are linked to their weekly
 * script in the Service Assets folder; every other slot stays a placeholder
 * such as "- Sermon @Preacher Name (17 min)". When `hasFile` is given, a
 * recurring script that does not exist is left as a placeholder and reported.
 */
export function buildServiceFromTemplate(input) {
	const date = String(input.date ?? "");
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Date must use YYYY-MM-DD.");
	const type = SERVICE_TYPES.find((entry) => entry.toLowerCase() === String(input.type ?? "").trim().toLowerCase());
	if (!type) throw new Error(`Service type must be one of: ${SERVICE_TYPES.join(", ")}.`);
	const setlistsFolder = cleanFolder(input.setlistsFolder) || "Setlists";
	const assetsFolder = cleanFolder(input.assetsFolder) || "Service Assets";
	const warnings = [];

	let source = (input.templateText == null ? "" : splitFrontmatter(String(input.templateText)).body)
		.split(/\r?\n/)
		.filter((line) => TEMPLATE_LIST_RE.test(line));
	if (source.length === 0) {
		warnings.push(input.templateText == null
			? "Standard order note not found: used the built-in order."
			: "Standard order note has no list items: used the built-in order.");
		source = defaultOrderLines();
	}

	const linked = new Set();
	const lines = source.map((line) => {
		const [, indent, text] = line.match(TEMPLATE_LIST_RE);
		const tidy = tidyDuration(text.trim());
		// A line that already links something was filled in on purpose: keep it as written.
		if (WIKILINK_RE.test(tidy)) return `${indent}- ${tidy}`;
		const { label, rest } = splitTemplateLine(tidy);
		const slot = canonicalSlot(label);
		if (!slot) return `${indent}- ${tidy}`;
		const tail = rest ? ` ${rest}` : "";
		const file = RECURRING_SLOT_FILES[slot];
		if (!file || linked.has(slot)) return `${indent}- ${slot}${tail}`;
		const path = `${assetsFolder}/${file}`;
		if (input.hasFile && !input.hasFile(path)) {
			warnings.push(`${slot}: ${path} not found, left as a placeholder.`);
			return `${indent}- ${slot}${tail}`;
		}
		linked.add(slot);
		return `${indent}- ![[${path}|${slot}]]${tail}`;
	});

	const title = `${date} ${type}`;
	const serviceText = [
		"---",
		`title: ${title}`,
		`date: ${date}`,
		`start: ${input.start ?? (type === "Sunday Service" ? "10:00 AM" : "")}`,
		`series: ${input.series ?? ""}`,
		"generated: stage-binder-service-builder",
		`source: ${input.templatePath ?? "built-in standard order"}`,
		"---",
		"",
		`# ${title}`,
		"",
		"## Service",
		"",
		...lines,
		""
	].join("\n");

	return {
		type,
		title,
		servicePath: `${setlistsFolder}/${title}.md`,
		serviceText,
		assetFolder: `${assetsFolder}/${title}`,
		warnings
	};
}
