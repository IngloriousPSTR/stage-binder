import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { MarkdownView, Notice, Platform, TFile, WorkspaceLeaf } from "./ui/obsidian-mock";
import { Window } from "happy-dom";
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

const settle = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

/** Longer than Preview waits before it opens the print dialog. */
const PRINT_WAIT = 90;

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

test("mixed-format services preserve order and render text and PDFs", async () => {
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
	assert.match(css, /\.sb-stage-topbar\.has-action\s*\{[^}]*minmax\(0, 1fr\) auto 44px 44px/);
	assert.match(css, /@media\s*\(pointer:\s*coarse\)\s*\{\s*button\.sb-stage-action\s*\{\s*min-height:\s*44px/);
	assert.match(css, /@media\s*\(pointer:\s*coarse\)[\s\S]*?button\.sb-stage-icon-btn\s*>\s*svg\s*\{[\s\S]*?width:\s*24px;[\s\S]*?height:\s*24px;/);
	assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.sb-chord-dock\s*\{[\s\S]*?transition:\s*none/);
	assert.match(css, /@media\s+screen\s+and\s+\(max-width:\s*700px\)[\s\S]*?\.sb-performance \.sb-perf-columns[\s\S]*?display:\s*none/);
	assert.match(css, /@media\s+screen\s+and\s+\(max-width:\s*700px\)[\s\S]*?\.sb-chart\.sb-cols-2[\s\S]*?\.sb-chart\.sb-cols-3[\s\S]*?column-count:\s*1/);
	assert.match(css, /\.cm-tooltip\.sb-hover-tooltip-host\s*\{/);
	assert.doesNotMatch(css, /:has\(/);
	assert.doesNotMatch(css, /!important/);
	assert.match(hover, /mount: \(\) => dom\.parentElement\?\.classList\.add\("sb-hover-tooltip-host"\)/);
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
	assert.match(sections[4].textContent ?? "", /Export chart[\s\S]*Export set/);
	assert.doesNotMatch(sections[4].textContent ?? "", /Publish/);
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

// --- v1.0.3: printing (issue #8) --------------------------------------------------

const PRINT_SONG = [
	"{title: Paper Lantern}", "{key: D}", "{capo: 2}", "{form: V1 C}", "",
	"{verse 1}", "[D5]Fold the [E5]corners", "", "{chorus}", "[G]Paper lantern"
].join("\n");

/** Open PRINT_SONG in a Preview and return the pieces a print test needs. */
async function openPrintPreview(settings: Record<string, unknown> = {}) {
	resetDom();
	document.title = "Vault - Obsidian";
	const app = appWithReads(() => PRINT_SONG);
	const plugin = pluginFor(app);
	Object.assign(plugin.settings, { diagramPlacement: "chart-top", formStripPreview: true, formHighlight: false }, settings);
	const notes: { path: string; text: string }[] = [];
	plugin.createSongPrintNote = async (file: TFile, text: string) => void notes.push({ path: file.path, text });
	const { ChartView } = await import("../src/ui/chart-view");
	const view = new ChartView(new WorkspaceLeaf(app) as never, plugin);
	document.body.append(view.contentEl);
	await view.setFile(song("Songs/Paper Lantern.chordpro") as never);
	const pressPrint = async (taps = 1) => {
		const button = view.contentEl.querySelector<HTMLButtonElement>(".sb-stage-topbar > .sb-stage-action");
		assert.equal(button?.textContent, "Export PDF");
		for (let i = 0; i < taps; i++) button.click();
		await settle(PRINT_WAIT);
	};
	Notice.shown.length = 0;
	return { view, plugin, notes, pressPrint };
}

function stubPrint(print: () => void): () => void {
	const target = window as unknown as { print: () => void };
	const before = target.print;
	target.print = print;
	return () => {
		target.print = before;
	};
}

test("Preview prints a copy of the chart with its diagrams, then cleans up", async () => {
	const { view, notes, pressPrint } = await openPrintPreview();
	let printed: { html: string; title: string; printing: boolean } | null = null;
	const restore = stubPrint(() => {
		printed = {
			html: document.querySelector("body > .print.theme-light.sb-print-sheet")?.innerHTML ?? "",
			title: document.title,
			printing: document.body.classList.contains("sb-printing")
		};
	});
	try {
		const shown = view.contentEl.querySelector(".sb-chart");
		assert.ok(shown);
		await pressPrint();
		assert.ok(printed, "the print dialog opened");
		const { html, title, printing } = printed as { html: string; title: string; printing: boolean };
		assert.equal(html, shown.outerHTML);
		for (const name of ["D5", "E5", "G"]) assert.match(html, new RegExp(`sb-strip-name[^>]*>${name}<`));
		assert.equal(title, "Paper Lantern");
		assert.ok(printing);

		window.dispatchEvent(new Event("afterprint"));
		assert.equal(document.querySelectorAll(".sb-print-sheet").length, 0);
		assert.ok(!document.body.classList.contains("sb-printing"));
		assert.equal(document.title, "Vault - Obsidian");
		assert.deepEqual(notes, []);
	} finally {
		restore();
	}
});

test("printing twice never leaves two copies, and a failed dialog falls back to a note", async () => {
	const { notes, pressPrint } = await openPrintPreview();
	let restore = stubPrint(() => undefined);
	await pressPrint();
	await pressPrint();
	restore();
	assert.equal(document.querySelectorAll(".sb-print-sheet").length, 1);
	window.dispatchEvent(new Event("afterprint"));
	assert.equal(document.title, "Vault - Obsidian");

	const logged = console.error;
	console.error = () => undefined;
	restore = stubPrint(() => {
		throw new Error("no printer");
	});
	try {
		await pressPrint();
	} finally {
		restore();
		console.error = logged;
	}
	assert.equal(document.querySelectorAll(".sb-print-sheet").length, 0);
	assert.ok(!document.body.classList.contains("sb-printing"));
	assert.equal(notes.length, 1);
});

test("Export PDF is one labelled button in Preview's bar, not in Tools or Performance", async () => {
	const { view } = await openPrintPreview();
	const exports = () => Array.from(view.contentEl.querySelectorAll("button"))
		.filter((el) => /pdf|print/i.test(`${el.textContent} ${el.getAttribute("aria-label")}`));
	assert.equal(exports().length, 1);
	view.contentEl.querySelector<HTMLButtonElement>('button[aria-label="Open tools"]')?.click();
	assert.ok(view.contentEl.querySelector('button[aria-label="Enter performance mode"]'), "Tools is open");
	assert.equal(exports().length, 1);
	assert.equal(exports()[0].getAttribute("aria-label"), "Export PDF or print");
	assert.equal(exports()[0].nextElementSibling?.getAttribute("aria-label"), "Open tools");
	assert.doesNotMatch(readFileSync("src/ui/performance.ts", "utf8"), /\baction: \{/);
});

test("desktop says where Save as PDF is before the dialog opens, once per export", async () => {
	const { pressPrint } = await openPrintPreview();
	const seen: string[][] = [];
	let restore = stubPrint(() => void seen.push([...Notice.shown]));
	const mac = /print window, open the PDF menu and choose Save as PDF/;
	try {
		await pressPrint(3);
		assert.equal(seen.length, 1, "three quick taps open one dialog");
		assert.equal(seen[0].length, 1);
		assert.match(seen[0][0], mac);
		await pressPrint();
		assert.equal(seen.length, 2, "and the next export works");
		Object.assign(Platform, { isMacOS: false, isWin: true });
		await pressPrint();
		assert.match(Notice.shown.at(-1) ?? "", /Microsoft Print to PDF/);
		Object.assign(Platform, { isWin: false });
		await pressPrint();
		assert.match(Notice.shown.at(-1) ?? "", /Print to File/);
	} finally {
		Object.assign(Platform, { isMacOS: true, isWin: false });
		restore();
	}
	// No dialog, so no advice about one.
	const logged = console.error;
	console.error = () => undefined;
	restore = stubPrint(() => {
		throw new Error("no printer");
	});
	try {
		await pressPrint();
	} finally {
		restore();
		console.error = logged;
	}
	assert.match(Notice.shown.at(-1) ?? "", /^hidden: .*Save as PDF/);
});

test("mobile Preview makes a print note of the chart as shown", async () => {
	const { view, notes, pressPrint } = await openPrintPreview();
	let dialogs = 0;
	const restore = stubPrint(() => void dialogs++);
	Platform.isDesktopApp = false;
	try {
		await (view as unknown as { setOffset(offset: number): Promise<void> }).setOffset(2);
		await pressPrint(2);
	} finally {
		Platform.isDesktopApp = true;
		restore();
	}
	assert.equal(dialogs, 0);
	assert.deepEqual(Notice.shown, []);
	assert.equal(notes.length, 1);
	assert.equal(notes[0].path, "Songs/Paper Lantern.chordpro");
	assert.match(notes[0].text, /\{key: E\}/);
	assert.match(notes[0].text, /\[E5\]Fold the \[F#5\]corners/);
});

test("chord shapes reach print notes by default and leave ordinary notes alone", async () => {
	const { renderChordproBlock } = await import("../src/ui/codeblock");
	const render = (diagramPlacement: string, frontmatter: Record<string, unknown> | null) => {
		resetDom();
		const plugin = pluginFor(appWithReads(() => ""));
		plugin.settings.diagramPlacement = diagramPlacement;
		const el = document.body.createDiv();
		renderChordproBlock(plugin, PRINT_SONG, el, frontmatter);
		return {
			names: Array.from(el.querySelectorAll(".sb-strip-name")).map((name) => name.textContent),
			meta: el.querySelector(".sb-chart-meta")?.textContent ?? null
		};
	};
	const printNote = { cssclasses: ["sb-print-note"] };
	const shapes = ["D5", "E5", "G"];

	assert.deepEqual(render("chart-top", printNote).names, shapes);
	assert.deepEqual(render("inline", printNote).names, shapes);
	assert.deepEqual(render("sidebar", printNote).names, []);
	assert.deepEqual(render("off", printNote).names, []);
	assert.match(render("off", printNote).meta ?? "", /Key: D.*Capo: 2/);

	// Exactly the 1.0.2 behavior for every other note.
	for (const frontmatter of [null, { cssclasses: ["wide"] }]) {
		assert.deepEqual(render("chart-top", frontmatter).names, []);
		assert.deepEqual(render("inline", frontmatter).names, shapes);
		assert.equal(render("inline", frontmatter).meta, null);
	}
});

/** A StageBinderPlugin over an in-memory vault. Files on `disk` are not indexed. */
async function printPlugin(files: Record<string, string>, disk: string[] = []) {
	const { default: StageBinderPlugin } = await import("../src/main");
	const opened: string[] = [];
	const written: string[] = [];
	const modes: unknown[] = [];
	const views: MarkdownView[] = [];
	const byPath = new Map(Object.keys(files).map((path) => [path, song(path)]));
	const vault = {
		read: async (file: TFile) => files[file.path],
		getAbstractFileByPath: (path: string): unknown => byPath.get(path) ?? null,
		adapter: { exists: async (path: string) => path in files || disk.includes(path) },
		create: async (path: string, text: string) => {
			if (path in files || disk.includes(path)) throw new Error("File already exists.");
			files[path] = text;
			written.push(path);
			byPath.set(path, song(path));
			return byPath.get(path);
		},
		process: async (file: TFile, change: (text: string) => string) => {
			const before = files[file.path];
			files[file.path] = change(before);
			if (files[file.path] !== before) written.push(file.path);
			return files[file.path];
		}
	};
	const app = {
		vault,
		// Nothing may trust this: it says that every note is a print note.
		metadataCache: { getFileCache: () => ({ frontmatter: { cssclasses: ["sb-print-note"] } }) },
		workspace: {
			getLeaf: () => ({
				openFile: async (file: TFile, state?: any) => {
					opened.push(file.path);
					modes.push(state?.state?.mode);
				}
			}),
			getLeavesOfType: () => views.map((view) => ({ view }))
		}
	};
	const plugin = new (StageBinderPlugin as any)(app, {});
	plugin.exportFolderFor = async () => "Prints/";
	Notice.shown.length = 0;
	return { plugin, vault, files, opened, written, modes, views };
}

const SET_SONGS = { "Songs/One.chordpro": "{key: D}\n[D5]One", "Songs/Two.chordpro": "{key: G}\n[G]Two" };

/** The two commands that write "<name> - Print.md", over the same vault. */
const PRINT_PATHS = {
	song: {
		run: (plugin: any, text = "[D5]One") => plugin.createSongPrintNote(song("Songs/Sunday.chordpro"), text)
	},
	setlist: {
		run: (plugin: any, text = "[D5]One", source = "Sets/Sunday.md") => {
			plugin.app.vault.read = ((read) => async (file: TFile) =>
				file.path === "Songs/One.chordpro" ? text : read(file))(plugin.app.vault.read);
			plugin.setlistContext = async () => ({
				source: song(source),
				songs: [{ file: song("Songs/One.chordpro"), key: null, label: null }]
			});
			return plugin.createPrintNote();
		}
	}
};
const PRINT_ONE = "Prints/Sunday - Print.md";
const PRINT_TWO = "Prints/Sunday - Print 2.md";

for (const [kind, { run }] of Object.entries(PRINT_PATHS)) {
	test(`${kind} print note: created once, then refreshed in place`, async () => {
		const { plugin, files, opened, modes } = await printPlugin({});
		await run(plugin, "[D5]One");
		assert.match(files[PRINT_ONE], /^---\ncssclasses:\n {2}- sb-print-note\nstage-binder-print: v1-[0-9a-f]{8}\n---\n/);
		await run(plugin, "[E5]One");
		assert.match(files[PRINT_ONE], /\[E5\]One/);
		assert.doesNotMatch(files[PRINT_ONE], /\[D5\]One/);
		assert.deepEqual(Object.keys(files), [PRINT_ONE]);
		assert.deepEqual(opened, [PRINT_ONE, PRINT_ONE]);
		assert.deepEqual(modes, ["preview", "preview"], "rendered, with the next step on top");
		assert.match(files[PRINT_ONE], /<strong>Ready to export\. Open this note's menu and choose Export to PDF\.<\/strong>/);
		assert.deepEqual(Notice.shown, Array(2).fill(`Print note ready: ${PRINT_ONE}.`));
		// A phone's notice would cover the menu to open next. The note says it all.
		Platform.isDesktopApp = false;
		try {
			await run(plugin, "[F5]One");
			assert.equal(Notice.shown.length, 2);
			files[PRINT_ONE] += "Mine";
			await run(plugin, "[F5]One");
			assert.match(Notice.shown[2], /was left as it is/);
		} finally {
			Platform.isDesktopApp = true;
		}
	});

	test(`${kind} print note: never replaces a note with the user's text`, async () => {
		const made = await printPlugin({});
		await run(made.plugin);
		const generated = made.files[PRINT_ONE];
		const userNotes: Record<string, string> = {
			"plain note": "My own notes",
			"marker in the body": "I style these with `sb-print-note` and stage-binder-print: v1-00000000",
			"marker class in its properties": "---\ncssclasses:\n  - sb-print-note\n---\n\nMy own notes",
			"generated note with an added line": generated + "\nAsk Sam about the bridge.\n",
			"generated note with a fixed chord": generated.replace("[D5]", "[D]"),
			"1.0.2 print note": "# Sunday\n\nGenerated from [[Sunday]] by Stage Binder.\n\n---\n\n```chordpro\n[D5]One\n```\n",
			"empty note": ""
		};
		for (const [what, text] of Object.entries(userNotes)) {
			const { plugin, files, opened, written } = await printPlugin({ [PRINT_ONE]: text });
			await run(plugin);
			await run(plugin, "[E5]One");
			assert.equal(files[PRINT_ONE], text, what);
			// The print note still gets made, once, under the next free name.
			assert.deepEqual(Object.keys(files), [PRINT_ONE, PRINT_TWO], what);
			assert.match(files[PRINT_TWO], /\[E5\]One/);
			assert.deepEqual(written, [PRINT_TWO, PRINT_TWO], what);
			assert.deepEqual(opened, [PRINT_TWO, PRINT_TWO], what);
			assert.match(Notice.shown[0], /Sunday - Print 2\.md.*Sunday - Print\.md was left as it is/);
		}
	});

	test(`${kind} print note: typing not yet saved, or saved mid-check, is kept`, async () => {
		const typing = await printPlugin({});
		await run(typing.plugin);
		const generated = typing.files[PRINT_ONE];
		typing.views.push(new MarkdownView(song(PRINT_ONE), generated + "\nTyped a second ago"));
		await run(typing.plugin, "[E5]One");
		assert.equal(typing.files[PRINT_ONE], generated);
		assert.match(typing.files[PRINT_TWO], /\[E5\]One/);

		// The file changes between the first look and the write.
		const race = await printPlugin({ [PRINT_ONE]: generated });
		const process = race.vault.process;
		race.vault.process = async (file, change) => {
			race.files[file.path] += "\nSynced from the phone";
			return process(file, change);
		};
		await run(race.plugin, "[E5]One");
		assert.equal(race.files[PRINT_ONE], generated + "\nSynced from the phone");
		assert.match(race.files[PRINT_TWO], /\[E5\]One/);
	});

	test(`${kind} print note: steps around files Obsidian has not indexed, and folders`, async () => {
		const hidden = await printPlugin({}, [PRINT_ONE]);
		await run(hidden.plugin);
		assert.deepEqual(hidden.written, [PRINT_TWO]);

		const folder = await printPlugin({});
		const lookup = folder.vault.getAbstractFileByPath;
		folder.vault.getAbstractFileByPath = (path) => (path === PRINT_ONE ? { path } : lookup(path));
		await run(folder.plugin);
		assert.deepEqual(folder.written, [PRINT_TWO]);
	});

	test(`${kind} print note: a failed save says so and opens nothing`, async () => {
		const { plugin, vault, files, opened } = await printPlugin({});
		vault.create = async () => {
			throw new Error("disk full");
		};
		const logged = console.error;
		console.error = () => undefined;
		try {
			await run(plugin);
		} finally {
			console.error = logged;
		}
		assert.deepEqual([Object.keys(files), opened], [[], []]);
		assert.match(Notice.shown.join(), /Could not save the print note/);
	});
}

test("print notes of a song and two setlists with one name do not replace each other", async () => {
	const { plugin, files } = await printPlugin({});
	await PRINT_PATHS.song.run(plugin, "[A]Song");
	await PRINT_PATHS.setlist.run(plugin, "[B]Morning", "Morning/Sunday.md");
	await PRINT_PATHS.setlist.run(plugin, "[C]Evening", "Evening/Sunday.md");
	assert.deepEqual(Object.keys(files), [PRINT_ONE, PRINT_TWO, "Prints/Sunday - Print 3.md"]);
	assert.match(files[PRINT_ONE], /\[A\]Song/);
	assert.match(files[PRINT_TWO], /\[B\]Morning/);
	// Each one finds its own note again.
	await PRINT_PATHS.setlist.run(plugin, "[E]Evening", "Evening/Sunday.md");
	assert.equal(Object.keys(files).length, 3);
	assert.match(files["Prints/Sunday - Print 3.md"], /\[E\]Evening/);
});

// --- v1.0.3: printing a print note ------------------------------------------------

const GRACE = "Prints/Amazing Grace - Print.md";
const GRACE_TWICE = "Prints/Amazing Grace - Print - Print.md";
const GRACE_SONG = "{title: Amazing Grace}\n{key: G}\n\n{comment: Verse 1}\nAmazing [G]grace, how [C]sweet";

/** What the first 1.0.3 previews made from a print note: that note inside a second one. */
function nestedNote(title: string, inner: string): string {
	return `---\ncssclasses:\n  - sb-print-note\nstage-binder-print: v1-00000000\n---\n\n# ${title}\n\n` +
		`<span class="sb-print-help">Generated by Stage Binder from the chart Preview.</span>\n\n---\n\n\`\`\`chordpro\n${inner}\n\`\`\`\n`;
}
const NESTED_GRACE = nestedNote(
	"Amazing Grace - Print",
	`# Amazing Grace\n\n<span class="sb-print-help">Generated by Stage Binder from the chart Preview.</span>\n\n---\n\n\`\`\`chordpro\n${GRACE_SONG}\n\`\`\``
);

test("printing a print note opens it and never wraps it", async () => {
	const made = await printPlugin({});
	await made.plugin.createSongPrintNote(song("Songs/Amazing Grace.chordpro"), GRACE_SONG);
	const generated = made.files[GRACE];
	const notes: Record<string, string> = {
		generated,
		edited: generated + "\nAsk Sam about the bridge.\n",
		"1.0.2": `# Amazing Grace\n\nGenerated from [[Amazing Grace]] by Stage Binder. Rerun it.\n\n---\n\n\`\`\`chordpro\n${GRACE_SONG}\n\`\`\`\n`
	};
	for (const [what, text] of Object.entries(notes)) {
		for (const desktop of [true, false]) {
			Platform.isDesktopApp = desktop;
			try {
				const { plugin, files, opened, written } = await printPlugin({ [GRACE]: text });
				await plugin.printSong(song(GRACE));
				await plugin.printSong(song(GRACE));
				assert.deepEqual(files, { [GRACE]: text }, what);
				assert.deepEqual([written, opened], [[], [GRACE, GRACE]], what);
				assert.match(Notice.shown[0], /is ready to export\. Open its menu and choose Export to PDF/);
			} finally {
				Platform.isDesktopApp = true;
			}
		}
	}
});

test("Preview's Export PDF button on a print note opens the note, with no print dialog", async () => {
	const { view, plugin, notes, pressPrint } = await openPrintPreview();
	const opened: string[] = [];
	plugin.openPrintNote = async (file: TFile) => void opened.push(file.path);
	let dialogs = 0;
	const restore = stubPrint(() => void dialogs++);
	try {
		view.app.vault.cachedRead = async () => NESTED_GRACE;
		await view.setFile(song(GRACE_TWICE) as never);
		const shown = view.contentEl.querySelector(".sb-chart")?.textContent ?? "";
		assert.match(shown, /Amazing/);
		assert.doesNotMatch(shown, /```|---|Generated|cssclasses/);
		await pressPrint();
		Platform.isDesktopApp = false;
		await view.printChart();
	} finally {
		Platform.isDesktopApp = true;
		restore();
	}
	assert.deepEqual([opened, notes, dialogs], [[GRACE_TWICE, GRACE_TWICE], [], 0]);
});

test("a note that is open already is shown where it is", async () => {
	const { plugin, opened, views } = await printPlugin({ [GRACE]: NESTED_GRACE.replace(/```chordpro\n# /, "# ") });
	const shown: unknown[] = [];
	views.push(new MarkdownView(song("Other.md"), ""), new MarkdownView(song(GRACE), ""));
	plugin.app.workspace.revealLeaf = async (leaf: any) => void shown.push(leaf.view);
	plugin.app.workspace.setActiveLeaf = (leaf: any) => void shown.push(leaf.view);
	await plugin.printSong(song(GRACE));
	assert.deepEqual([opened, shown], [[], [views[1], views[1]]]);

	// Left in editing view: the same tab goes to reading view, no second tab.
	const switched: unknown[] = [];
	views[1].mode = "source";
	plugin.app.workspace.getLeavesOfType = () => views.map((view) => ({
		view, openFile: async (file: TFile, state: any) => void switched.push([file.path, state.state.mode])
	}));
	await plugin.createSongPrintNote(song("Songs/Amazing Grace.chordpro"), GRACE_SONG);
	await plugin.printSong(song(GRACE));
	assert.deepEqual(switched, [[GRACE, "preview"]]);
	assert.deepEqual(opened, ["Prints/Amazing Grace - Print 2.md"], "the edited note was kept");
});

test("an open song's own menu leads to Preview; other notes and menus do not change", async () => {
	const generated = await printPlugin({});
	await generated.plugin.createSongPrintNote(song("Songs/Amazing Grace.chordpro"), GRACE_SONG);
	const { plugin, files, written } = await printPlugin({});
	const previews: string[] = [];
	plugin.openChartPreview = async (file: TFile) => void previews.push(file.path);
	const menuFor = (path: string, text: string, leaf?: (file: TFile) => unknown) => {
		const file = song(path);
		const items: Record<string, any>[] = [];
		const menu = {
			addItem(build: (item: any) => void) {
				const values: Record<string, any> = {};
				const item: any = new Proxy({}, { get: (_t, name: string) => (value: unknown) => ((values[name] = value), item) });
				build(item);
				items.push(values);
			}
		};
		plugin.addPreviewMenuItem(menu, file, leaf ? leaf(file) : { view: new MarkdownView(file, text) });
		return items;
	};
	for (const [path, text] of [
		["Songs/Amazing Grace.chordpro", GRACE_SONG],
		["Songs/Grace.md", `---\ntitle: Grace\nkey: G\n---\nNotes\n\n\`\`\`chordpro\n[G]Grace\n\`\`\``]
	]) {
		const items = menuFor(path, text);
		assert.equal(items.length, 1, path);
		assert.equal(items[0].setTitle, "Preview chart for PDF export");
		assert.equal(items[0].setSection, "action");
		items[0].onClick();
		assert.equal(previews.at(-1), path);
	}
	assert.deepEqual(menuFor(GRACE, generated.files[GRACE]), [], "a print note has its own Export to PDF");
	assert.deepEqual(menuFor("Sets/Sunday.md", "[[One]]\n[[Two]]"), [], "a setlist");
	assert.deepEqual(menuFor("Diary.md", "Bought strings today."), [], "an ordinary note");
	assert.deepEqual(menuFor("Songs/One.chordpro", GRACE_SONG, () => null), [], "the file list");
	assert.deepEqual(menuFor("Songs/One.chordpro", GRACE_SONG, () => ({ view: new MarkdownView(song("Other.chordpro"), GRACE_SONG) })), []);
	assert.deepEqual([files, written, Notice.shown], [{}, [], []], "nothing was written");
});

test("a nested print note is kept, and its song opens in a clean one", async () => {
	const fresh = await printPlugin({ [GRACE_TWICE]: NESTED_GRACE });
	await fresh.plugin.printSong(song(GRACE_TWICE));
	await fresh.plugin.printSong(song(GRACE_TWICE));
	assert.equal(fresh.files[GRACE_TWICE], NESTED_GRACE);
	assert.deepEqual(Object.keys(fresh.files), [GRACE_TWICE, GRACE]);
	assert.deepEqual(fresh.opened, [GRACE, GRACE]);
	const clean = fresh.files[GRACE];
	assert.ok(clean.includes("```chordpro\n" + GRACE_SONG + "\n```\n"));
	assert.equal(clean.match(/^```/gm)?.length, 2);
	assert.doesNotMatch(clean, /^# |- Print/m);

	// The note it came from is still there with the same song: use that one.
	const mine = clean + "\nMy own line\n";
	const both = await printPlugin({ [GRACE]: mine, [GRACE_TWICE]: NESTED_GRACE });
	await both.plugin.printSong(song(GRACE_TWICE));
	assert.deepEqual([both.written, both.opened], [[], [GRACE]]);

	// It holds something else by now: leave it alone and take the next free name.
	const changed = await printPlugin({ [GRACE]: clean.replace("[C]", "[Am]"), [GRACE_TWICE]: NESTED_GRACE });
	await changed.plugin.printSong(song(GRACE_TWICE));
	assert.match(changed.files[GRACE], /\[Am\]/);
	assert.deepEqual(changed.written, ["Prints/Amazing Grace - Print 2.md"]);
});

test("a nested setlist print note comes back with one song per page", async () => {
	const nested = "Prints/Sunday - Print - Print.md";
	const inner = "# Sunday\n\nGenerated from [[Sunday]] by Stage Binder.\n\n---\n\n```chordpro\n[D]One\n```\n\n---\n\n```chordpro\n[G]Two\n```";
	const { plugin, files } = await printPlugin({ [nested]: nestedNote("Sunday - Print", inner) });
	await plugin.printSong(song(nested));
	assert.match(files[PRINT_ONE], /\n# Sunday\n/);
	assert.equal(files[PRINT_ONE].split("sb-page-break").length - 1, 1);
	assert.deepEqual(files[PRINT_ONE].match(/^\[.*$/gm), ["[D]One", "[G]Two"]);
});

test("the setlist command on a setlist print note works from the setlist", async () => {
	const files: Record<string, string> = {
		...SET_SONGS,
		"Old/Sunday.md": "[[Two]]",
		"Sets/Sunday.md": "[[One]]\n[[Two]]"
	};
	const { plugin, opened } = await printPlugin(files);
	const { app } = plugin;
	app.vault.cachedRead = app.vault.read;
	app.vault.getMarkdownFiles = () => Object.keys(files).filter((path) => path.endsWith(".md")).map(song);
	app.metadataCache = {
		getFileCache: (file: TFile) => ({
			links: Array.from(files[file.path].matchAll(/\[\[([^\]]+)\]\]/g), (m) => ({
				link: m[1], position: { start: { line: 0, col: m.index, offset: m.index }, end: { col: m.index } }
			}))
		}),
		// Finds the wrong "Sunday" first; the stamp knows better.
		getFirstLinkpathDest: (name: string) => {
			const path = Object.keys(files).find((p) => p.endsWith(`/${name}.md`) || p.endsWith(`/${name}.chordpro`));
			return path ? song(path) : null;
		}
	};
	let active = "Sets/Sunday.md";
	app.workspace.getActiveViewOfType = () => null;
	app.workspace.getActiveFile = () => song(active);
	await plugin.createPrintNote();
	const first = files[PRINT_ONE];
	assert.match(first, /\[D5\]One/);

	active = PRINT_ONE;
	files["Songs/One.chordpro"] = "{key: D}\n[Dm]One";
	await plugin.createPrintNote();
	assert.match(files[PRINT_ONE], /\[Dm\]One/);
	assert.deepEqual(Object.keys(files).filter((path) => path.startsWith("Prints/")), [PRINT_ONE]);
	assert.deepEqual(opened, [PRINT_ONE, PRINT_ONE]);

	// Two print notes that point at each other must not loop.
	files["Prints/A.md"] = "Generated from [[B]] by Stage Binder.";
	files["Prints/B.md"] = "Generated from [[A]] by Stage Binder.";
	assert.ok(await plugin.setlistBehind(song("Prints/A.md")));
});

test("a nested print note exported as it is shows the chart, not the note's text", async () => {
	const { renderChordproBlock } = await import("../src/ui/codeblock");
	resetDom();
	// Obsidian ends the outer block at the first closing fence, inside the song's.
	const block = NESTED_GRACE.slice(NESTED_GRACE.indexOf("```chordpro\n") + 12).split(/\n```$/m)[0];
	assert.match(block, /# Amazing Grace[^]*```chordpro/);
	const el = document.body.createDiv();
	renderChordproBlock(pluginFor(appWithReads(() => "")), block, el, { cssclasses: ["sb-print-note"] });
	assert.equal(el.querySelectorAll("h1.title").length, 1);
	assert.doesNotMatch(el.querySelector(".sb-chart")?.textContent ?? "", /```|---|Generated/);
});

test("a song print note does not link, so it never looks like a setlist", async () => {
	const { plugin, files } = await printPlugin({});
	await PRINT_PATHS.song.run(plugin);
	assert.doesNotMatch(files[PRINT_ONE], /\[\[/);
});

test("a setlist print note puts each song on its own page", async () => {
	const { plugin, files } = await printPlugin({ ...SET_SONGS });
	plugin.setlistContext = async () => ({
		source: song("Sets/Sunday.md"),
		songs: [
			{ file: song("Songs/One.chordpro"), key: "E", label: null },
			{ file: song("Songs/Two.chordpro"), key: null, label: null }
		]
	});
	await plugin.createPrintNote();
	const note = files[PRINT_ONE];
	assert.match(note, /<span class="sb-print-help"><strong>Ready to export\. .*Export to PDF\.<\/strong> <small>Generated from \[\[Sunday\]\] by Stage Binder.*<\/small><\/span>\n/);
	assert.match(note, /\[E5\]One\n```\n\n---\n\n<div class="sb-page-break"><\/div>\n\n```chordpro/);
	assert.equal(note.split("sb-page-break").length - 1, 1);
});

test("unloading the plugin clears unfinished print copies in every window", async () => {
	const { printChart } = await import("../src/ui/print");
	resetDom();
	document.title = "Vault - Obsidian";
	const popout = () => {
		const win = new Window({ url: "https://popout.test" });
		const doc = win.document as unknown as Document;
		(win as any).print = () => undefined;
		doc.title = "Popout - Obsidian";
		return { win, doc };
	};
	const chartIn = (doc: Document) => {
		const el = doc.createElement("div");
		doc.body.append(el);
		return el;
	};
	const left = (doc: Document) => [
		doc.querySelectorAll(".sb-print-sheet").length, doc.body.classList.contains("sb-printing"), doc.title
	];
	const restore = stubPrint(() => undefined);
	try {
		const [one, two, closed] = [popout(), popout(), popout()];
		// afterprint never fires in any of them.
		printChart(chartIn(document), "Main song");
		printChart(chartIn(one.doc), "Song one");
		printChart(chartIn(two.doc), "Song two");
		printChart(chartIn(closed.doc), "Song three");
		assert.deepEqual(left(one.doc), [1, true, "Song one"]);

		// Closing a popout cleans up on its own and leaves the others printing.
		closed.win.dispatchEvent(new closed.win.Event("pagehide"));
		assert.deepEqual(left(closed.doc), [0, false, "Popout - Obsidian"]);
		assert.deepEqual(left(two.doc), [1, true, "Song two"]);

		const { plugin } = await printPlugin({});
		plugin.performance = { close: () => undefined };
		plugin.onunload();
		assert.deepEqual(left(document), [0, false, "Vault - Obsidian"]);
		assert.deepEqual(left(one.doc), [0, false, "Popout - Obsidian"]);
		assert.deepEqual(left(two.doc), [0, false, "Popout - Obsidian"]);
	} finally {
		restore();
	}
});

test("capo shapes are labelled on the print note as they are in Preview", async () => {
	const { renderChordproBlock } = await import("../src/ui/codeblock");
	const { view, notes, pressPrint } = await openPrintPreview();
	const meta = (el: Element) => el.querySelector(".sb-chart-meta")?.textContent ?? "";
	Platform.isDesktopApp = false;
	try {
		await pressPrint();
		(view as unknown as { shapes: boolean }).shapes = true;
		await view.render();
		await pressPrint();
	} finally {
		Platform.isDesktopApp = true;
	}
	const shown = meta(view.contentEl);
	assert.match(shown, /Key: C \(shape chords\).*Capo: 2/);
	const printed = notes.map(({ text }) => {
		const el = document.body.createDiv();
		renderChordproBlock(pluginFor(appWithReads(() => "")), text, el, { cssclasses: ["sb-print-note"] });
		return el;
	});
	assert.match(meta(printed[0]), /Key: D {2}·/);
	assert.doesNotMatch(printed[0].textContent ?? "", /shape/);
	assert.equal(meta(printed[1]), shown);
	assert.doesNotMatch(printed[1].querySelector(".sb-chart")?.textContent ?? "", /x_stage/);
});

test("print stylesheet keeps the page break and single-chart contracts", () => {
	const css = readFileSync("styles.css", "utf8");
	const print = css.slice(css.indexOf("/* --- Print ("), css.indexOf("/* --- v0.2.0: control groups"));
	assert.match(print, /@media screen \{\s*\.sb-print-sheet \{\s*display: none;/);
	assert.match(print, /body\.sb-printing > :not\(\.sb-print-sheet\) \{\s*display: none;/);
	assert.match(print, /\.sb-print-help \{\s*display: none;/);
	assert.match(print, /\.sb-page-break \{\s*break-after: page;/);
	assert.match(print, /\.sb-chart \.row \{\s*break-inside: avoid;/);
	assert.match(print, /\.sb-chart \.paragraph \{\s*break-inside: avoid;/);
	assert.match(print, /\.sb-print-note button\.copy-code-button,[^{]*\{\s*display: none;/);
	// Compact spacing is for paper only, and only for print notes and the print sheet.
	for (const [, selector] of print.matchAll(/([^{}]*)\{[^{}]*(?:padding-top|0\.8em|font-size)[^{}]*\}/g)) {
		for (const part of selector.replace(/\/\*[^]*?\*\//g, "").split(",")) assert.match(part, /\.sb-print-(note|sheet)/);
	}
});
