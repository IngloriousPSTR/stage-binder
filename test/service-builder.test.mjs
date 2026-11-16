import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildPerformanceEdition, headingBody, normalizeSongName, orderLines } from "../scripts/service-builder-core.mjs";
import { applyBuildPlan, createBuildPlan } from "../scripts/service-build.mjs";

const source = `---
title: July 19 Service
date: 2026-07-19
start: 10:00 AM
series: Summer Lectionary
---

## Order of Worship and Roles

1. Welcome @Host (3 min)
2. [[#Call to Worship|Call to Worship]] @Chris (2 min)
3. [[Come Thou Fount of Every Blessing - Robert Robinson|Come Thou Fount]] @Band (3 min)
4. [[Communion Liturgy]] @Speaker (10 min)

### Family News

- This supporting content belongs in its linked asset, not in the service order.

## Liturgy & Spoken Word

### Call to Worship

The servants asked: should we pull them?
**And the farmer said: no.**
`;

test("service source helpers read the canonical order and spoken headings", () => {
	assert.equal(orderLines(source).length, 4);
	assert.ok(!orderLines(source).some((line) => line.includes("supporting content")));
	assert.match(headingBody(source, "Call to Worship"), /farmer said/);
	assert.equal(normalizeSongName("This Is My Father's World.chordpro"), "thisismyfathersworld");
});

test("performance edition resolves songs and creates embedded spoken assets", () => {
	const result = buildPerformanceEdition({
		date: "2026-07-19",
		sourcePath: "Services/2026-07-19 Service.md",
		sourceText: source,
		songs: [{ path: "Songs/Come Thou Fount of Every Blessing.chordpro", basename: "Come Thou Fount of Every Blessing" }],
		sourceNotes: new Map([["communionliturgy", { path: "Liturgy/Communion Liturgy.md", text: "# Communion Liturgy\n\nWords of Institution" }]])
	});
	assert.equal(result.servicePath, "Setlists/2026-07-19 Service.md");
	assert.match(result.serviceText, /!\[\[Service Assets\/2026-07-19\/Call to Worship\.md\|Call to Worship\]\]/);
	assert.match(result.serviceText, /\[\[Songs\/Come Thou Fount of Every Blessing\.chordpro\|Come Thou Fount\]\]/);
	assert.match(result.serviceText, /!\[\[Service Assets\/2026-07-19\/Communion Liturgy\.md/);
	assert.equal(result.assets.length, 2);
	assert.ok(result.warnings.some((warning) => warning.includes("Welcome")));
	assert.ok(result.warnings.some((warning) => warning.includes("matched song file")));
});

test("filesystem build previews without writes and archives before rebuilding", () => {
	const root = mkdtempSync(join(tmpdir(), "stage-binder-service-builder-"));
	const sourceVault = join(root, "PlanningVault");
	const targetVault = join(root, "CPS");
	mkdirSync(join(sourceVault, "Services"), { recursive: true });
	mkdirSync(join(targetVault, "Songs"), { recursive: true });
	writeFileSync(join(sourceVault, "Services", "2026-07-19 Service.md"), source);
	writeFileSync(join(targetVault, "Songs", "Come Thou Fount of Every Blessing.chordpro"), "{title: Come Thou Fount}");
	const config = {
		sourceVault,
		targetVault,
		sourceFolder: "Services",
		targetFolder: "Setlists",
		assetFolder: "Service Assets",
		archiveFolder: "Archive/Service Builds",
		songFolder: "Songs"
	};
	const preview = createBuildPlan(config, "2026-07-19");
	assert.ok(!existsSync(preview.service.path));
	const first = applyBuildPlan(config, preview, "2026-07-17T10:00:00.000Z");
	assert.equal(first.archive, null);
	assert.match(readFileSync(preview.service.path, "utf8"), /Call to Worship/);
	const secondPlan = createBuildPlan(config, "2026-07-19");
	const second = applyBuildPlan(config, secondPlan, "2026-07-17T11:00:00.000Z");
	assert.ok(second.archive && existsSync(second.archive));
	assert.ok(existsSync(join(second.archive, "Setlists", "2026-07-19 Service.md")));
});

// --- Weekly template -----------------------------------------------------------
const { buildServiceFromTemplate, canonicalSlot, STANDARD_SLOTS, SERVICE_TYPES } = await import("../scripts/service-builder-core.mjs");
const { applyTemplatePlan, createTemplatePlan, parseArgs } = await import("../scripts/service-build.mjs");

// The standard order note as it was first written: old spellings, loose durations.
const oldTemplate = `- Gathering Music @Band (3 min)
- Welcome @Name (3 min)
- Song 1 @Band (3 min)
- Sermon @Preacher Name (~17 min)
- Congregational Discussion @Preacher Name (15 min)
- Song 2 @Band (3 min)
- Communion @Pastor Name (10 min)
- Song 3 @Band (3min)
- Song 4 @Band (3min)
- Song 5 @Band (3min)
- Kids Question @Pastor Name (5min)
- Family News @Volunteer Name (5min)
- Benidiction @Preacher (2 min)
- Doxology @Song Leader (2 min)`;

const ASSETS = "Spheres/ST/Collections/Service Assets";
const templateInput = (extra = {}) => ({
	date: "2026-11-22",
	type: "Sunday Service",
	templateText: oldTemplate,
	templatePath: "Spheres/ST/Collections/Setlists/Standard Order.md",
	setlistsFolder: "Spheres/ST/Collections/Setlists",
	assetsFolder: ASSETS,
	...extra
});
const listLines = (text) => text.split("\n").filter((line) => line.startsWith("- "));

test("slot names match by case, spacing, plural, and known old spellings", () => {
	assert.equal(STANDARD_SLOTS.length, 14);
	for (const slot of STANDARD_SLOTS) assert.equal(canonicalSlot(slot), slot);
	assert.equal(canonicalSlot("Kids Question"), "Kids Questions");
	assert.equal(canonicalSlot("kids  questions"), "Kids Questions");
	assert.equal(canonicalSlot("Congregational Discussion"), "Discussion");
	assert.equal(canonicalSlot("Discussion Questions"), "Discussion");
	assert.equal(canonicalSlot("Benidiction"), "Benediction");
	assert.equal(canonicalSlot("SERMON"), "Sermon");
	assert.equal(canonicalSlot("Sermons"), "Sermon");
	assert.equal(canonicalSlot("song 2"), "Song 2");
	assert.equal(canonicalSlot("Communion Liturgy"), "Communion");
	assert.equal(canonicalSlot("Song 6"), null);
	assert.equal(canonicalSlot("Offering"), null);
});

test("a new Sunday comes from the standard order with recurring slots linked and the rest as placeholders", () => {
	const result = buildServiceFromTemplate(templateInput());
	assert.equal(result.servicePath, "Spheres/ST/Collections/Setlists/2026-11-22 Sunday Service.md");
	assert.equal(result.assetFolder, `${ASSETS}/2026-11-22 Sunday Service`);
	assert.deepEqual(result.warnings, []);
	assert.match(result.serviceText, /^---\ntitle: 2026-11-22 Sunday Service\ndate: 2026-11-22\nstart: 10:00 AM\nseries: \ngenerated: stage-binder-service-builder\nsource: Spheres\/ST\/Collections\/Setlists\/Standard Order\.md\n---\n\n# 2026-11-22 Sunday Service\n\n## Service\n\n/);
	assert.deepEqual(listLines(result.serviceText), [
		"- Gathering Music @Band (3 min)",
		`- ![[${ASSETS}/Welcome Script.md|Welcome]] @Name (3 min)`,
		"- Song 1 @Band (3 min)",
		"- Sermon @Preacher Name (17 min)",
		`- ![[${ASSETS}/Discussion Questions.md|Discussion]] @Preacher Name (15 min)`,
		"- Song 2 @Band (3 min)",
		`- ![[${ASSETS}/Communion Liturgy.md|Communion]] @Pastor Name (10 min)`,
		"- Song 3 @Band (3 min)",
		"- Song 4 @Band (3 min)",
		"- Song 5 @Band (3 min)",
		"- Kids Questions @Pastor Name (5 min)",
		"- Family News @Volunteer Name (5 min)",
		"- Benediction @Preacher (2 min)",
		"- Doxology @Song Leader (2 min)"
	]);
	assert.doesNotMatch(result.serviceText, /—|’/);
});

test("the other service types get their own name, folder, and no assumed start time", () => {
	const midweek = buildServiceFromTemplate(templateInput({ date: "2026-11-18", type: "prayer and practice" }));
	assert.equal(midweek.type, "Prayer and Practice");
	assert.equal(midweek.servicePath, "Spheres/ST/Collections/Setlists/2026-11-18 Prayer and Practice.md");
	assert.equal(midweek.assetFolder, `${ASSETS}/2026-11-18 Prayer and Practice`);
	assert.match(midweek.serviceText, /\nstart: \n/);
	const special = buildServiceFromTemplate(templateInput({ date: "2026-12-24", type: "Special Service", start: "7:00 PM", series: "Advent" }));
	assert.match(special.serviceText, /title: 2026-12-24 Special Service\ndate: 2026-12-24\nstart: 7:00 PM\nseries: Advent\n/);
	assert.deepEqual(SERVICE_TYPES, ["Sunday Service", "Prayer and Practice", "Special Service"]);
	assert.throws(() => buildServiceFromTemplate(templateInput({ type: "Brunch" })), /Service type must be one of/);
	assert.throws(() => buildServiceFromTemplate(templateInput({ date: "Nov 22" })), /YYYY-MM-DD/);
});

test("a missing or empty standard order falls back to the built-in one, and missing scripts stay placeholders", () => {
	const missing = buildServiceFromTemplate(templateInput({ templateText: null, templatePath: undefined }));
	assert.match(missing.warnings[0], /not found: used the built-in order/);
	assert.equal(listLines(missing.serviceText).length, 14);
	assert.match(missing.serviceText, /source: built-in standard order/);
	assert.match(missing.serviceText, /- Sermon @Preacher Name \(17 min\)/);

	const empty = buildServiceFromTemplate(templateInput({ templateText: "# Standard order\n\nComing soon." }));
	assert.match(empty.warnings[0], /no list items/);

	const noScripts = buildServiceFromTemplate(templateInput({ hasFile: (path) => path.endsWith("Welcome Script.md") }));
	assert.match(noScripts.serviceText, /- !\[\[[^\]]*Welcome Script\.md\|Welcome\]\] @Name/);
	assert.match(noScripts.serviceText, /\n- Discussion @Preacher Name \(15 min\)\n/);
	assert.match(noScripts.serviceText, /\n- Communion @Pastor Name \(10 min\)\n/);
	assert.equal(noScripts.warnings.length, 2);
});

test("the template keeps frontmatter out, extra and nested lines in, and already linked lines as written", () => {
	const result = buildServiceFromTemplate(templateInput({
		templateText: "---\ntags: template\n---\n# Standard order\n\n1. Welcome @Name (3 min)\n2. Offering @Usher (4 min)\n3. Sermon @Preacher Name (17 min)\n\t- Scripture Reading @Reader\n4. [[Liturgy/Blessing.md|Benediction]] @Pastor (2 min)\n5. Welcome @Name (1 min)\n"
	}));
	assert.deepEqual(result.serviceText.split("\n").filter((line) => /^\s*- /.test(line)), [
		`- ![[${ASSETS}/Welcome Script.md|Welcome]] @Name (3 min)`,
		"- Offering @Usher (4 min)",
		"- Sermon @Preacher Name (17 min)",
		"\t- Scripture Reading @Reader",
		"- [[Liturgy/Blessing.md|Benediction]] @Pastor (2 min)",
		"- Welcome @Name (1 min)" // the weekly script is linked once, on its first slot
	]);
	assert.doesNotMatch(result.serviceText, /tags: template/);
});

test("creating from the template on disk never overwrites an existing setlist", () => {
	const targetVault = mkdtempSync(join(tmpdir(), "sb-template-"));
	const config = {
		sourceVault: targetVault,
		targetVault,
		targetFolder: "Collections/Setlists",
		assetFolder: "Collections/Service Assets",
		templateNote: "Collections/Setlists/Standard Order.md"
	};
	mkdirSync(join(targetVault, "Collections/Setlists"), { recursive: true });
	mkdirSync(join(targetVault, "Collections/Service Assets"), { recursive: true });
	writeFileSync(join(targetVault, config.templateNote), oldTemplate);
	writeFileSync(join(targetVault, "Collections/Service Assets/Welcome Script.md"), "Welcome!");
	writeFileSync(join(targetVault, "Collections/Service Assets/Communion Liturgy.md"), "The table is set.");

	const plan = createTemplatePlan(config, "2026-11-22");
	assert.equal(plan.exists, false);
	assert.ok(!existsSync(plan.service.path), "planning writes nothing");
	assert.deepEqual(plan.warnings, ["Discussion: Collections/Service Assets/Discussion Questions.md not found, left as a placeholder."]);

	applyTemplatePlan(plan);
	const created = readFileSync(join(targetVault, "Collections/Setlists/2026-11-22 Sunday Service.md"), "utf8");
	assert.match(created, /!\[\[Collections\/Service Assets\/Welcome Script\.md\|Welcome\]\]/);
	assert.match(created, /source: Collections\/Setlists\/Standard Order\.md/);
	assert.ok(existsSync(join(targetVault, "Collections/Service Assets/2026-11-22 Sunday Service")));

	// Someone fills it in. A second run must leave every byte alone.
	const edited = created.replace("- Sermon @Preacher Name (17 min)", "- Sermon @Pastor (20 min)");
	writeFileSync(plan.service.path, edited);
	const again = createTemplatePlan(config, "2026-11-22");
	assert.equal(again.exists, true);
	assert.throws(() => applyTemplatePlan(again), /already exists, left untouched/);
	assert.equal(readFileSync(plan.service.path, "utf8"), edited);

	// A different type on the same date is a different setlist.
	applyTemplatePlan(createTemplatePlan(config, "2026-11-22", "Special Service"));
	assert.ok(existsSync(join(targetVault, "Collections/Setlists/2026-11-22 Special Service.md")));
	assert.equal(readFileSync(plan.service.path, "utf8"), edited);
});

test("the service CLI reads --new, --type, --apply, and --config in any order", () => {
	assert.deepEqual(parseArgs(["2026-07-19"]), { date: "2026-07-19", apply: false, isNew: false, type: "Sunday Service", configPath: ".stage-binder-service.local.json" });
	assert.deepEqual(parseArgs(["--new", "--type", "Prayer and Practice", "2026-11-18", "--apply", "--config", "x.json"]),
		{ date: "2026-11-18", apply: true, isNew: true, type: "Prayer and Practice", configPath: "x.json" });
});
