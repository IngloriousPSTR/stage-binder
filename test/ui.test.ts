import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { TFile, WorkspaceLeaf } from "./ui/obsidian-mock";
import { resetDom } from "./ui/setup-dom";

type Deferred<T> = {
	promise: Promise<T>;
	resolve: (value: T) => void;
};

function deferred<T>(): Deferred<T> {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function song(path: string): TFile {
	return new TFile(path);
}

function chartText(title: string, lyric: string): string {
	return `{title: ${title}}\n{key: C}\n[C]${lyric}`;
}

function pluginFor(app: any): any {
	return {
		app,
		settings: {
			autoscrollSpeed: 30,
			chartColumns: 1,
			chordTapDock: false,
			diagramPlacement: "off",
			formDefaultOn: true,
			formHighlight: false,
			formStripPerformance: false,
			formStripPreview: false,
			midiPedal: false,
			perfAdvance: "page",
			performanceColumns: 1,
			performanceZoom: 100,
			perfShowHeader: true,
			perfTheme: "dark",
			perfUpNext: true,
			previewColumns: 1,
			setlistContinuous: false,
			includeChordProInStage: true,
			includeMarkdownInStage: true,
			includePdfInStage: true,
			includeImagesInStage: true
		},
		getStageFileTypes() {
			return {
				chordpro: this.settings.includeChordProInStage,
				markdown: this.settings.includeMarkdownInStage,
				pdf: this.settings.includePdfInStage,
				images: this.settings.includeImagesInStage
			};
		},
		enterPerformanceMode: async () => undefined,
		openChordDock: async () => undefined,
		syncToolboxFile: () => undefined,
		saveSettings: async () => undefined
	};
}

function appWithReads(reads: (file: TFile) => Promise<string> | string): any {
	return {
		vault: {
			on: () => null,
			cachedRead: (file: TFile) => Promise.resolve(reads(file)),
			getResourcePath: (file: TFile) => `app://${file.path}`
		},
		metadataCache: {
			getFileCache: () => ({ links: [], embeds: [] }),
			getFirstLinkpathDest: () => null
		},
		workspace: { requestSaveLayout: () => undefined }
	};
}

test("UI harness provides Obsidian DOM helpers", () => {
	resetDom();
	const root = document.body.createDiv({ cls: "sb-chart-view" });
	root.createEl("button", { text: "Perform" });
	assert.equal(root.querySelector("button")?.textContent, "Perform");
});

test("chart view discards a stale song read", async () => {
	resetDom();
	const oldRead = deferred<string>();
	const newRead = deferred<string>();
	const oldSong = song("Songs/Old.md");
	const newSong = song("Songs/New.md");
	const app = appWithReads((file) => (file.path === oldSong.path ? oldRead.promise : newRead.promise));
	const plugin = pluginFor(app);
	const synced: string[] = [];
	plugin.syncToolboxFile = (file: TFile | null) => synced.push(file?.path ?? "");
	const { ChartView } = await import("../src/ui/chart-view");
	const view = new ChartView(new WorkspaceLeaf(app) as never, plugin);
	document.body.append(view.contentEl);

	const oldRender = view.setFile(oldSong as never);
	const newRender = view.setFile(newSong as never);
	newRead.resolve(chartText("Current Song", "current lyric"));
	await newRender;
	oldRead.resolve(chartText("Old Song", "stale lyric"));
	await oldRender;

	assert.match(view.contentEl.textContent ?? "", /current lyric/);
	assert.doesNotMatch(view.contentEl.textContent ?? "", /stale lyric/);
	assert.equal(view.contentEl.querySelectorAll(".sb-stage-topbar-preview").length, 1);
	assert.equal(view.contentEl.querySelectorAll(".sb-perf-dock").length, 0);
	assert.deepEqual(synced, [oldSong.path, newSong.path]);
});

test("setlist view discards a stale reload", async () => {
	resetDom();
	const oldRead = deferred<string>();
	const newRead = deferred<string>();
	const oldSet = song("Sets/Old Set.md");
	const newSet = song("Sets/New Set.md");
	const oldSong = song("Songs/Old Song.md");
	const newSong = song("Songs/New Song.md");
	const destinations = new Map([
		["Old Song", oldSong],
		["New Song", newSong]
	]);
	const ref = (name: string) => ({
		link: name,
		position: { start: { offset: 0, line: 0, col: 0 }, end: { offset: name.length + 4, line: 0, col: name.length + 4 } }
	});
	const app = appWithReads((file) => {
		if (file.path === oldSet.path) return oldRead.promise;
		if (file.path === newSet.path) return newRead.promise;
		if (file.path === oldSong.path) return chartText("Old Song", "stale set lyric");
		return chartText("Current Song", "current set lyric");
	});
	app.metadataCache.getFileCache = (file: TFile) => ({
		links: [ref(file.path === oldSet.path ? "Old Song" : "New Song")],
		embeds: []
	});
	app.metadataCache.getFirstLinkpathDest = (name: string) => destinations.get(name) ?? null;
	const plugin = pluginFor(app);
	const { SetlistView } = await import("../src/ui/setlist-view");
	const view = new SetlistView(new WorkspaceLeaf(app) as never, plugin);
	document.body.append(view.contentEl);

	const oldReload = view.setFile(oldSet as never);
	const newReload = view.setFile(newSet as never);
	newRead.resolve("[[New Song]]");
	await newReload;
	oldRead.resolve("[[Old Song]]");
	await oldReload;

	assert.equal(view.songs[0]?.file.path, newSong.path);
	assert.match(view.contentEl.textContent ?? "", /current set lyric/);
	assert.doesNotMatch(view.contentEl.textContent ?? "", /stale set lyric/);
});

test("service context and shared chrome preserve the complete service order", async () => {
	resetDom();
	const service = song("Setlists/2026/2026-07-26 Service.md");
	const older = song("Setlists/2026/2026-07-19 Service.md");
	const outside = song("Planning/Service.md");
	const chart = song("Songs/Amazing Grace.chordpro");
	const reading = song("Readings/Prayer.md");
	const score = song("Scores/Anthem.pdf");
	const slide = song("Slides/Welcome.png");
	const source = [
		"---",
		"start: 10:00 AM",
		"---",
		"## Gathering",
		"- Welcome @Heidi (2 min)",
		"- [[Amazing Grace]] in G @Band (3 min)",
		"- [[Prayer]] @Reader (4 min)",
		"- ![[Anthem]] @Piano (5 min)",
		"- ![[Welcome]] @Media (1 min)"
	].join("\n");
	const linked = new Map([
		["Amazing Grace", chart],
		["Prayer", reading],
		["Anthem", score],
		["Welcome", slide]
	]);
	const refs = ["Amazing Grace", "Prayer", "Anthem", "Welcome"].map((link, index) => ({
		link,
		position: {
			start: { offset: 100 + index * 30, line: index + 5, col: 2 },
			end: { offset: 110 + index * 30, line: index + 5, col: link.length + 6 }
		}
	}));
	const app = appWithReads((file) => {
		if (file.path === service.path) return source;
		if (file.path === chart.path) return chartText("Amazing Grace", "Amazing grace");
		if (file.path === reading.path) return "# Prayer\n\nLet us pray.";
		return "";
	});
	app.vault.getMarkdownFiles = () => [outside, older, service];
	app.metadataCache.getFileCache = (file: TFile) => file.path === service.path ? { links: refs, embeds: [] } : { links: [], embeds: [] };
	app.metadataCache.getFirstLinkpathDest = (name: string) => linked.get(name) ?? null;

	const { buildServiceContext, listSetlistFiles } = await import("../src/ui/service-context");
	const context = await buildServiceContext(app, service as never);
	assert.deepEqual(context.entries.map((entry) => entry.kind), ["card", "file", "file", "file", "file"]);
	assert.deepEqual(context.entries.map((entry) => entry.fileKind), [null, "song", "prose", "pdf", "image"]);
	assert.equal(context.rows[0].kind, "divider");
	assert.equal(context.entries[0].item.people[0], "Heidi");
	assert.equal(context.entries[1].label, "G");
	assert.deepEqual(listSetlistFiles(app, "Setlists").map((file) => file.path), [service.path, older.path]);

	const filtered = await buildServiceContext(app, service as never, {
		chordpro: true,
		markdown: false,
		pdf: false,
		images: true
	});
	assert.deepEqual(filtered.entries.map((entry) => entry.kind), ["card", "file", "card", "card", "file"]);
	assert.deepEqual(filtered.entries.map((entry) => entry.fileKind), [null, "song", null, null, "image"]);
	assert.equal(filtered.rows[0].kind, "divider");
	const cardsOnly = await buildServiceContext(app, service as never, {
		chordpro: false,
		markdown: false,
		pdf: false,
		images: false
	});
	assert.ok(cardsOnly.entries.every((entry) => entry.kind === "card" && entry.file === null));

	const { StageChrome } = await import("../src/ui/stage-chrome");
	const host = document.body.createDiv();
	const main = host.createEl("main");
	const selected: number[] = [];
	const chrome = new StageChrome({
		host,
		main,
		surface: "preview",
		services: [service as never],
		context,
		currentIndex: 1,
		title: "Amazing Grace",
		cardsSelectable: false,
		onChooseService: () => undefined,
		onSelectEntry: (_entry, index) => selected.push(index)
	});
	chrome.setTools((panel) => panel.createEl("button", { text: "Tool" }));
	const order = host.querySelector<HTMLButtonElement>('button[aria-label="Open order of service"]')!;
	order.focus();
	order.click();
	const orderDrawer = host.querySelector<HTMLElement>('[aria-label="Order of service"]')!;
	assert.equal(order.getAttribute("aria-expanded"), "true");
	assert.equal(orderDrawer.getAttribute("aria-hidden"), "false");
	assert.equal(main.inert, true);
	assert.equal(orderDrawer.querySelectorAll(".sb-stage-drawer-row").length, 5);
	assert.equal(orderDrawer.querySelectorAll<HTMLButtonElement>(".sb-stage-drawer-row:disabled").length, 1);
	assert.match(orderDrawer.textContent ?? "", /Heidi/);

	const songs = host.querySelector<HTMLButtonElement>('button[aria-label="Open song set"]')!;
	songs.click();
	const songsDrawer = host.querySelector<HTMLElement>('[aria-label="Song set"]')!;
	assert.equal(orderDrawer.getAttribute("aria-hidden"), "true");
	assert.equal(songsDrawer.getAttribute("aria-hidden"), "false");
	assert.equal(songsDrawer.querySelectorAll(".sb-stage-drawer-row").length, 4);
	assert.match(songsDrawer.textContent ?? "", /pdf/i);
	assert.match(songsDrawer.textContent ?? "", /image/i);
	assert.equal(chrome.closeTopLayer(), true);
	assert.equal(main.inert, false);
	assert.equal(songsDrawer.getAttribute("aria-hidden"), "true");
	assert.deepEqual(selected, []);
	host.remove();

	const { ChartView } = await import("../src/ui/chart-view");
	const preview = new ChartView(new WorkspaceLeaf(app) as never, pluginFor(app));
	document.body.append(preview.contentEl);
	await preview.setFile(chart as never, service as never);
	assert.equal(preview.getState().servicePath, service.path);
	preview.contentEl.querySelector<HTMLButtonElement>('button[aria-label="Open tools"]')!.click();
	preview.contentEl.querySelector<HTMLButtonElement>('button[aria-label="Toggle lyrics-only view"]')!.click();
	await settle();
	assert.equal(preview.getState().lyricsOnly, true);
	assert.ok(preview.contentEl.querySelector(".sb-chart.sb-lyrics-only"));
	assert.equal(preview.contentEl.querySelectorAll(".sb-perf-dock").length, 0);
	await preview.onClose();
	preview.contentEl.remove();

	const { PerformanceMode } = await import("../src/ui/performance");
	const mode = new PerformanceMode(pluginFor(app));
	const chartEntry = { file: chart, key: "G", label: "G", line: 5 };
	await mode.open([chartEntry] as never, 0, false, service as never);
	assert.match(document.querySelector(".sb-stage-title")?.textContent ?? "", /Welcome/);
	assert.ok(document.querySelector(".sb-service-card"));
	assert.equal(document.querySelectorAll(".sb-perf-dock-btn").length, 5);
	mode.close();
	await mode.open([chartEntry] as never, 0, false, service as never, 5);
	assert.match(document.querySelector(".sb-stage-title")?.textContent ?? "", /Amazing Grace/);
	assert.match(document.querySelector(".sb-performance")?.textContent ?? "", /Amazing grace/);
	mode.close();
});

test("mixed-format services preserve order, render text, and publish PDF assets", async () => {
	resetDom();
	window.localStorage.removeItem("stage-binder-pdf-layout");
	const service = song("Setlists/Testing/Mixed Format Service.md");
	const chart = song("Songs/ChordPro/Chart.chordpro");
	const convertedChart = song("Songs/ChordPro/Converted Text Song.chordpro");
	const spoken = song("Setlists/Testing/Spoken.md");
	const score = song("Songs/PDF/Score/Piano/Score-Piano-G.pdf");
	const source = [
		"---",
		"date: 2026-07-18",
		"---",
		"- [[Chart]] @Band (3 min)",
		"- [[Converted Text Song]] @Band (3 min)",
		"- [[Spoken]] @Leader (2 min)",
		"- [[Score]] @Piano (4 min)"
	].join("\n");
	const files = new Map([
		["Chart", chart],
		["Converted Text Song", convertedChart],
		["Spoken", spoken],
		["Score", score]
	]);
	const refs = ["Chart", "Converted Text Song", "Spoken", "Score"].map((link, index) => ({
		link,
		position: {
			start: { offset: 100 + index * 100, line: index + 3, col: 2 },
			end: { offset: 100 + index * 100 + link.length + 4, line: index + 3, col: link.length + 6 }
		}
	}));
	const app = appWithReads((file) => {
		if (file.path === service.path) return source;
		if (file.path === chart.path) return chartText("Chart", "chordpro lyric");
		if (file.path === convertedChart.path) return chartText("Converted Text Song", "converted text lyric");
		if (file.path === spoken.path) return "# Spoken\n\n## Leader\nWelcome everyone.";
		return "";
	});
	app.vault.readBinary = async () => new Uint8Array([1, 2, 3]).buffer;
	(globalThis as any).__pdfjsMock = {
		getDocument: () => ({
			promise: Promise.resolve({
				numPages: 2,
				getPage: async () => ({
					getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
					render: () => ({ promise: Promise.resolve() })
				})
			})
		})
	};
	app.metadataCache.getFileCache = (file: TFile) => file.path === service.path ? { links: refs, embeds: [] } : { links: [], embeds: [] };
	app.metadataCache.getFirstLinkpathDest = (name: string) => files.get(name) ?? null;

	const { collectSetlistSongs, renderSongInto } = await import("../src/ui/render-song");
	const entries = await collectSetlistSongs(app, service as never);
	assert.deepEqual(entries.map((entry) => entry.file.path), [chart.path, convertedChart.path, spoken.path, score.path]);
	const filteredEntries = await collectSetlistSongs(app, service as never, {
		chordpro: false,
		markdown: false,
		pdf: true,
		images: false
	});
	assert.deepEqual(filteredEntries.map((entry) => entry.file.path), [score.path]);

	const rendered = document.body.createDiv();
	const plugin = pluginFor(app);
	for (const entry of entries) await renderSongInto(rendered, app, plugin, entry.file as never);
	assert.match(rendered.textContent ?? "", /chordpro lyric/);
	assert.match(rendered.textContent ?? "", /converted text lyric/);
	assert.ok(rendered.querySelector(".sb-prose"));
	assert.ok(rendered.querySelector(".sb-attachment"));
	assert.equal(rendered.querySelectorAll(".sb-pdf-page").length, 2);
	const previewReader = rendered.querySelector<HTMLElement>(".sb-pdf-reader")!;
	assert.ok(previewReader.classList.contains("is-vertical"));
	previewReader.querySelector<HTMLButtonElement>(".sb-pdf-layout")!.click();
	assert.ok(previewReader.classList.contains("is-horizontal"));

	const { buildPublishBundle } = await import("../src/ui/publish");
	const bundle = await buildPublishBundle(app, service as never);
	assert.deepEqual(bundle.set.elements.map((element) => element.type), ["song", "song", "prose", "pdf"]);
	assert.equal(bundle.assets.length, 1);
	assert.equal(bundle.assets[0].contentType, "application/pdf");
	assert.deepEqual(bundle.warnings, []);

	const { PerformanceMode } = await import("../src/ui/performance");
	const mode = new PerformanceMode(plugin);
	await mode.open(entries as never, 0, false, service as never);
	const next = document.querySelector<HTMLButtonElement>('[data-action="element-next"]');
	assert.ok(next);
	assert.match(document.querySelector(".sb-stage-title")?.textContent ?? "", /Chart/);
	next.click();
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.match(document.querySelector(".sb-stage-title")?.textContent ?? "", /Converted Text Song/);
	next.click();
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.match(document.querySelector(".sb-stage-title")?.textContent ?? "", /Spoken/);
	next.click();
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.match(document.querySelector(".sb-stage-title")?.textContent ?? "", /Score/);
	assert.ok(document.querySelector(".sb-performance .sb-attachment"));
	assert.ok(document.querySelector(".sb-performance .sb-pdf-reader.is-horizontal"));
	assert.match(document.querySelector(".sb-performance .sb-pdf-status")?.textContent ?? "", /Page 1 of 2/);
	await mode.next();
	assert.match(document.querySelector(".sb-performance .sb-pdf-status")?.textContent ?? "", /Page 2 of 2/);
	mode.close();
});

test("performance mode does not open a ghost overlay from stale work", async () => {
	resetDom();
	const oldSourceRead = deferred<string>();
	const oldSource = song("Sets/Old Service.md");
	const oldSong = song("Songs/Old.md");
	const newSong = song("Songs/New.md");
	const app = appWithReads((file) => {
		if (file.path === oldSource.path) return oldSourceRead.promise;
		if (file.path === oldSong.path) return chartText("Old Song", "stale stage lyric");
		return chartText("Current Song", "current stage lyric");
	});
	const plugin = pluginFor(app);
	const { PerformanceMode } = await import("../src/ui/performance");
	const mode = new PerformanceMode(plugin);
	const entry = (file: TFile) => ({ file, key: null, label: null });

	const oldOpen = mode.open([entry(oldSong) as never], 0, false, oldSource as never);
	const newOpen = mode.open([entry(newSong) as never], 0, false, null);
	await newOpen;
	oldSourceRead.resolve("- [[Old]] (3 min)");
	await oldOpen;

	assert.equal(document.querySelectorAll(".sb-performance").length, 1);
	assert.match(document.body.textContent ?? "", /current stage lyric/);
	mode.close();
});

test("performance mode cycles the live chart column layout", async () => {
	resetDom();
	const file = song("Songs/Columns.md");
	const app = appWithReads(() => chartText("Columns", "column test lyric"));
	const plugin = pluginFor(app);
	const { PerformanceMode } = await import("../src/ui/performance");
	const mode = new PerformanceMode(plugin);
	await mode.open([{ file, key: null, label: null }] as never, 0, false, null);

	const tools = document.querySelector<HTMLButtonElement>('button[aria-label="Open tools"]');
	assert.ok(tools);
	tools.click();
	const button = document.querySelector<HTMLButtonElement>('button[aria-label="2 columns"]');
	assert.ok(button);
	button.click();
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.ok(document.querySelector(".sb-performance .sb-chart.sb-cols-2"));
	mode.close();
});

test("accessibility and narrow-screen CSS contracts remain in the plugin stylesheet", () => {
	const css = readFileSync("styles.css", "utf8");
	const hover = readFileSync("src/ui/hover.ts", "utf8");
	assert.match(css, /:focus-visible\s*\{/);
	assert.match(css, /button\.sb-stage-icon-btn\s*>\s*svg\s*\{[\s\S]*?width:\s*20px;[\s\S]*?height:\s*20px;/);
	assert.match(css, /@media\s*\(pointer:\s*coarse\)[\s\S]*?button\.sb-stage-icon-btn\s*>\s*svg\s*\{[\s\S]*?width:\s*24px;[\s\S]*?height:\s*24px;/);
	assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.sb-chord-dock\s*\{[\s\S]*?transition:\s*none/);
	assert.match(css, /@media\s+screen\s+and\s+\(max-width:\s*700px\)[\s\S]*?\.sb-performance \.sb-perf-columns[\s\S]*?display:\s*none/);
	assert.match(css, /@media\s+screen\s+and\s+\(max-width:\s*700px\)[\s\S]*?\.sb-chart\.sb-cols-2[\s\S]*?\.sb-chart\.sb-cols-3[\s\S]*?column-count:\s*1/);
	assert.match(css, /\.cm-tooltip\.sb-hover-tooltip-host\s*\{/);
	assert.doesNotMatch(css, /:has\(/);
	assert.doesNotMatch(css, /!important/);
	assert.match(hover, /mount: \(\) => dom\.parentElement\?\.classList\.add\("sb-hover-tooltip-host"\)/);
});

test("print notes break one song per page and keep each chord line whole", () => {
	const css = readFileSync("styles.css", "utf8");
	const share = readFileSync("src/core/share.ts", "utf8");
	const main = readFileSync("src/main.ts", "utf8");
	// The break is attached to the song heading, once per song after the first.
	assert.match(css, /\.sb-print-song-page\s*\{[^}]*break-before:\s*page;[^}]*page-break-before:\s*always;/);
	// On screen the heading is just the gap between songs.
	assert.match(css, /\.sb-print-song\s*\{\s*margin-top:\s*1em;/);
	// The break must not cancel itself, and the heading must not ask Chrome to
	// keep it with the chart, which strands it on its own page.
	assert.doesNotMatch(css, /sb-print-song[^{]*:last-child/);
	assert.doesNotMatch(css, /\.sb-print-song \{[^}]*break-after/);
	// The atomic unit is the chord/lyric row. A song body is one .paragraph, so
	// avoiding breaks inside it made the whole song jump off its own heading.
	assert.match(css, /\.sb-chart \.row\s*\{[^}]*break-inside:\s*avoid;[^}]*page-break-inside:\s*avoid;/);
	assert.doesNotMatch(css, /\.sb-chart \.paragraph \{[^}]*break-inside/);
	// A section label travels with its first chord line instead of ending a page.
	assert.match(css, /\.sb-chart \.comment,\s*\n\s*\.sb-chart h3\.label\s*\{[^}]*break-after:\s*avoid;[^}]*page-break-after:\s*avoid;/);
	assert.match(share, /export function printSongLines/);
	assert.match(share, /export function stripTitleDirective/);
	assert.match(main, /printSongLines\(\{ title: entry\.file\.basename, keyLabel, text \}, i > 0\)/);
});

test("plugin settings provide vault folder search and stage file-type controls", () => {
	const settings = readFileSync("src/ui/settings.ts", "utf8");
	const main = readFileSync("src/main.ts", "utf8");
	assert.match(settings, /class FolderSuggest extends AbstractInputSuggest<TFolder>/);
	assert.match(settings, /"Songs folder"/);
	assert.match(settings, /"Setlists folder"/);
	assert.match(settings, /"Stage file types"/);
	assert.doesNotMatch(settings, /setDynamicTooltip/);
	for (const label of ["ChordPro", "Markdown", "PDF", "Images"]) {
		assert.match(settings, new RegExp(`stageType\\("${label}"`));
	}
	for (const key of ["includeChordProInStage", "includeMarkdownInStage", "includePdfInStage", "includeImagesInStage"]) {
		assert.match(main, new RegExp(`${key}: true`));
	}
});

test("new Markdown songs use blank form metadata and canonical section labels", () => {
	const main = readFileSync("src/main.ts", "utf8");
	assert.match(main, /"form: ",\s*"---"/);
	assert.match(main, /"\{comment: Verse 1\}"/);
	assert.match(main, /else if \(name === "form"\) fm\[name\] = ""/);
	assert.match(main, /songLibraryFolderForExtension\(this\.settings\.songsFolder, "md"\)/);
	const importer = readFileSync("src/ui/import-modal.ts", "utf8");
	assert.equal((importer.match(/songLibraryFolderForExtension\(this\.folder,/g) ?? []).length, 2);
	assert.match(importer, /Songs root folder[\s\S]*routed into its Text or ChordPro subfolder/);
});

// --- Web stage app (web/public/index.html) ----------------------------------
// The stage page is one self-contained file. These tests load its real markup
// and run its real inline script in happy-dom against a mocked set API.

const stageHtml = (): string => readFileSync("web/public/index.html", "utf8");
const stageBody = (html: string): string => html.match(/<body[^>]*>([\s\S]*?)<script>/)?.[1] ?? "";
const stageScript = (html: string): string =>
	Array.from(html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)).at(-1)?.[1] ?? "";

type StageBoot = {
	path?: string;
	payload: unknown;
	status?: number;
	requests?: string[];
	core?: Record<string, unknown>;
	/** What /api/sets answers; omitted means the index is unavailable (404). */
	sets?: unknown;
};

/** Boot the stage page the way a browser does: markup, globals, then the script. */
async function bootStage(options: StageBoot): Promise<void> {
	resetDom();
	window.history.replaceState(null, "", options.path ?? "/");
	try {
		for (const storage of [window.localStorage, window.sessionStorage]) {
			for (let index = storage.length - 1; index >= 0; index--) {
				const key = storage.key(index);
				if (key && /^st-stage-(?:set:|sets$|session|reloaded)/.test(key)) storage.removeItem(key);
			}
		}
	} catch {
		// Storage is deliberately broken in one test; the page must cope on its own.
	}
	const html = stageHtml();
	document.documentElement.dataset.theme = "dark"; // the page's <html data-theme="dark">
	document.body.innerHTML = stageBody(html);
	Object.defineProperty(globalThis, "location", { value: window.location, configurable: true });
	Object.defineProperty(globalThis, "requestAnimationFrame", { value: () => 1, configurable: true });
	Object.defineProperty(globalThis, "cancelAnimationFrame", { value: () => undefined, configurable: true });
	Object.defineProperty(globalThis, "ChordProCore", {
		value: options.core ?? {
			transposeChord: (symbol: string) => symbol,
			transposeKeyName: (key: string) => key,
			chordToNashville: (symbol: string) => symbol
		},
		configurable: true
	});
	const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
	Object.defineProperty(globalThis, "ChordProMarkdown", {
		value: {
			renderMarkdown: (source: string) => `<p>${escape(source)}</p>`,
			sanitizeHtml: (source: string) => source,
			mountMarkdown: (host: HTMLElement, source: string) => { host.innerHTML = `<p class="say">${escape(source)}</p>`; }
		},
		configurable: true
	});
	const status = options.status ?? 200;
	Object.defineProperty(globalThis, "fetch", {
		value: async (src: string) => {
			options.requests?.push(src);
			if (src === "/api/sets") {
				return options.sets
					? { ok: true, status: 200, headers: { get: () => null }, json: async () => options.sets }
					: { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) };
			}
			return { ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => options.payload };
		},
		configurable: true
	});
	new Function(stageScript(html))();
	await settle();
	await settle();
}

const homeRows = (): HTMLButtonElement[] => Array.from(document.querySelectorAll<HTMLButtonElement>("#homeOrder .row"));
const stageView = (): string => document.body.dataset.view ?? "";

test("web stage uses the shared core without a legacy music engine", () => {
	const html = stageHtml();
	assert.match(html, /ChordProCore\.transposeChord\(/);
	assert.match(html, /ChordProCore\.transposeKeyName\(/);
	assert.match(html, /ChordProCore\.chordToNashville\(/);
	assert.doesNotMatch(html, /\bfunction trChord\b|\bfunction nashChord\b/);
	assert.match(readFileSync("web/public/sw.js", "utf8"), /"\/chordpro-core\.js"/);
	assert.match(html, /if\(el\.type==='image'\)[\s\S]*image\.src = assetUrl\(el\.src\)/);
});

test("web stage loads the shared core with static markup", () => {
	const html = stageHtml();
	assert.match(html, /<script src="\/chordpro-core\.js"><\/script>/);
	assert.doesNotMatch(html, /document\.write/);
});

test("web stage never waits on a third party to paint", () => {
	const html = stageHtml();
	assert.doesNotMatch(html, /fonts\.googleapis\.com|fonts\.gstatic\.com/);
	assert.doesNotMatch(html, /<link[^>]+rel="stylesheet"/);
	for (const font of ["cinzel-latin.woff2", "montserrat-latin.woff2", "montserrat-italic-latin.woff2"]) {
		assert.match(html, new RegExp(`url\\('/fonts/${font}'\\)`));
		assert.ok(readFileSync(`web/public/fonts/${font}`).subarray(0, 4).toString() === "wOF2");
	}
	assert.match(html, /font-display:swap/);
	// Published strings are data: the page builds them with textContent, never as markup.
	assert.doesNotMatch(html, /innerHTML = `/);
	assert.doesNotMatch(html, /innerHTML\s*=\s*el\.(?:title|note|host|kind)/);
});

test("web stage is dark first, with light as a saved choice and AA-safe tokens", () => {
	const html = stageHtml();
	assert.match(html, /<html lang="en" data-theme="dark">/);
	assert.match(html, /localStorage\.getItem\('st-stage-theme'\)==='light'/);
	assert.match(html, /:root\[data-theme="light"\] \{/);
	assert.match(html, /<meta name="theme-color" content="#000000">/);
	assert.match(html, /prefers-reduced-motion:reduce/);

	// WCAG contrast for the colors that carry reading text, in both themes.
	const luminance = (hex: string) => {
		const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
			.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
		return 0.2126 * r + 0.7152 * g + 0.0722 * b;
	};
	const contrast = (a: string, b: string) => {
		const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
		return (hi + 0.05) / (lo + 0.05);
	};
	const token = (name: string) => html.match(new RegExp(`${name}:(#[0-9a-f]{6})`))?.[1] ?? "";
	const black = "#000000", paper = token("--st-paper"), ink = token("--st-ink-900");
	assert.ok(contrast(paper, black) >= 15, "lyrics on the dark stage");
	assert.ok(contrast(token("--st-teal-light"), black) >= 7, "chords on the dark stage");
	assert.ok(contrast(ink, paper) >= 15, "lyrics on the light stage");
	assert.ok(contrast(token("--st-teal-deep"), paper) >= 4.5, "chords on the light stage");
	assert.ok(contrast(token("--st-ink-500"), paper) >= 4.5, "muted text on the light stage");
	assert.ok(contrast("#666666", paper) >= 4.5, "faint text on the light stage");
	assert.ok(contrast(black, token("--st-teal-light")) >= 7, "primary button label, dark");
	assert.ok(contrast("#ffffff", token("--st-teal-deep")) >= 4.5, "primary button label, light");
});

test("web stage chrome keeps one drawer, one tools sheet, and paired navigation", () => {
	const html = stageHtml();
	const header = html.match(/<header class="topbar">([\s\S]*?)<\/header>/)?.[1] ?? "";
	assert.ok(header.indexOf('id="orderBtn"') < header.indexOf('class="now"'));
	assert.ok(header.indexOf('id="moreBtn"') > header.indexOf('id="keyBtn"'));
	assert.equal((html.match(/id="orderBtn"/g) ?? []).length, 1);
	assert.equal((html.match(/class="drawer"/g) ?? []).length, 1);
	assert.match(header, /id="orderBtn"[^>]*aria-controls="orderDrawer"[^>]*aria-expanded="false"/);
	assert.match(header, /id="moreBtn"[^>]*aria-controls="morePanel"[^>]*aria-expanded="false"/);
	assert.match(html, /id="orderDrawer" role="dialog" aria-modal="true"/);
	assert.match(html, /id="morePanel" role="dialog" aria-modal="true"/);
	// Every performance action exists twice: the top bar (wide) and the dock (thumb reach).
	for (const action of ["element-prev", "section-prev", "autoscroll", "section-next", "element-next"]) {
		assert.equal((html.match(new RegExp(`data-action="${action}"`, "g")) ?? []).length, 2);
	}
	assert.match(html, /function setDrawer[\s\S]*?aria-expanded/);
	assert.match(html, /function syncScrollButtons[\s\S]*aria-pressed/);
	// Icon-only buttons all carry a name.
	for (const button of html.match(/<button class="tb-btn"[^>]*>/g) ?? []) assert.match(button, /aria-label="/);
});

test("web stage declares its responsive layouts, tap targets, and safe-area clearance", () => {
	const html = stageHtml();
	assert.match(html, /@media \(orientation:landscape\) and \(min-width:700px\), \(min-width:1200px\)\{\s*\.tb-nav \{ display:inline-flex; \}\s*\.dock \{ display:none; \}/);
	assert.match(html, /@media \(min-width:600px\) and \(max-width:1199px\) and \(orientation:portrait\)/);
	assert.match(html, /@media \(max-width:599px\)/);
	assert.match(html, /@media \(min-width:600px\)\{\s*\.sheet \{/);
	assert.match(html, /max-height:calc\(100dvh[^;]+safe-area-inset-bottom/);
	assert.match(html, /id="chartToolsHeading">Key</);
	assert.match(html, /id="readingToolsHeading">Reading</);
	assert.match(html, /id="displayToolsHeading">Display</);
	assert.match(html, /\.dock \{[\s\S]*?env\(safe-area-inset-bottom\)/);
	assert.match(html, /\.topbar \{[\s\S]*?env\(safe-area-inset-top\)/);
	assert.match(html, /env\(safe-area-inset-left\)/);
	assert.match(html, /env\(safe-area-inset-right\)/);
	assert.match(html, /\.sections\.cols-3, \.prose\.cols-3 \{ column-count:2; \}/);
	assert.match(html, /\.sections\.cols-2, \.sections\.cols-3, \.prose\.cols-2, \.prose\.cols-3 \{ column-count:1; \}/);
	// 48px minimum for everything a player taps mid-song.
	assert.match(html, /\.tb-btn \{[\s\S]*?width:48px; height:48px/);
	assert.match(html, /\.dock-btn \{[\s\S]*?min-width:48px; height:56px/);
	assert.match(html, /\.choice \{[\s\S]*?min-width:52px; min-height:48px/);
	assert.match(html, /\.row \{[\s\S]*?min-height:64px/);
	assert.match(html, /\.pdf-control \{[\s\S]*?min-width:48px; height:48px/);
	assert.match(html, /id="pageStatus" aria-hidden="true"/);
	assert.match(html, /id="pageAnnouncement" role="status" aria-live="polite" aria-atomic="true"/);
	assert.match(html, /\.stage\.focus-hidden \.page-status:not\(\.is-recent\)/);
	assert.match(html, /\.scroll\.is-paged\.is-section-advance \{ touch-action:pan-y; \}/);
	assert.match(html, /document\.fonts\?\.ready\.then/);
	assert.match(html, /pageObserver\.observe\(scroll\); pageObserver\.observe\(chartEl\)/);
	assert.match(html, /querySelectorAll\('\.section-label, \.prose > \*'\)/);
	assert.match(html, /--text-scale:1;[\s\S]*font-size:calc\(var\(--chart-base\) \* var\(--text-scale\)\)/);
	assert.match(html, /@media print[\s\S]*?\.print-set[\s\S]*?display:block !important/);
	assert.match(html, /\.print-element \{[^}]*break-before:page;[^}]*page-break-before:always;/);
	assert.match(html, /\.print-element \.sections\.cols-2, \.print-element \.prose\.cols-2 \{ column-count:2 !important; \}/);
	assert.doesNotMatch(html, /\.print-element [^\n]*cols-3[^\n]*column-count:3/);
	assert.match(html, /data-print-scope="order" href="\?print=order" target="_blank" rel="noopener"/);
	assert.match(html, /data-print-scope="songs" href="\?print=songs" target="_blank" rel="noopener"/);
	assert.match(html, /\.print-preview-controls[\s\S]*?position:sticky/);
	assert.match(html, /@media print[\s\S]*?\.print-preview-controls \{ display:none !important; \}/);
	assert.match(html, /navigator\.share/);
	assert.match(html, /navigator\.clipboard\?\.writeText/);
	assert.match(html, /\.pdf-reader-host[\s\S]*?print-attachment/);
});

test("device rehearsal fixture is unlisted, synthetic, isolated, and offline-capable", () => {
	const html = stageHtml();
	const worker = readFileSync("web/src/index.ts", "utf8");
	const serviceWorker = readFileSync("web/public/sw.js", "utf8");
	const fixture = JSON.parse(readFileSync("web/public/device-test-set.json", "utf8"));
	const pdf = readFileSync("web/public/device-test-pages.pdf");
	assert.equal(fixture.schemaVersion, 2);
	assert.match(fixture.service.title, /Not Live/);
	assert.deepEqual(fixture.elements.map((element: { type: string }) => element.type), ["card", "song", "prose", "prose", "chords", "pdf"]);
	const songText = JSON.stringify(fixture.elements[1]);
	for(let marker = 1; marker <= 40; marker++) assert.match(songText, new RegExp(String(marker).padStart(2, "0")));
	assert.match(fixture.elements[2].markdown, /## Reading marker M01/);
	assert.ok(Array.isArray(fixture.elements[3].body));
	assert.equal(fixture.elements[5].src, "device-test-pages.pdf");
	assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
	assert.match(html, /const DEVICE_TEST = \/\^\\\/device-test/);
	assert.match(html, /st-stage-layout-device-test/);
	assert.match(worker, /key === "device-test"[\s\S]*device-test-set\.json/);
	assert.match(worker, /\^\\\/device-test/);
	assert.match(serviceWorker, /url\.pathname\.startsWith\("\/api\/"\)/);
	assert.match(serviceWorker, /"\/api\/set\/device-test"/);
	assert.match(serviceWorker, /"\/device-test-pages\.pdf"/);
});

test("service worker keeps the app and the set in separate caches and is stamped from source", () => {
	const source = readFileSync("web/src/sw.js", "utf8");
	const built = readFileSync("web/public/sw.js", "utf8");
	const html = stageHtml();
	assert.match(built, /^\/\/ GENERATED by scripts\/build-sw\.mjs/);
	assert.match(built, /const VERSION = "[0-9a-f]{12}";/);
	assert.doesNotMatch(built.replace(/SOURCE FILE[\s\S]*?there\./, ""), /__[A-Z]+__/);
	assert.match(source, /const DATA = "st-stage-data-v1";/);
	assert.match(html, /const DATA_CACHE = 'st-stage-data-v1';/);
	// An app update must never delete the cached set or its PDFs.
	assert.match(source, /key\.startsWith\("st-stage-"\) && key !== SHELL && key !== DATA/);
	// A deploy without the gitignored brand images still installs.
	assert.match(source, /OPTIONAL\.map\(\(url\) => cache\.add\([^\n]*\.catch\(\(\) => \{\}\)\)/);
	assert.match(source, /headers\.set\("X-Stage-Cache", "1"\)/);
	for (const required of ["/", "/chordpro-core.js", "/markdown.js", "/pdf-reader.js", "/fonts/montserrat-latin.woff2", "/vendor/pdfjs/pdf.min.mjs"]) {
		assert.ok(built.includes(JSON.stringify(required)), required);
	}
	// The page never reloads under a player mid-song.
	assert.match(html, /if\(view==='stage'\) pendingReload = true;/);
});

test("web stage uses PDF.js for responsive notation and lists PDFs with songs", () => {
	const html = stageHtml();
	const reader = readFileSync("web/public/pdf-reader.js", "utf8");
	const build = readFileSync("web/scripts/build-pdf.mjs", "utf8");
	const pkg = JSON.parse(readFileSync("web/package.json", "utf8"));
	assert.equal(pkg.dependencies["pdfjs-dist"], "6.1.200");
	assert.match(build, /legacy["'], "build["'], "pdf\.min\.mjs/);
	assert.match(build, /pdf\.worker\.min\.mjs/);
	assert.match(reader, /from "\/vendor\/pdfjs\/pdf\.min\.mjs"/);
	assert.match(reader, /GlobalWorkerOptions\.workerSrc/);
	assert.match(reader, /pdfjs\.getDocument/);
	assert.match(reader, /IntersectionObserver/);
	assert.match(reader, /is-horizontal/);
	assert.match(reader, /is-vertical/);
	assert.match(reader, /const LAYOUT_KEY = "st-stage-pdf-layout-v2"/);
	assert.match(reader, /return "vertical"/);
	assert.doesNotMatch(reader, /localStorage\.getItem\("st-stage-pdf-layout"\)/);
	assert.match(reader, /cps-pdf-step/); // the web app keeps its own event names
	// Night pages follow the stage theme until the player chooses otherwise.
	assert.match(reader, /const NIGHT_KEY = "st-stage-pdf-night"/);
	assert.match(reader, /dataset\.theme !== "light"/);
	assert.match(html, /\.pdf-reader\.is-night \.pdf-page canvas \{ filter:invert/);
	// A PDF lists with the songs unless the set marks its row as a spoken one (a sermon script, say).
	assert.match(html, /const isSongSetElement = \(el, index\)=> hasChart\(el\) \|\| \(el\.type==='pdf' && pdfIsSong\(el, index\)\)/);
	assert.match(html, /if\(!Array\.isArray\(SET\?\.songRows\)\) return true;/);
	assert.match(html, /if\(songsOnly && !isSongSetElement\(el, index\)\) return;/);
	assert.match(html, /h\('span','key-chip is-file','PDF'\)/);
	assert.match(html, /scope !== 'songs' \|\| isSongSetElement\(el,index\)/);
});

test("web stage synchronizes responsive controls, sharing, and full-set printing", async () => {
	Object.defineProperty(window, "innerWidth", { value: 1180, configurable: true });
	Object.defineProperty(window, "innerHeight", { value: 820, configurable: true });
	window.localStorage.setItem("st-stage-layout", JSON.stringify({
		service: "2026-07-12|Previous Service", scale: 125, columns: { 6: 1 }
	}));
	const fontsReady = deferred<void>();
	let fontLoadingDone: (() => void) | undefined;
	Object.defineProperty(document, "fonts", {
		value: {
			ready: fontsReady.promise,
			addEventListener: (name: string, handler: () => void) => { if(name === "loadingdone") fontLoadingDone = handler; }
		},
		configurable: true
	});
	let resizePageLayout: (() => void) | undefined;
	const observedForLayout = new Set<Element>();
	class TestResizeObserver {
		constructor(callback: () => void) { resizePageLayout = callback; }
		observe(target: Element) { observedForLayout.add(target); }
	}
	Object.defineProperty(window, "ResizeObserver", { value: TestResizeObserver, configurable: true });
	let sharedUrl = "";
	Object.defineProperty(navigator, "share", {
		value: async (data: { url?: string }) => { sharedUrl = data.url ?? ""; },
		configurable: true
	});
	Object.defineProperty(window, "print", { value: () => undefined, configurable: true });
	const elements = [
		...Array.from({ length: 5 }, (_, index) => ({
			type: "card", kind: "Service", title: `Element ${index + 1}`,
			time: "10:00", mins: "2m", host: "Host", note: "Note"
		})),
		{
			type: "prose", kind: "Liturgy", title: "Reading", time: "10:08", mins: "2m",
			host: "Reader", body: [["Reader", "A legacy reading.", false]]
		},
		{
			type: "song", kind: "Song", title: "Test Song", time: "10:10", mins: "3m",
			host: "Band", artist: "Artist", key: "C", tempo: "4/4", rights: "",
			columns: 3,
			sections: [
				{ label: "Verse", lines: Array.from({ length: 36 }, (_, index) => [[index === 0 ? "Cmaj13(#11)/G#" : "C", `Wrapped lyric line ${index + 1}`]]) },
				{ label: "Chorus", lines: [[["F", "Another line"]]] },
				{ label: "Bridge", lines: [[["G", "Final line"]]] }
			]
		}
	];
	await bootStage({
		payload: {
			generatedAt: "fixed",
			service: { title: "Test Stage", date: "July 19th, 2026", series: "The Lectionary" },
			elements
		}
	});

	// A set opens on the overview: the whole service at a glance, songs with keys.
	assert.equal(stageView(), "home");
	assert.equal(document.getElementById("heroTitle")?.textContent, "Test Stage");
	assert.match(document.getElementById("heroMeta")?.textContent ?? "", /July 19th, 2026 · 7 items · 1 song/);
	assert.equal(homeRows().length, 7);
	assert.equal(document.querySelectorAll("#homeSongs .row").length, 1);
	assert.equal(document.querySelector("#homeSongs .key-chip")?.textContent, "C");
	const storedDefault = JSON.parse(window.localStorage.getItem("st-stage-layout") ?? "null");
	assert.equal(storedDefault.service, "July 19th, 2026|Test Stage");
	assert.equal(storedDefault.scale, 100);
	assert.deepEqual(storedDefault.columns, {});
	assert.equal(storedDefault.reading, "scroll");
	assert.equal(storedDefault.advance, "section");

	const chart = document.getElementById("chart") as HTMLElement;
	const morePanel = document.getElementById("morePanel") as HTMLElement;
	const chartTools = morePanel.querySelector(".chart-tools") as HTMLElement;
	const readingTools = morePanel.querySelector(".reading-tools") as HTMLElement;
	document.getElementById("startBtn")!.click();
	assert.equal(stageView(), "stage");
	assert.equal(document.querySelector("#chart .elem-title")?.textContent, "Element 1");
	assert.equal(document.getElementById("nowTitle")?.textContent, "Element 1");
	assert.match(document.getElementById("upnext")?.textContent ?? "", /Up next.*Element 2/);
	assert.equal(chartTools.hidden, true);
	assert.equal(readingTools.hidden, true);
	assert.equal((document.getElementById("keyBtn") as HTMLElement).hidden, true);
	assert.equal(chart.style.getPropertyValue("--text-scale"), "1");

	const smaller = document.querySelector<HTMLButtonElement>('[data-scale="smaller"]')!;
	const reset = document.querySelector<HTMLButtonElement>('[data-scale="reset"]')!;
	const larger = document.querySelector<HTMLButtonElement>('[data-scale="larger"]')!;
	smaller.click(); smaller.click(); smaller.click();
	assert.equal(reset.textContent, "70%");
	assert.equal(chart.style.getPropertyValue("--text-scale"), "0.7");
	assert.equal(smaller.disabled, true);
	reset.click();
	assert.equal(reset.textContent, "100%");
	for(let i = 0; i < 7; i++) larger.click();
	assert.equal(reset.textContent, "170%");
	assert.equal(larger.disabled, true);
	reset.click();

	// The end of each element offers the next one.
	(document.querySelector("#chart .next-tile") as HTMLButtonElement).click();
	assert.equal(document.querySelector("#chart .elem-title")?.textContent, "Element 2");

	const orderRows = homeRows();
	orderRows[5].click();
	assert.match(document.querySelector("#chart .prose")?.textContent ?? "", /legacy reading/);
	assert.equal(chartTools.hidden, true);
	assert.equal(readingTools.hidden, false);
	orderRows[6].click();
	assert.equal(chartTools.hidden, false);
	assert.equal(readingTools.hidden, false);
	assert.equal((document.getElementById("keyBtn") as HTMLElement).hidden, false);
	assert.equal(document.getElementById("keyChip")?.textContent, "C");
	assert.ok(document.querySelector("#chart .sections.cols-3"));
	assert.equal(chart.querySelectorAll(".line").length, 38);
	assert.match(chart.textContent ?? "", /Cmaj13\(#11\)\/G#/);
	assert.equal(chart.querySelectorAll(".section.is-chorus").length, 1);
	assert.match(document.getElementById("upnext")?.textContent ?? "", /Last item/);
	assert.match(document.querySelector("#chart .next-end")?.textContent ?? "", /End of the service/);
	const oneColumn = document.querySelector<HTMLButtonElement>('[data-columns="1"]')!;
	oneColumn.click();
	assert.ok(document.querySelector("#chart .sections:not(.cols-2):not(.cols-3)"));
	orderRows[0].click();
	orderRows[6].click();
	assert.ok(document.querySelector("#chart .sections:not(.cols-2):not(.cols-3)"));
	const threeColumns = document.querySelector<HTMLButtonElement>('[data-columns="3"]')!;
	threeColumns.click();
	Object.defineProperty(window, "innerWidth", { value: 820, configurable: true });
	Object.defineProperty(window, "innerHeight", { value: 1180, configurable: true });
	window.dispatchEvent(new Event("orientationchange"));
	await settle();
	assert.ok(document.querySelector("#chart .sections.cols-2"));
	assert.equal(threeColumns.hidden, true);
	Object.defineProperty(window, "innerWidth", { value: 834, configurable: true });
	Object.defineProperty(window, "innerHeight", { value: 1194, configurable: true });
	window.dispatchEvent(new Event("orientationchange"));
	await settle();
	assert.ok(document.querySelector("#chart .sections.cols-2"));
	assert.equal(JSON.parse(window.localStorage.getItem("st-stage-layout") ?? "null").columns[6], 3);

	const scroll = document.getElementById("scroll") as HTMLElement;
	Object.defineProperty(scroll, "clientWidth", { value: 800, configurable: true });
	Object.defineProperty(scroll, "clientHeight", { value: 900, configurable: true });
	let chartScrollWidth = 1600;
	Object.defineProperty(chart, "scrollWidth", { get: () => chartScrollWidth, configurable: true });
	const labels = Array.from(chart.querySelectorAll<HTMLElement>(".section-label"));
	labels.forEach((label, index) => Object.defineProperty(label, "getBoundingClientRect", {
		value: () => ({ left: 100 + index * 800 - scroll.scrollLeft, right: 140 + index * 800 - scroll.scrollLeft, top: 100, bottom: 120, width: 40, height: 20, x: 0, y: 0, toJSON: () => ({}) }),
		configurable: true
	}));
	const pageReading = document.querySelector<HTMLButtonElement>('[data-reading="page"]')!;
	const scrollReading = document.querySelector<HTMLButtonElement>('[data-reading="scroll"]')!;
	const pageAdvance = document.querySelector<HTMLButtonElement>('[data-advance="page"]')!;
	pageReading.click();
	pageAdvance.click();
	await settle();
	assert.ok(scroll.classList.contains("is-paged"));
	assert.ok(document.querySelector(".stage")?.classList.contains("is-paged"));
	assert.equal(document.getElementById("pageStatus")?.textContent, "Page 1 of 2");
	assert.equal(document.getElementById("pageInline")?.textContent, "1 / 2");
	assert.equal(document.getElementById("pageStatus")?.getAttribute("aria-hidden"), "true");
	assert.equal(document.querySelectorAll("#pageStops .page-stop").length, 2);
	assert.ok(observedForLayout.has(scroll));
	assert.ok(observedForLayout.has(chart));
	assert.ok(Array.from(document.querySelectorAll<HTMLButtonElement>('[data-action="autoscroll"]')).every((button) => button.disabled));
	chartScrollWidth = 2401;
	fontsReady.resolve();
	await Promise.resolve();
	await settle();
	assert.equal(document.getElementById("pageStatus")?.textContent, "Page 1 of 3");
	assert.equal(document.querySelectorAll("#pageStops .page-stop").length, 3);
	fontLoadingDone?.();
	await settle();
	document.querySelector<HTMLButtonElement>('[data-action="section-next"]')!.click();
	assert.equal(scroll.scrollLeft, 800);
	assert.equal(document.getElementById("pageStatus")?.textContent, "Page 2 of 3");
	assert.equal(document.getElementById("pageAnnouncement")?.textContent, "Page 2 of 3");
	document.querySelector<HTMLButtonElement>('[data-action="section-next"]')!.click();
	assert.equal(scroll.scrollLeft, 1600);
	chartScrollWidth = 1600;
	resizePageLayout?.();
	await settle();
	assert.equal(scroll.scrollLeft, 800);
	assert.equal(document.getElementById("pageStatus")?.textContent, "Page 2 of 2");
	document.querySelector<HTMLButtonElement>('[data-action="section-prev"]')!.click();
	assert.equal(scroll.scrollLeft, 0);
	scroll.scrollLeft = 800;
	scroll.dispatchEvent(new Event("scroll"));
	assert.equal(document.getElementById("pageStatus")?.textContent, "Page 2 of 2");
	assert.equal(document.getElementById("pageAnnouncement")?.textContent, "Page 1 of 2");
	scroll.dispatchEvent(new Event("scrollend"));
	assert.equal(document.getElementById("pageAnnouncement")?.textContent, "Page 2 of 2");
	scroll.scrollLeft = 0;
	window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", repeat: true }));
	assert.equal(scroll.scrollLeft, 0);
	chartScrollWidth = 2401;
	resizePageLayout?.();
	await settle();
	scroll.scrollLeft = 0;
	scroll.dispatchEvent(new Event("scrollend"));
	document.querySelector<HTMLButtonElement>('[data-advance="section"]')!.click();
	assert.ok(scroll.classList.contains("is-section-advance"));
	const touchStart = new Event("touchstart");
	Object.defineProperty(touchStart, "touches", { value: [{ clientX: 200, clientY: 200 }] });
	scroll.dispatchEvent(touchStart);
	scroll.scrollLeft = 800;
	scroll.dispatchEvent(new Event("scroll"));
	const touchEnd = new Event("touchend");
	Object.defineProperty(touchEnd, "changedTouches", { value: [{ clientX: 80, clientY: 200 }] });
	scroll.dispatchEvent(touchEnd);
	assert.equal(scroll.scrollLeft, 800);
	scrollReading.click();
	assert.ok(!scroll.classList.contains("is-paged"));
	assert.ok(Array.from(document.querySelectorAll<HTMLButtonElement>('[data-action="autoscroll"]')).every((button) => !button.disabled));

	// Focus hides the chrome; Escape closes an open drawer first, then leaves focus.
	pageReading.click();
	await settle();
	const focus = document.querySelector<HTMLButtonElement>('[data-action="focus"]')!;
	const order = document.getElementById("orderBtn") as HTMLButtonElement;
	const drawer = document.getElementById("orderDrawer") as HTMLElement;
	focus.click();
	assert.ok(document.querySelector(".stage")?.classList.contains("is-focus"));
	order.click();
	assert.ok(drawer.classList.contains("open"));
	assert.equal((document.getElementById("app") as HTMLElement & { inert: boolean }).inert, true);
	const focusedTitle = document.querySelector("#chart .elem-title")?.textContent;
	window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
	assert.equal(document.querySelector("#chart .elem-title")?.textContent, focusedTitle);
	window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
	assert.ok(document.querySelector(".stage")?.classList.contains("is-focus"));
	assert.ok(!drawer.classList.contains("open"));
	assert.equal((document.getElementById("app") as HTMLElement & { inert: boolean }).inert, false);
	window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
	assert.ok(!document.querySelector(".stage")?.classList.contains("is-focus"));
	focus.click();
	await new Promise((resolve) => setTimeout(resolve, 3050));
	assert.ok(document.querySelector(".stage")?.classList.contains("focus-hidden"));
	assert.equal((document.querySelector(".topbar") as HTMLElement & { inert: boolean }).inert, true);
	document.querySelector<HTMLButtonElement>('[data-action="section-next"]')!.click();
	assert.ok(document.getElementById("pageStatus")?.classList.contains("is-recent"));
	await new Promise((resolve) => setTimeout(resolve, 2050));
	assert.ok(!document.getElementById("pageStatus")?.classList.contains("is-recent"));
	chart.click();
	assert.ok(!document.querySelector(".stage")?.classList.contains("focus-hidden"));
	assert.equal((document.querySelector(".topbar") as HTMLElement & { inert: boolean }).inert, false);
	window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
	scrollReading.click();

	// One drawer: the whole order, or just the songs, with the current item marked.
	order.click();
	assert.equal(order.getAttribute("aria-expanded"), "true");
	assert.equal(document.querySelectorAll("#drawerList .row").length, 7);
	assert.equal(document.querySelector("#drawerList .row.is-current .row-title")?.textContent, "Test Song");
	assert.equal(document.querySelector("#drawerList .row.is-current")?.getAttribute("aria-current"), "true");
	document.querySelector<HTMLButtonElement>('#orderDrawer [data-filter="songs"]')!.click();
	assert.equal(document.querySelectorAll("#drawerList .row").length, 1);
	document.querySelector<HTMLButtonElement>('#orderDrawer [data-filter="all"]')!.click();
	(document.querySelectorAll<HTMLButtonElement>("#drawerList .row")[5]).click();
	assert.equal(order.getAttribute("aria-expanded"), "false");
	assert.equal(document.querySelector("#chart .elem-title")?.textContent, "Reading");
	assert.equal(document.activeElement, order);
	orderRows[6].click();

	const more = document.getElementById("moreBtn") as HTMLButtonElement;
	more.click();
	assert.equal(more.getAttribute("aria-expanded"), "true");
	assert.ok(morePanel.classList.contains("open"));
	assert.ok(!morePanel.classList.contains("only-key"));
	larger.click();
	assert.equal(reset.textContent, "110%");
	window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
	assert.equal(more.getAttribute("aria-expanded"), "false");
	assert.equal(document.activeElement, more);
	reset.click();
	// The key button opens just the key controls, so the chart stays in view.
	const keyBtn = document.getElementById("keyBtn") as HTMLButtonElement;
	keyBtn.click();
	assert.ok(morePanel.classList.contains("only-key"));
	assert.equal(document.getElementById("toolsTitle")?.textContent, "Key");
	document.getElementById("allTools")!.click();
	assert.ok(!morePanel.classList.contains("only-key"));
	window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
	assert.equal(document.activeElement, keyBtn);

	const themes = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-action="theme"]'));
	assert.equal(document.documentElement.dataset.theme, "dark");
	themes[0].click();
	assert.equal(document.documentElement.dataset.theme, "light");
	assert.equal(window.localStorage.getItem("st-stage-theme"), "light");
	assert.equal(document.querySelector('[data-theme-choice="light"]')?.getAttribute("aria-pressed"), "true");
	document.querySelector<HTMLButtonElement>('[data-theme-choice="dark"]')!.click();
	assert.equal(document.documentElement.dataset.theme, "dark");

	const auto = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-action="autoscroll"]'));
	assert.equal(auto.length, 2);
	auto[0].click();
	assert.ok(auto.every((button) => button.classList.contains("is-on")));
	document.querySelector<HTMLButtonElement>('[data-action="section-next"]')!.click();
	assert.ok(auto.every((button) => !button.classList.contains("is-on")));
	orderRows[6].click();
	auto[0].click();
	assert.ok(auto.every((button) => button.classList.contains("is-on")));
	auto[1].click();
	assert.ok(auto.every((button) => !button.classList.contains("is-on")));

	const share = document.querySelector<HTMLButtonElement>('[data-action="share-set"]');
	assert.ok(share);
	share.click();
	await Promise.resolve();
	assert.equal(sharedUrl, "https://chordpro.test/");

	// Key changes: shown everywhere, remembered for this service, reset in one tap.
	const print = document.querySelector<HTMLAnchorElement>('[data-print-scope="order"]');
	assert.ok(print);
	assert.equal(print.getAttribute("href"), "?print=order");
	assert.equal(print.target, "_blank");
	(document.getElementById("up") as HTMLButtonElement).click();
	assert.ok(keyBtn.classList.contains("is-shifted"));
	assert.match(document.getElementById("keyNote")?.textContent ?? "", /\+1 from C/);
	assert.match(document.querySelector("#chart .meta-key")?.textContent ?? "", /from C/);
	assert.equal(JSON.parse(window.localStorage.getItem("st-stage-layout") ?? "null").transpose[6], 1);
	(document.getElementById("nash") as HTMLButtonElement).click();
	(document.getElementById("lyricsBtn") as HTMLButtonElement).click();
	assert.ok(document.body.classList.contains("hide-chords"));
	print.addEventListener("click", (event) => event.preventDefault(), { once: true });
	print.click();
	const printUrl = new URL(print.href);
	assert.equal(printUrl.pathname, "/");
	assert.equal(printUrl.searchParams.get("print"), "order");
	assert.equal(printUrl.searchParams.get("transpose"), "6:1");
	assert.equal(printUrl.searchParams.get("nashville"), "1");
	assert.equal(printUrl.searchParams.get("lyrics"), "1");
	window.dispatchEvent(new Event("beforeprint"));
	const fullSetCount = document.querySelectorAll("#printSet .print-element").length;
	assert.ok(fullSetCount > 5);
	assert.equal(document.getElementById("printSet")?.dataset.scope, "order");
	assert.equal(document.querySelectorAll("#printSet [id]").length, 0);
	assert.equal(document.querySelectorAll("#printSet .next-tile").length, 0);
	assert.equal(document.getElementById("printSet")?.style.getPropertyValue("--text-scale"), "");
	assert.match(document.querySelector("#printSet .print-service-head p")?.textContent ?? "", /The Lectionary · July 19th, 2026/);

	const printSongs = document.querySelector<HTMLAnchorElement>('[data-print-scope="songs"]');
	assert.ok(printSongs);
	assert.equal(printSongs.getAttribute("href"), "?print=songs");
	assert.equal(printSongs.target, "_blank");

	// Back on the overview the device offers to resume where it was.
	(document.getElementById("lyricsBtn") as HTMLButtonElement).click();
	(document.getElementById("nash") as HTMLButtonElement).click();
	(document.getElementById("keyReset") as HTMLButtonElement).click();
	assert.ok(!keyBtn.classList.contains("is-shifted"));
	order.click();
	document.getElementById("homeBtn")!.click();
	assert.equal(stageView(), "home");
	assert.match(document.getElementById("startBtn")?.textContent ?? "", /Resume.*Test Song/);
	assert.equal(document.querySelectorAll(".row.is-current").length, 0);
});

test("web stage explains itself when nothing is published, the date is empty, or the link is wrong", async () => {
	await bootStage({ payload: { error: "no set published" }, status: 404 });
	assert.equal(stageView(), "state");
	assert.equal(document.getElementById("stateTitle")?.textContent, "No set published yet");
	assert.match(document.getElementById("stateActions")?.textContent ?? "", /Try again/);

	await bootStage({ path: "/2026-01-04", payload: { error: "no set published" }, status: 404 });
	assert.equal(document.getElementById("stateTitle")?.textContent, "No set for that date");
	assert.equal(document.querySelector<HTMLAnchorElement>("#stateActions a")?.getAttribute("href"), "/");

	const requests: string[] = [];
	await bootStage({ path: "/2026-11-8", payload: {}, requests });
	assert.equal(document.getElementById("stateTitle")?.textContent, "That page isn't here");
	assert.deepEqual(requests, []);

	await bootStage({ payload: {}, status: 500 });
	assert.equal(document.getElementById("stateTitle")?.textContent, "Can't reach the stage");

	await bootStage({ payload: { schemaVersion: 3, elements: [{ type: "card", title: "Later" }] } });
	assert.equal(document.getElementById("stateTitle")?.textContent, "Time to update");
	window.history.replaceState(null, "", "/");
});

test("web stage opens from its saved copy, survives a dead network, and offers a newer publish", async () => {
	const set = (generatedAt: string, titles: string[]) => ({
		schemaVersion: 2, generatedAt,
		service: { title: "2026-11-22 Sunday Service", date: "2026-11-22", series: "Ordinary Time", startLabel: "10:00 AM" },
		elements: titles.map((title) => ({ type: "card", kind: "Service", title, time: "10:00 AM", mins: "2m" }))
	});
	await bootStage({ payload: set("one", ["Welcome", "Sermon"]) });
	assert.equal(stageView(), "home");
	assert.equal(document.getElementById("heroTitle")?.textContent, "Sunday, November 22");
	assert.equal(document.getElementById("heroEyebrow")?.textContent, "Ordinary Time");
	assert.match(document.getElementById("syncBtn")?.textContent ?? "", /Up to date/);
	const saved = JSON.parse(window.localStorage.getItem("st-stage-set:current") ?? "null");
	assert.equal(saved.generatedAt, "one");

	// Next launch with no network: the saved copy opens anyway and says so.
	const html = stageHtml();
	resetDom();
	document.body.innerHTML = stageBody(html);
	Object.defineProperty(globalThis, "fetch", { value: async () => { throw new TypeError("offline"); }, configurable: true });
	new Function(stageScript(html))();
	await settle(); await settle();
	assert.equal(stageView(), "home");
	assert.equal(homeRows().length, 2);
	assert.match(document.getElementById("syncBtn")?.textContent ?? "", /Offline · Showing the saved set/);
	assert.equal((document.getElementById("netChip") as HTMLElement).hidden, false);

	// A player mid-song is never yanked to a new version: they are offered it.
	homeRows()[1].click();
	assert.equal(document.querySelector("#chart .elem-title")?.textContent, "Sermon");
	Object.defineProperty(globalThis, "fetch", {
		value: async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => set("two", ["Welcome", "Sermon", "Benediction"]) }),
		configurable: true
	});
	document.getElementById("syncBtn")!.click();
	await settle(); await settle();
	const updateBar = document.getElementById("updateBar") as HTMLElement;
	assert.equal(updateBar.hidden, false);
	assert.equal(document.querySelector("#chart .elem-title")?.textContent, "Sermon");
	assert.equal(document.querySelectorAll("#homeOrder .row").length, 2);
	updateBar.click();
	assert.equal(updateBar.hidden, true);
	assert.equal(document.querySelector("#chart .elem-title")?.textContent, "Sermon");
	assert.equal(document.querySelectorAll("#homeOrder .row").length, 3);
	assert.equal((document.getElementById("netChip") as HTMLElement).hidden, true);

	// A reload in the same tab returns to the same item.
	resetDom();
	document.body.innerHTML = stageBody(html);
	new Function(stageScript(html))();
	await settle(); await settle();
	assert.equal(stageView(), "stage");
	assert.equal(document.querySelector("#chart .elem-title")?.textContent, "Sermon");
});

test("web stage renders published text as text, and resolves asset paths from any page", async () => {
	await bootStage({
		path: "/2026-11-22/",
		payload: {
			schemaVersion: 2, generatedAt: "x",
			service: { title: "<img src=x onerror=alert(1)>", date: "2026-11-22" },
			elements: [
				{ type: "card", kind: "<b>Kind</b>", title: "<script>alert(1)</script>Welcome", time: "10:00", mins: "2m", host: "<i>Host</i>", note: "" },
				{ type: "image", kind: "Image", title: "Slide", time: "10:02", mins: "1m", src: "assets/Slide-1.png" },
				{ type: "pdf", kind: "PDF", title: "Score", time: "10:03", mins: "1m", src: "assets/Score.pdf" }
			]
		}
	});
	assert.equal(document.querySelector("#home script, #home img:not([src^='/assets/dove']), #home b, #home i"), null);
	assert.match(document.querySelector("#homeOrder .row-title")?.textContent ?? "", /<script>alert\(1\)<\/script>Welcome/);
	homeRows()[0].click();
	assert.equal(document.querySelector("#chart script, #chart b, #chart i:not(.fit-mark)"), null);
	assert.match(document.querySelector("#chart .elem-title")?.textContent ?? "", /<script>/);
	homeRows()[1].click();
	assert.equal(document.querySelector<HTMLImageElement>("#chart .image-frame")?.getAttribute("src"), "/assets/Slide-1.png");
	homeRows()[2].click();
	assert.equal((document.querySelector("#chart .pdf-reader-host") as HTMLElement).dataset.src, "/assets/Score.pdf");
	window.history.replaceState(null, "", "/");
});

test("web print preview preserves archived paths and gives iPad a visible fallback", async () => {
	let printCalls = 0;
	Object.defineProperty(window, "print", { value: () => { printCalls++; }, configurable: true });
	const requests: string[] = [];
	await bootStage({
		path: "/2026-07-19?print=songs&transpose=1:2&nashville=1&lyrics=1",
		requests,
		core: { transposeChord: (value: string) => value, transposeKeyName: (value: string, _minor: boolean, offset: number) => `${value}+${offset}`, chordToNashville: () => "1" },
		payload: {
			service: { title: "Archived Service", date: "July 19th, 2026" },
			elements: [
				{ type: "card", kind: "Service", title: "Welcome", time: "10:00", mins: "1m", note: "Welcome" },
				{ type: "song", kind: "Song", title: "Song", time: "10:01", mins: "3m", artist: "Writer", key: "C", rights: "Public Domain", sections: [{ label: "Verse", lines: [[['C','Sing']]] }] },
				{ type: "pdf", kind: "PDF", title: "Score", time: "10:04", mins: "2m", src: "/assets/score.pdf" }
			]
		}
	});
	assert.deepEqual(requests, ["/api/set/2026-07-19"]);
	assert.ok(document.body.classList.contains("print-preview-mode"));
	assert.equal(document.getElementById("printPreview")?.hidden, false);
	assert.ok(document.body.classList.contains("hide-chords"));
	assert.equal(document.getElementById("printSet")?.dataset.scope, "songs");
	assert.equal(document.querySelectorAll("#printSet .print-element").length, 2);
	assert.match(document.getElementById("printPreviewTitle")?.textContent ?? "", /Archived Service · Song Set/);
	assert.match(document.getElementById("printPreviewStatus")?.textContent ?? "", /2 song files ready/);
	assert.ok(document.querySelector("#printSet .print-song"));
	assert.match(document.querySelector("#printSet .print-song .meta-key")?.textContent ?? "", /Key\s*C\+2/);
	assert.match(document.querySelector("#printSet .print-song")?.textContent ?? "", /1Sing/);
	assert.match(document.querySelector("#printSet .print-song .print-rights")?.textContent ?? "", /Public Domain/);
	assert.ok(document.querySelector("#printSet .print-pdf .print-attachment"));
	// A print tab must not overwrite the player's saved keys and layout.
	assert.equal(window.localStorage.getItem("st-stage-set:2026-07-19") === null, false);
	const fallback = document.getElementById("printFallback") as HTMLElement;
	assert.equal(fallback.hidden, true);
	(document.getElementById("printNow") as HTMLButtonElement).click();
	assert.equal(printCalls, 1);
	await new Promise((resolve) => setTimeout(resolve, 1250));
	assert.equal(fallback.hidden, false);
	window.history.replaceState(null, "", "/");
});

test("web renderer removes SongSelect boilerplate but keeps music and compact licensing", async () => {
	const song = {
		type: "song", kind: "Song", title: "Behold", time: "10:00", mins: "3m", artist: "Natalie Taylor Leonhardt", key: "E",
		rights: "CCLI Song #7144966 · CCLI License #11278987",
		sections: [{ label: "Tag", lines: [
			[["E", "He's making all things new"]],
			[["", "We defend ordinary rights and license our joy"]],
			[["", "Copyright is an ordinary lyric word here"]],
			[["", "CCLI Song # 7144966"]],
			[["", "© 2020 Black MTN Music | Integrity Worship Music"]],
			[["", "For use solely with the SongSelect® Terms of Use. All rights reserved. www.ccli.com"]],
			[["", "CCLI License # 11278987"]]
		] }, { label: "Legal", lines: [[["", "All rights reserved."]]] }]
	};
	await bootStage({ payload: { service: { title: "Licensing Test", date: "July 19th, 2026" }, elements: [song] } });
	homeRows()[0].click();
	const lyrics = document.querySelector("#chart .sections")?.textContent ?? "";
	assert.match(lyrics, /He's making all things new/);
	assert.match(lyrics, /ordinary rights and license/);
	assert.match(lyrics, /Copyright is an ordinary lyric/);
	assert.doesNotMatch(lyrics, /SongSelect|CCLI Song|CCLI License|© 2020/);
	assert.equal(document.querySelectorAll("#chart .section").length, 1);
	// The credit line sits at the end of the chart, on every screen size.
	const credit = document.querySelector("#chart .chart-rights")?.textContent ?? "";
	assert.equal((credit.match(/CCLI Song #7144966/g) ?? []).length, 1);
	assert.equal((credit.match(/CCLI License #11278987/g) ?? []).length, 1);
	assert.equal((credit.match(/© 2020/g) ?? []).length, 1);
	assert.doesNotMatch(credit, /SongSelect|Terms of Use/);
	const register = document.getElementById("licensing") as HTMLElement;
	assert.equal(register.hidden, false);
	assert.match(register.textContent ?? "", /Natalie Taylor Leonhardt/);
	assert.doesNotMatch(register.textContent ?? "", /SongSelect|Terms of Use/);
	window.dispatchEvent(new Event("beforeprint"));
	const printed = document.querySelector("#printSet .print-song")?.textContent ?? "";
	assert.match(printed, /He's making all things new/);
	assert.doesNotMatch(printed, /SongSelect|Terms of Use/);
	assert.equal((printed.match(/CCLI Song #7144966/g) ?? []).length, 1);
	assert.equal((printed.match(/CCLI License #11278987/g) ?? []).length, 1);
	assert.equal((printed.match(/© 2020/g) ?? []).length, 1);
});

test("web stage tolerates malformed and unavailable layout storage", async () => {
	const boot = async () => {
		await bootStage({
			payload: {
				service: { title: "Storage Test", date: "2026-07-19" },
				elements: [{ type: "card", kind: "Service", title: "Welcome", time: "10:00", mins: "2m", note: "Ready" }]
			}
		});
		document.getElementById("startBtn")!.click();
	};

	window.localStorage.setItem("st-stage-layout", JSON.stringify({
		service: "2026-07-19|Storage Test", scale: 90, columns: { 0: 2 }
	}));
	await boot();
	assert.equal((document.getElementById("chart") as HTMLElement).style.getPropertyValue("--text-scale"), "0.9");
	const migrated = JSON.parse(window.localStorage.getItem("st-stage-layout") ?? "null");
	assert.equal(migrated.columns[0], 2);
	assert.equal(migrated.reading, "scroll");
	assert.equal(migrated.advance, "section");

	window.localStorage.setItem("st-stage-layout", JSON.stringify({
		service: "2026-07-12|Previous Service", scale: 125, columns: { 0: 3 }
	}));
	await boot();
	const fresh = JSON.parse(window.localStorage.getItem("st-stage-layout") ?? "null");
	assert.equal(fresh.service, "2026-07-19|Storage Test");
	assert.equal(fresh.scale, 100);
	assert.deepEqual(fresh.columns, {});

	window.localStorage.setItem("st-stage-layout", "{not json");
	await boot();
	assert.equal(JSON.parse(window.localStorage.getItem("st-stage-layout") ?? "null").scale, 100);
	assert.match(document.getElementById("chart")?.textContent ?? "", /Welcome/);

	const storage = Object.getOwnPropertyDescriptor(window, "localStorage");
	Object.defineProperty(window, "localStorage", {
		get: () => { throw new Error("storage unavailable"); },
		configurable: true
	});
	try{
		await boot();
		assert.equal(stageView(), "stage");
		assert.match(document.getElementById("chart")?.textContent ?? "", /Welcome/);
	}finally{
		if(storage) Object.defineProperty(window, "localStorage", storage);
	}
});

test("device rehearsal route fetches its fixture and isolates layout storage", async () => {
	window.localStorage.removeItem("st-stage-layout-device-test");
	window.localStorage.setItem("st-stage-layout", JSON.stringify({ service: "live", scale: 120, columns: { 0: 3 } }));
	const requests: string[] = [];
	await bootStage({
		path: "/device-test",
		requests,
		payload: {
			schemaVersion: 2,
			service: { title: "Device Rehearsal — Not Live", date: "Synthetic fixture" },
			elements: [{ type: "card", kind: "Instructions", title: "Device QA", time: "00:00", mins: "1m", note: "Ready" }]
		}
	});
	assert.deepEqual(requests, ["/api/set/device-test"]);
	assert.equal(JSON.parse(window.localStorage.getItem("st-stage-layout-device-test") ?? "null").scale, 100);
	assert.equal(JSON.parse(window.localStorage.getItem("st-stage-layout") ?? "null").scale, 120);
	assert.match(document.getElementById("heroEyebrow")?.textContent ?? "", /Device rehearsal, not live/i);
	assert.match(document.getElementById("heroMeta")?.textContent ?? "", /Synthetic fixture/);
	document.getElementById("startBtn")!.click();
	assert.match(document.querySelector("#chart .elem-eyebrow")?.textContent ?? "", /Device rehearsal/);
	window.history.replaceState(null, "", "/");
});


test("web publishing keeps credentials out of settings and confirms before sending", () => {
	const main = readFileSync("src/main.ts", "utf8");
	const publishing = readFileSync("src/ui/publish.ts", "utf8");
	assert.match(main, /secretStorage/);
	assert.doesNotMatch(main, /publishToken:\s*string/);
	assert.match(main, /new PublishSetModal[\s\S]*publishConfirmedSet/);
	assert.match(publishing, /readBinary\(/);
	assert.match(publishing, /Assets upload first/);
});

test("sendPublishBundle uploads assets before the set and verifies the dated set", async () => {
	const { buildWebStageSet } = await import("../src/core/web-set");
	const { sendPublishBundle } = await import("../src/ui/publish");
	const set = buildWebStageSet({
		source: "---\ndate: 2026-07-19\n---\n- Welcome (2 min)",
		basename: "Service", linked: [], generatedAt: "fixed"
	});
	const calls: Array<{ method: string; url: string; headers?: Record<string, string> }> = [];
	const result = await sendPublishBundle(
		"https://stage.example/",
		"secret",
		{ set, assets: [{ name: "slides.pdf", contentType: "application/pdf", body: new ArrayBuffer(2) }], warnings: [] },
		async (request) => {
			calls.push(request);
			return request.method === "GET"
				? { status: 200, text: JSON.stringify(set), json: set }
				: { status: 200, text: "ok", json: { ok: true } };
		}
	);
	assert.deepEqual(result, { elements: 1, assets: 1 });
	assert.deepEqual(calls.map((call) => `${call.method} ${call.url}`), [
		"PUT https://stage.example/api/asset/slides.pdf",
		"PUT https://stage.example/api/set/2026-07-19",
		"GET https://stage.example/api/set/2026-07-19"
	]);
	assert.equal(calls[0].headers?.Authorization, "Bearer secret");
});

test("sendPublishBundle stops after an asset failure", async () => {
	const { buildWebStageSet } = await import("../src/core/web-set");
	const { sendPublishBundle } = await import("../src/ui/publish");
	const set = buildWebStageSet({
		source: "---\ndate: 2026-07-19\n---\n- Welcome", basename: "Service", linked: []
	});
	let calls = 0;
	await assert.rejects(
		sendPublishBundle(
			"https://stage.example",
			"secret",
			{ set, assets: [{ name: "slides.pdf", contentType: "application/pdf", body: new ArrayBuffer(2) }], warnings: [] },
			async () => {
				calls++;
				return { status: 503, text: "unavailable" };
			}
		),
		/Upload slides\.pdf failed/
	);
	assert.equal(calls, 1);
});

test("sendPublishBundle rejects insecure hosts and unsafe asset names", async () => {
	const { buildWebStageSet } = await import("../src/core/web-set");
	const { sendPublishBundle } = await import("../src/ui/publish");
	const set = buildWebStageSet({
		source: "---\ndate: 2026-07-19\n---\n- Welcome", basename: "Service", linked: []
	});
	const request = async () => ({ status: 200, text: "ok" });
	await assert.rejects(sendPublishBundle("http://stage.example", "x", { set, assets: [], warnings: [] }, request), /HTTPS/);
	await assert.rejects(
		sendPublishBundle(
			"https://stage.example",
			"x",
			{ set, assets: [{ name: "../bad.pdf", contentType: "application/pdf", body: new ArrayBuffer(1) }], warnings: [] },
			request
		),
		/Unsafe asset name/
	);
});

function toolboxPluginFor(app: any, overrides: Record<string, unknown> = {}): any {
	return {
		app,
		settings: {
			lastKeyId: "C-major",
			toolboxOpenSections: ["song", "order"]
		},
		getActiveSongFile: () => null,
		saveSettings: async () => undefined,
		runNewSong: () => undefined,
		runSmartPaste: () => undefined,
		runFormatLyrics: () => undefined,
		runSetAudioLink: () => undefined,
		openChartPreview: async () => undefined,
		enterPerformanceMode: async () => undefined,
		runExportChordpro: () => undefined,
		runExportShareFolder: () => undefined,
		runPublishSet: () => undefined,
		insertSection: () => undefined,
		writeForm: async () => undefined,
		...overrides
	};
}

test("toolbox uses job-based sections and migrates saved disclosure ids", async () => {
	resetDom();
	const app = appWithReads(() => "");
	let saves = 0;
	const plugin = toolboxPluginFor(app, { saveSettings: async () => { saves++; } });
	const { ToolboxView } = await import("../src/ui/toolbox");
	const view = new ToolboxView(new WorkspaceLeaf(app) as never, plugin as never);
	await view.onOpen();
	assert.equal(view.contentEl.querySelectorAll('[role="tab"]').length, 0);
	const sections = Array.from(view.contentEl.querySelectorAll<HTMLDetailsElement>(".sb-toolbox-disclosure"));
	assert.deepEqual(sections.map((section) => section.querySelector("summary")?.textContent), ["Create", "Chart", "Form", "Reference", "Display & output"]);
	assert.deepEqual(sections.map((section) => section.open), [false, true, true, false, false]);
	assert.match(sections[0].textContent ?? "", /New song[\s\S]*Smart paste[\s\S]*Format lyrics/);
	assert.match(sections[1].textContent ?? "", /Key[\s\S]*Sections[\s\S]*Song details/);
	const sectionButtons = Array.from(sections[1].querySelectorAll<HTMLButtonElement>(".sb-snippet-btn"));
	assert.equal(sectionButtons.filter((button) => button.textContent === "Instrumental").length, 1);
	assert.equal(sectionButtons.filter((button) => button.textContent === "Outro").length, 1);
	assert.match(sections[2].textContent ?? "", /roadmap:[\s\S]*Open a song to build its form/);
	assert.match(sections[3].textContent ?? "", /Reference audio[\s\S]*Capo table[\s\S]*Transpose map/);
	assert.match(sections[4].textContent ?? "", /Export chart[\s\S]*Export set[\s\S]*Publish to web/);
	sections[3].open = true;
	await settle();
	assert.ok(plugin.settings.toolboxOpenSections.includes("reference"));
	assert.ok(plugin.settings.toolboxOpenSections.includes("chart"));
	assert.ok(!plugin.settings.toolboxOpenSections.includes("song"));
	assert.equal(saves, 1);
});

test("toolbox current chart actions follow the active song", async () => {
	resetDom();
	const file = song("Songs/Grace.md");
	const app = appWithReads(() => "{title: Grace}\n[C]Amazing grace");
	let previews = 0;
	let performances = 0;
	const plugin = toolboxPluginFor(app, {
		settings: { lastKeyId: "C-major", toolboxOpenSections: ["chart"] },
		getActiveSongFile: () => file,
		openChartPreview: async () => { previews++; },
		enterPerformanceMode: async () => { performances++; }
	});
	const { ToolboxView } = await import("../src/ui/toolbox");
	const view = new ToolboxView(new WorkspaceLeaf(app) as never, plugin as never);
	await view.onOpen();

	const current = view.contentEl.querySelector<HTMLElement>(".sb-current-chart")!;
	assert.match(current.textContent ?? "", /Current chart[\s\S]*Grace[\s\S]*Songs/);
	const actions = Array.from(current.querySelectorAll<HTMLButtonElement>(".sb-action-btn"));
	assert.deepEqual(actions.map((button) => button.textContent), ["Preview", "Perform"]);
	assert.ok(actions.every((button) => !button.disabled));
	actions[0].click();
	actions[1].click();
	await settle();
	assert.equal(previews, 1);
	assert.equal(performances, 1);
	await view.refreshForm(null);
	assert.match(current.textContent ?? "", /No song open[\s\S]*Open a song to preview or perform/);
	assert.ok(actions.every((button) => button.disabled));
});

test("form adds comment-labeled sections with direct controls", async () => {
	resetDom();
	const file = song("Songs/Grace.md");
	const written: Array<string | null> = [];
	const app = appWithReads(() => "{title: Grace}\n{comment: Verse 1}\n[C]line one\n{comment: Chorus}\n[G]refrain");
	const plugin = toolboxPluginFor(app, {
		getActiveSongFile: () => file,
		writeForm: async (_file: TFile, value: string | null) => {
			written.push(value);
		}
	});
	const { ToolboxView } = await import("../src/ui/toolbox");
	const view = new ToolboxView(new WorkspaceLeaf(app) as never, plugin as never);
	await view.onOpen();

	const editor = view.contentEl.querySelector<HTMLElement>(".sb-form-editor")!;
	const addButtons = () => Array.from(editor.querySelectorAll<HTMLButtonElement>(".sb-form-add .sb-snippet-btn"));
	assert.deepEqual(addButtons().map((btn) => btn.textContent), ["Add Verse 1", "Add Chorus"]);
	assert.match(editor.textContent ?? "", /Arrange the sections in performance order/);

	addButtons()[0].click();
	await settle();
	addButtons()[1].click();
	await settle();
	addButtons()[1].click();
	await settle();

	const rows = () => Array.from(editor.querySelectorAll<HTMLElement>(".sb-form-row .sb-form-label"));
	assert.deepEqual(rows().map((row) => row.textContent), ["Verse 1", "Chorus", "Chorus"]);
	assert.equal(written[written.length - 1], "V1 C C");
	assert.match(editor.textContent ?? "", /Saved automatically/);
});

test("form rows move and remove without a selection step", async () => {
	resetDom();
	const file = song("Songs/Grace.md");
	const written: Array<string | null> = [];
	const app = appWithReads(() => "{form: V1 C B}\n{comment: Verse 1}\n[C]line\n{comment: Chorus}\n[G]refrain\n{comment: Bridge}\n[Am]lift");
	const plugin = toolboxPluginFor(app, {
		getActiveSongFile: () => file,
		writeForm: async (_file: TFile, value: string | null) => {
			written.push(value);
		}
	});
	const { ToolboxView } = await import("../src/ui/toolbox");
	const view = new ToolboxView(new WorkspaceLeaf(app) as never, plugin as never);
	await view.onOpen();

	const editor = view.contentEl.querySelector<HTMLElement>(".sb-form-editor")!;
	const rows = () => Array.from(editor.querySelectorAll<HTMLElement>(".sb-form-row"));
	assert.deepEqual(rows().map((row) => row.querySelector(".sb-form-label")?.textContent), ["Verse 1", "Chorus", "Bridge"]);
	rows()[0].querySelectorAll<HTMLButtonElement>(".sb-form-row-btn")[1].click();
	await settle();
	assert.deepEqual(rows().map((row) => row.querySelector(".sb-form-label")?.textContent), ["Chorus", "Verse 1", "Bridge"]);
	rows()[1].querySelector<HTMLButtonElement>(".sb-form-remove")!.click();
	await settle();
	assert.deepEqual(rows().map((row) => row.querySelector(".sb-form-label")?.textContent), ["Chorus", "Bridge"]);
	assert.equal(written[written.length - 1], "C B");
});

test("form tab offers section inserts when the song declares no sections", async () => {
	resetDom();
	const file = song("Songs/Sparse.md");
	const inserted: string[] = [];
	const app = appWithReads(() => "{title: Sparse}\nJust lyrics, no sections");
	const plugin = toolboxPluginFor(app, {
		getActiveSongFile: () => file,
		insertSection: (directive: string) => {
			inserted.push(directive);
		}
	});
	const { ToolboxView } = await import("../src/ui/toolbox");
	const view = new ToolboxView(new WorkspaceLeaf(app) as never, plugin as never);
	await view.onOpen();

	const editor = view.contentEl.querySelector<HTMLElement>(".sb-form-editor")!;
	assert.match(editor.textContent ?? "", /no section headers yet/);
	const inserts = Array.from(editor.querySelectorAll<HTMLButtonElement>(".sb-snippet-grid .sb-snippet-btn"));
	assert.deepEqual(inserts.slice(0, 6).map((btn) => btn.textContent), ["Intro", "Verse 1", "Verse 2", "Pre-Chorus", "Chorus", "Bridge"]);
	inserts[1].click();
	assert.deepEqual(inserted, ["{comment: Verse 1}"]);
});

test("form can use detected sections in file order", async () => {
	resetDom();
	const file = song("Songs/Grace.md");
	const written: Array<string | null> = [];
	const app = appWithReads(() => "{comment: Intro}\n[C]music\n{comment: Verse 1}\n[G]line\n{comment: Chorus}\n[F]sing");
	const plugin = toolboxPluginFor(app, {
		getActiveSongFile: () => file,
		writeForm: async (_file: TFile, value: string | null) => written.push(value)
	});
	const { ToolboxView } = await import("../src/ui/toolbox");
	const view = new ToolboxView(new WorkspaceLeaf(app) as never, plugin as never);
	await view.onOpen();
	view.contentEl.querySelector<HTMLButtonElement>(".sb-form-editor .mod-cta")!.click();
	await settle();
	assert.equal(written.at(-1), "In V1 C");
});

// --- standalone stage files (PDF/image) in Performance ----------------------
// Regression guard for the 1.0.1 fix: Performance opened for a standalone
// ChordPro song but not a standalone PDF, because the fallback path used
// getActiveSongFile(), which accepts only md and chordpro. PDFs inside a
// setlist were unaffected, which is why this went unnoticed.

test("stage file gating accepts PDFs and images when those formats are enabled", async () => {
	const { isStageFileEnabled } = await import("../src/ui/render-song");
	const all = { chordpro: true, markdown: true, pdf: true, images: true };
	assert.equal(isStageFileEnabled(song("Songs/Score.pdf") as never, all), true);
	assert.equal(isStageFileEnabled(song("Songs/Chart.png") as never, all), true);
	assert.equal(isStageFileEnabled(song("Songs/Grace.chordpro") as never, all), true);
	assert.equal(isStageFileEnabled(song("Songs/Grace.md") as never, all), true);
});

test("stage file gating honours the included-format settings", async () => {
	const { isStageFileEnabled } = await import("../src/ui/render-song");
	const noPdf = { chordpro: true, markdown: true, pdf: false, images: true };
	const noImages = { chordpro: true, markdown: true, pdf: true, images: false };
	assert.equal(isStageFileEnabled(song("Songs/Score.pdf") as never, noPdf), false);
	assert.equal(isStageFileEnabled(song("Songs/Chart.png") as never, noImages), false);
	// A disabled format must not leak through the image branch either.
	assert.equal(isStageFileEnabled(song("Songs/Notes.txt") as never, noPdf), false);
});

test("performance resolves the active stage file before background views", () => {
	const main = readFileSync("src/main.ts", "utf8");
	const resolver = main.slice(
		main.indexOf("getActivePerformableFile():"),
		main.indexOf("private async onFileOpen")
	);
	assert.ok(resolver.indexOf("getActiveFile()") < resolver.indexOf("getActiveSongFile()"));

	const dispatcher = main.slice(
		main.indexOf("async enterPerformanceMode():"),
		main.indexOf("private async openPerformanceFile")
	);
	assert.ok(dispatcher.indexOf("const activeFile =") < dispatcher.indexOf("const backgroundChart ="));
	assert.ok(dispatcher.indexOf("const activeFile =") < dispatcher.indexOf("const backgroundSetlist ="));
});

const pickerSet = (date: string, title = `${date} Sunday Service`) => ({
	schemaVersion: 2,
	service: { title, series: "", date, startLabel: "10:00 AM", footer: "" },
	generatedAt: "2026-11-14T18:00:00.000Z",
	elements: [{ type: "card", kind: "Welcome", title: "Welcome", time: "10:00 AM", mins: "3m", host: "Host" }]
});
const pickerIndex = {
	today: "2026-11-15",
	current: "2026-11-15",
	sets: [
		{ date: "2026-11-29", title: "2026-11-29 Sunday Service", start: "10:00 AM", songs: 5 },
		{ date: "2026-11-22", title: "2026-11-22 Sunday Service", start: "10:00 AM", songs: 5 },
		{ date: "2026-11-18", title: "2026-11-18 Prayer and Practice", start: "6:30 PM", songs: 2 },
		{ date: "2026-11-15", title: "2026-11-15 Sunday Service", start: "10:00 AM", songs: 5 },
		{ date: "2026-11-08", title: "2026-11-08 Sunday Service", start: "10:00 AM", songs: 4 },
		{ date: "2026-11-01", title: "2026-11-01 Sunday Service", start: "10:00 AM", songs: 4 }
	]
};
const chipDates = (): string[] => Array.from(document.querySelectorAll<HTMLElement>("#setStrip .set-chip")).map((chip) => chip.dataset.date ?? "");

test("web stage home shows a set picker: upcoming first, then recent, each at its own dated link", async () => {
	const requests: string[] = [];
	await bootStage({ payload: pickerSet("2026-11-15"), sets: pickerIndex, requests });
	await settle();
	assert.ok(requests.includes("/api/set/current"));
	const picker = document.getElementById("setPicker")!;
	assert.equal(picker.hidden, false);
	assert.deepEqual(chipDates(), ["2026-11-15", "2026-11-18", "2026-11-22", "2026-11-29", "2026-11-08", "2026-11-01"]);
	assert.deepEqual(Array.from(picker.querySelectorAll(".set-group")).map((label) => label.textContent), ["Upcoming", "Recent"]);

	const chips = Array.from(picker.querySelectorAll<HTMLAnchorElement>(".set-chip"));
	assert.deepEqual(chips.map((chip) => chip.getAttribute("href")), [
		"/2026-11-15", "/2026-11-18", "/2026-11-22", "/2026-11-29", "/2026-11-08", "/2026-11-01"
	]);
	assert.equal(chips[0].getAttribute("aria-current"), "page");
	assert.equal(chips.filter((chip) => chip.hasAttribute("aria-current")).length, 1);
	assert.equal(chips[0].querySelector(".set-chip-when")?.textContent, "Today");
	assert.equal(chips[1].querySelector(".set-chip-kind")?.textContent, "Prayer and Practice");
	assert.equal(chips[1].querySelector(".set-chip-day")?.textContent, "Wed");
	assert.equal(chips[2].querySelector(".set-chip-kind")?.textContent, "Sunday Service");
	assert.ok(chips[4].classList.contains("is-past"));
	assert.match(chips[1].getAttribute("aria-label") ?? "", /Wednesday, November 18, Prayer and Practice/);

	// The footer keeps the full list, grouped the same way.
	const all = document.getElementById("otherSets")!;
	assert.equal(all.hidden, false);
	assert.deepEqual(Array.from(all.querySelectorAll(".set-list-heading")).map((heading) => heading.textContent), ["Upcoming", "Recent"]);
	assert.equal(all.querySelectorAll("a.row").length, 6);
	assert.equal(all.querySelector('a.row[aria-current="page"]')?.getAttribute("href"), "/2026-11-15");
});

test("web stage picker marks the dated page being viewed and labels the next service", async () => {
	const requests: string[] = [];
	await bootStage({
		path: "/2026-11-08",
		payload: pickerSet("2026-11-08"),
		sets: { ...pickerIndex, today: "2026-11-16", current: "2026-11-18" },
		requests
	});
	await settle();
	assert.ok(requests.includes("/api/set/2026-11-08"));
	assert.deepEqual(chipDates(), ["2026-11-18", "2026-11-22", "2026-11-29", "2026-11-15", "2026-11-08", "2026-11-01"]);
	const viewed = document.querySelector<HTMLElement>('#setStrip .set-chip[aria-current="page"]');
	assert.equal(viewed?.dataset.date, "2026-11-08");
	const next = document.querySelector<HTMLElement>('#setStrip .set-chip[data-date="2026-11-18"]');
	assert.equal(next?.querySelector(".set-chip-when")?.textContent, "Next");
	assert.equal(document.querySelector('#setStrip .set-chip[data-date="2026-11-22"] .set-chip-when'), null);
});

test("web stage picker stays out of the way with one set, no index, or the device rehearsal", async () => {
	await bootStage({ payload: pickerSet("2026-11-15"), sets: { today: "2026-11-15", current: "2026-11-15", sets: [pickerIndex.sets[3]] } });
	await settle();
	assert.equal(document.getElementById("setPicker")!.hidden, true);
	assert.equal(document.getElementById("otherSets")!.hidden, true);

	await bootStage({ payload: pickerSet("2026-11-15") });
	await settle();
	assert.equal(document.getElementById("setPicker")!.hidden, true);

	await bootStage({ path: "/device-test", payload: pickerSet("2026-11-15"), sets: pickerIndex });
	await settle();
	assert.equal(document.getElementById("setPicker")!.hidden, true);
});

test("web stage picker paints from the saved index and survives an index without a date", async () => {
	await bootStage({ payload: pickerSet("2026-11-15"), sets: pickerIndex });
	await settle();
	assert.ok(JSON.parse(window.localStorage.getItem("st-stage-sets") ?? "null")?.sets?.length === 6);

	// An older Worker answers without "today": the device's own date groups the list.
	const farFuture = { sets: [{ date: "2999-01-06", title: "2999-01-06 Sunday Service" }, { date: "2001-01-07", title: "2001-01-07 Sunday Service" }] };
	await bootStage({ payload: pickerSet("2026-11-15"), sets: farFuture });
	await settle();
	assert.deepEqual(chipDates(), ["2999-01-06", "2001-01-07"]);
	assert.deepEqual(Array.from(document.querySelectorAll("#setPicker .set-group")).map((label) => label.textContent), ["Upcoming", "Recent"]);
});

test("web stage asks the service worker to keep upcoming sets, and never prunes files itself", () => {
	const html = stageHtml();
	assert.match(html, /postMessage\(\{ type:'cache-sets', keep:setMediaUrls\(\) \}\)/);
	assert.match(html, /event\.data\?\.type!=='sets-cached'/);
	const cacheSetMedia = html.slice(html.indexOf("async function cacheSetMedia"), html.indexOf("document.addEventListener('visibilitychange'"));
	assert.doesNotMatch(cacheSetMedia, /cache\.delete/);
	const sw = readFileSync("web/src/sw.js", "utf8");
	assert.match(sw, /event\.data\?\.type !== "cache-sets"/);
	assert.match(sw, /type: "sets-cached"/);
});

// --- Web stage: staff uploads -------------------------------------------------------
const isoDay = (offset: number): string => {
	const day = new Date(Date.now() + offset * 86400000);
	return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(day);
};
const staffSet = (date: string, extra: Record<string, unknown> = {}) => ({
	schemaVersion: 2,
	service: { title: `${date} Sunday Service`, series: "", date, startLabel: "10:00 AM", footer: "" },
	generatedAt: "2026-11-14T18:00:00.000Z",
	songRows: [1, 3],
	elements: [
		{ type: "prose", kind: "Liturgy", title: "Welcome", markdown: "Hello.", time: "10:00 AM", mins: "3m", host: "Host" },
		{ type: "card", kind: "Song", title: "Song 1", time: "10:03 AM", mins: "3m", host: "Worship Team" },
		{ type: "card", kind: "Sermon", title: "Sermon", time: "10:06 AM", mins: "17m", host: "Preacher Name" },
		{ type: "song", kind: "Song", title: "Be Thou My Vision", key: "D", time: "10:23 AM", mins: "3m", host: "Worship Team", sections: [] }
	],
	...extra
});
const pendingSermon = { type: "pdf", kind: "PDF", title: "Sermon", slot: "Sermon", src: "assets/pending-aaaaaaaaaaaa.pdf", time: "10:06 AM", mins: "17m", host: "Preacher", pending: true, pendingId: "aaaaaaaaaaaa", pendingBy: "Preacher", origin: 2 };
const withPendingSermon = (date: string) => {
	const set = staffSet(date, { pendingRev: "1-abc" });
	set.elements = set.elements.map((el, index) => (index === 2 ? pendingSermon : { ...el, origin: index }));
	return set;
};

type FakeResponse = { status: number; body?: unknown };
class FakeXhr {
	static sent: FakeXhr[] = [];
	static respond: (xhr: FakeXhr) => FakeResponse = () => ({ status: 200, body: { ok: true, id: "aaaaaaaaaaaa" } });
	method = ""; url = ""; status = 0; responseText = "";
	headers: Record<string, string> = {};
	form: FormData | null = null;
	onload: () => void = () => undefined;
	onerror: () => void = () => undefined;
	upload = { progress: null as null | ((event: unknown) => void), addEventListener(_type: string, fn: (event: unknown) => void) { this.progress = fn; } };
	open(method: string, url: string) { this.method = method; this.url = url; }
	setRequestHeader(name: string, value: string) { this.headers[name] = value; }
	send(form: FormData) {
		this.form = form;
		FakeXhr.sent.push(this);
		this.upload.progress?.({ lengthComputable: true, loaded: 1, total: 2 });
		setTimeout(() => {
			const answer = FakeXhr.respond(this);
			if (answer.status === 0) return this.onerror();
			this.status = answer.status;
			this.responseText = JSON.stringify(answer.body ?? {});
			this.onload();
		}, 0);
	}
}

async function bootStaff(payload: unknown, { staff = true, who = null as null | { code: string; name: string } } = {}) {
	for (const key of ["st-stage-staff", "st-stage-staff-who"]) window.localStorage.removeItem(key);
	if (who) window.localStorage.setItem("st-stage-staff-who", JSON.stringify(who));
	FakeXhr.sent = [];
	FakeXhr.respond = () => ({ status: 200, body: { ok: true, id: "aaaaaaaaaaaa" } });
	Object.defineProperty(globalThis, "XMLHttpRequest", { value: FakeXhr, configurable: true });
	const options = { payload, requests: [] as string[] };
	await bootStage(options);
	if (staff) document.getElementById("staffToggle")!.click();
	return options;
}
const staffDialogEl = () => document.getElementById("staffDialog") as HTMLDialogElement;
const dialogText = () => staffDialogEl().textContent ?? "";
const dialogButton = (label: string) => Array.from(staffDialogEl().querySelectorAll("button")).find((button) => button.textContent === label)!;
const fileNamed = (name: string, body = "%PDF-1.7") => new File([body], name);
async function dropOn(target: Element, file: unknown) {
	const event = new window.Event("drop", { bubbles: true, cancelable: true });
	Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files: [file] } });
	target.dispatchEvent(event as unknown as Event);
	await settle();
}
async function fillWho(code: string, name: string) {
	(document.getElementById("staffCode") as HTMLInputElement).value = code;
	(document.getElementById("staffName") as HTMLInputElement).value = name;
	dialogButton("Continue").click();
	await settle(); await settle(); await settle();
}
const rowWraps = () => Array.from(document.querySelectorAll<HTMLElement>("#homeOrder .row-wrap"));

test("web stage shows no upload controls until Staff is tapped, then every row takes a file", async () => {
	await bootStaff(staffSet(isoDay(7)), { staff: false });
	const toggle = document.getElementById("staffToggle")!;
	assert.equal(toggle.textContent, "Staff");
	assert.equal(document.querySelectorAll(".row-add, .add-item, .row-wrap").length, 0);
	assert.equal(document.getElementById("staffBar")!.hidden, true);
	assert.equal(homeRows().length, 4);

	toggle.click();
	assert.equal(toggle.textContent, "Leave staff mode");
	assert.equal(rowWraps().length, 4);
	assert.deepEqual(Array.from(document.querySelectorAll(".row-add")).map((button) => button.getAttribute("aria-label")), [
		"Add a file to Welcome", "Add a file to Song 1", "Add a file to Sermon", "Add a file to Be Thou My Vision"
	]);
	assert.equal(document.querySelector("#homeOrder > .add-item")?.textContent, "Add item");
	assert.match(document.getElementById("staffBar")!.textContent ?? "", /Staff mode\. Drop a file on a row, or tap Add file/);
	// The songs list and the rows themselves are untouched: a tap still opens the item.
	assert.equal(document.querySelectorAll("#homeSongs .row-add").length, 0);
	homeRows()[0].click();
	assert.equal(stageView(), "stage");

	// The choice is remembered on the device, and Done leaves it.
	assert.equal(window.localStorage.getItem("st-stage-staff"), "true");
	Array.from(document.querySelectorAll<HTMLButtonElement>("#staffBar button")).find((button) => button.textContent === "Done")!.click();
	assert.equal(rowWraps().length, 0);
	assert.equal(window.localStorage.getItem("st-stage-staff"), "false");
});

test("web stage takes no files for a past service, even in staff mode", async () => {
	await bootStaff(staffSet(isoDay(-1)));
	assert.equal(document.querySelectorAll(".row-add, .add-item, .row-wrap").length, 0);
	assert.match(document.getElementById("staffBar")!.textContent ?? "", /This service has passed/);
	// Today's service still does.
	await bootStaff(staffSet(isoDay(0)));
	assert.equal(rowWraps().length, 4);
});

test("web stage asks for the staff code and name once, then a drop goes straight to the upload", async () => {
	const date = isoDay(7);
	const options = await bootStaff(staffSet(date));
	await dropOn(rowWraps()[2], fileNamed("Sermon draft.pdf"));
	assert.equal(staffDialogEl().open, true);
	assert.match(dialogText(), /Staff code/);
	assert.match(dialogText(), /Sermon draft\.pdf/);
	assert.equal(FakeXhr.sent.length, 0);

	// A bad entry is caught on the card.
	await fillWho("12", "Preacher");
	assert.match(dialogText(), /The staff code is 4 digits/);
	await fillWho("4821", "  ");
	assert.match(dialogText(), /Add your name/);

	options.payload = withPendingSermon(date);
	await fillWho("4821", "Preacher");
	assert.equal(FakeXhr.sent.length, 1);
	const sent = FakeXhr.sent[0];
	assert.deepEqual([sent.method, sent.url, sent.headers["X-Staff-Code"]], ["POST", "/api/upload", "4821"]);
	const fields = Object.fromEntries(["date", "name", "mode", "category", "slot", "slotIndex", "song", "songOrdinal"].map((key) => [key, sent.form!.get(key)]));
	assert.deepEqual(fields, { date, name: "Preacher", mode: "replace", category: "", slot: "Sermon", slotIndex: "2", song: "", songOrdinal: "0" });
	assert.equal((sent.form!.get("file") as File).name, "Sermon draft.pdf");
	assert.equal(staffDialogEl().open, false);
	assert.equal(document.getElementById("notice")!.textContent, "Sent. It will be filed in the vault in a minute or two.");
	assert.deepEqual(JSON.parse(window.localStorage.getItem("st-stage-staff-who")!), { code: "4821", name: "Preacher" });

	// The file is on its row at once, marked new, and it opens in the PDF viewer like any published PDF.
	const sermon = homeRows()[2];
	assert.equal(sermon.querySelector(".new-chip")?.textContent, "new");
	assert.equal(sermon.querySelector(".key-chip.is-file")?.textContent, "PDF");
	assert.match(document.getElementById("staffBar")!.textContent ?? "", /Sending as Preacher/);

	// Second file, same device: no code card. The row has a file now, so it asks what to do with it.
	await dropOn(rowWraps()[2], fileNamed("Response.md", "Thanks be to God."));
	assert.match(dialogText(), /Sermon already has a file/);
	assert.deepEqual(Array.from(staffDialogEl().querySelectorAll("button")).map((button) => button.textContent), ["Replace", "Add before", "Add after", "Cancel"]);
	dialogButton("Add after").click();
	await settle(); await settle(); await settle();
	assert.equal(FakeXhr.sent.length, 2);
	assert.deepEqual([FakeXhr.sent[1].form!.get("mode"), FakeXhr.sent[1].form!.get("slot"), FakeXhr.sent[1].form!.get("slotIndex")], ["after", "Sermon", "2"]);

	// An empty row never asks: it just sends. Song rows say which song they are.
	await dropOn(rowWraps()[3], fileNamed("Amazing Grace.chordpro", "{title: Amazing Grace}"));
	dialogButton("Replace").click();
	await settle(); await settle(); await settle();
	assert.deepEqual([FakeXhr.sent[2].form!.get("song"), FakeXhr.sent[2].form!.get("songOrdinal"), FakeXhr.sent[2].form!.get("slotIndex")], ["1", "2", "3"]);
	await dropOn(rowWraps()[1], fileNamed("Come Thou Fount.chordpro", "{title: Come Thou Fount}"));
	await settle(); await settle();
	assert.equal(FakeXhr.sent.length, 4);
	assert.deepEqual([FakeXhr.sent[3].form!.get("mode"), FakeXhr.sent[3].form!.get("songOrdinal")], ["replace", "1"]);
});

test("web stage shows a pending file to everyone, staff or not, in the same PDF viewer", async () => {
	await bootStaff(withPendingSermon(isoDay(7)), { staff: false });
	const sermon = homeRows()[2];
	assert.equal(sermon.querySelector(".new-chip")?.textContent, "new");
	assert.equal(homeRows().filter((row) => row.querySelector(".new-chip")).length, 1);
	// A sermon PDF is not a song: the Songs list keeps only the rows the set marks as songs.
	assert.deepEqual(Array.from(document.querySelectorAll("#homeSongs .row-title")).map((title) => title.textContent), ["Be Thou My Vision"]);
	sermon.click();
	const reader = document.querySelector<HTMLElement>("#chart .pdf-reader-host");
	assert.equal(reader?.dataset.src, "/assets/pending-aaaaaaaaaaaa.pdf");
});

test("web stage Add item asks what the file is and sends it for the end of the order", async () => {
	await bootStaff(staffSet(isoDay(7)), { who: { code: "4821", name: "Reader" } });
	await dropOn(document.getElementById("staffAddItem")!, fileNamed("Closing Prayer.md", "Amen."));
	assert.match(dialogText(), /What is this\?/);
	assert.deepEqual(Array.from(staffDialogEl().querySelectorAll("button")).map((button) => button.textContent), ["Song", "Sermon", "Liturgy", "Other", "Cancel"]);
	dialogButton("Liturgy").click();
	await settle(); await settle(); await settle();
	const form = FakeXhr.sent[0].form!;
	assert.deepEqual([form.get("mode"), form.get("category"), form.get("slotIndex"), form.get("slot")], ["append", "Liturgy", "-1", ""]);

	// Cancel sends nothing.
	await dropOn(document.getElementById("staffAddItem")!, fileNamed("Notices.pdf"));
	dialogButton("Cancel").click();
	await settle();
	assert.equal(FakeXhr.sent.length, 1);
	assert.equal(staffDialogEl().open, false);
});

test("web stage says plainly why a file was not sent: wrong code, lockout, size, type, offline", async () => {
	const who = { code: "0000", name: "Preacher" };
	await bootStaff(staffSet(isoDay(7)), { who });

	// Wrong code: the card comes back with the tries left, the code is forgotten, the file is kept.
	FakeXhr.respond = () => ({ status: 401, body: { reason: "code", triesLeft: 4 } });
	await dropOn(rowWraps()[2], fileNamed("Sermon.pdf"));
	await settle(); await settle();
	assert.match(dialogText(), /That code did not match\. 4 tries left\./);
	assert.equal((document.getElementById("staffName") as HTMLInputElement).value, "Preacher");
	assert.equal(JSON.parse(window.localStorage.getItem("st-stage-staff-who")!).code, "");
	FakeXhr.respond = () => ({ status: 200, body: { ok: true } });
	await fillWho("4821", "Preacher");
	assert.equal(FakeXhr.sent.length, 2);
	assert.equal(FakeXhr.sent[1].headers["X-Staff-Code"], "4821");
	assert.equal(staffDialogEl().open, false);

	// Locked out: how many minutes, and no retry button.
	FakeXhr.respond = () => ({ status: 429, body: { reason: "locked", minutes: 12 } });
	await dropOn(rowWraps()[2], fileNamed("Sermon.pdf"));
	await settle(); await settle();
	assert.match(dialogText(), /Not sent/);
	assert.match(dialogText(), /Too many wrong codes\. Uploads from this network are locked for 12 more minutes\./);
	assert.deepEqual(Array.from(staffDialogEl().querySelectorAll("button")).map((button) => button.textContent), ["Close"]);
	dialogButton("Close").click();
	await settle();

	// Too big and wrong type are caught before anything is sent.
	const before = FakeXhr.sent.length;
	await dropOn(rowWraps()[2], { name: "Sermon video.pdf", size: 26 * 1024 * 1024 + 1 });
	assert.match(dialogText(), /That file is 27 MB\. The limit is 25 MB\./);
	dialogButton("Close").click();
	await dropOn(rowWraps()[2], fileNamed("Sermon.docx"));
	assert.match(dialogText(), /Only PDF, \.chordpro and \.md files can be added here\./);
	dialogButton("Close").click();
	assert.equal(FakeXhr.sent.length, before);

	// The server's own answers read the same way.
	window.localStorage.setItem("st-stage-staff-who", JSON.stringify({ code: "4821", name: "Preacher" }));
	for (const [answer, words] of [
		[{ status: 413, body: { reason: "size" } }, /too big\. The limit is 25 MB/],
		[{ status: 415, body: { reason: "type" } }, /does not look like a real PDF/],
		[{ status: 403, body: { reason: "past" } }, /This service has passed/],
		[{ status: 503, body: { reason: "not-configured" } }, /not switched on/],
		[{ status: 0 }, /connection dropped before the file was sent\. Nothing was saved/]
	] as Array<[FakeResponse, RegExp]>) {
		FakeXhr.respond = () => answer;
		await dropOn(rowWraps()[2], fileNamed("Sermon.pdf"));
		await settle(); await settle();
		assert.match(dialogText(), words);
		dialogButton("Close").click();
		await settle();
	}

	// Offline: nothing is queued, and the person is told it needs a connection.
	const sentSoFar = FakeXhr.sent.length;
	Object.defineProperty(window.navigator, "onLine", { value: false, configurable: true });
	try {
		await dropOn(rowWraps()[2], fileNamed("Sermon.pdf"));
		assert.match(dialogText(), /needs a connection, and this device is offline\. Nothing was sent\./);
		assert.ok(dialogButton("Try again"));
		dialogButton("Close").click();
		await settle();
		assert.equal(FakeXhr.sent.length, sentSoFar);
	} finally {
		Object.defineProperty(window.navigator, "onLine", { value: true, configurable: true });
	}
});

test("web stage shows a placeholder host as its role, never as a person", async () => {
	const card = (title: string, host: string) => ({ type: "card", kind: "Service", title, time: "10:00 AM", mins: "3m", host });
	await bootStage({
		payload: {
			generatedAt: "fixed",
			service: { title: "Test Stage", date: "2026-11-22", series: "" },
			elements: [
				card("Sermon", "Preacher Name"),
				card("Song 1", "Song Leader Name"),
				card("Welcome", "Name"),
				card("Communion", "Pastor Name, Worship Team"),
				card("Benediction", "Preacher"),
				card("Reading", "Mary Smith"),
				card("Naming", "Named")
			]
		}
	});
	const subs = homeRows().map((row) => row.querySelector(".row-sub")?.textContent);
	assert.deepEqual(subs, [
		"Service · Preacher",
		"Service · Song Leader",
		"Service",
		"Service · Pastor, Worship Team",
		"Service · Preacher",
		"Service · Mary Smith",
		"Service · Named"
	]);
	assert.doesNotMatch(document.getElementById("homeOrder")?.textContent ?? "", /\bName\b/);

	// The same on the item's own page.
	homeRows()[0].click();
	assert.equal(document.querySelector("#chart .elem-meta")?.textContent, "Preacher · 3m");
	assert.doesNotMatch(document.getElementById("chart")?.textContent ?? "", /Preacher Name/);
});

test("web stage gives the order of service the full width when there is no songs column", async () => {
	window.localStorage.setItem("st-stage-staff", "true");
	try {
		await bootStage({
			payload: {
				generatedAt: "fixed",
				service: { title: "Test Stage", date: "2999-01-03", series: "" },
				elements: [
					{ type: "card", kind: "Song", title: "Song 1", time: "10:00 AM", mins: "3m", host: "Worship Team" },
					{ type: "card", kind: "Sermon", title: "Sermon", time: "10:03 AM", mins: "17m", host: "Preacher Name" }
				]
			}
		});
		// No charts: the Songs section is hidden, and it sits directly before the order of service.
		const songs = document.getElementById("homeSongsSection") as HTMLElement;
		assert.equal(songs.hidden, true);
		assert.equal(songs.nextElementSibling?.querySelector("#homeOrder") !== null, true);
		assert.equal(songs.parentElement?.className, "home-grid");
		// The wide-screen rule that lets the order span both columns in that case.
		const wide = stageHtml().match(/@media \(min-width:900px\)\{\s*\.home-grid \{[^}]*\}[\s\S]*?\n\}/)?.[0] ?? "";
		assert.match(wide, /\.home-grid > section\[hidden\] \+ section \{ grid-column:1 \/ -1; \}/);
	} finally {
		window.localStorage.removeItem("st-stage-staff");
	}
});
