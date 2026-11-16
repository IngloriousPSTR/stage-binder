// The one hook main.ts calls for the web-stage features added after the
// original "Publish set to web" command. Everything here is compiled out of
// the community build (main.ts only calls it inside `if (__STAGE_WEB__)`).
import { Notice, TFile } from "obsidian";
import { convertMdSong } from "sb-optional:ug2chordpro";
import type StageBinderPlugin from "../main";
import { songLibraryFolder } from "../core/import";
import { serviceFolders } from "../core/service-template";
import { buildPublishBundle, sendPublishBundle } from "../ui/publish";
import { INBOX_DEVICE_KEY, INBOX_HINT_KEY, STAGE_WEB_DEFAULTS } from "./defaults";
import { filedIdsFromLog, FilingLogEntry, InboxPassResult, runInboxPass } from "./inbox";
import { parseServiceDate } from "../core/ccli";
import { splitFrontmatter } from "../core/frontmatter";
import { localISODate } from "../core/upcoming";
import {
	buildUpcomingPlan,
	PublishUpcomingModal,
	sendUnpublish,
	sendUpcomingBundles,
	UnpublishSetModal,
	UpcomingPlan
} from "./upcoming";

/** The saved token, or null after telling the person how to set one. */
function tokenOrPrompt(plugin: StageBinderPlugin): string | null {
	const token = plugin.getPublishToken();
	if (token) return token;
	new Notice("Set the web publish token first.");
	plugin.openPublishTokenPrompt();
	return null;
}

function message(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

async function publishUpcoming(plugin: StageBinderPlugin): Promise<void> {
	const token = tokenOrPrompt(plugin);
	if (!token) return;
	const { settings } = plugin;
	let plan: UpcomingPlan;
	try {
		plan = await buildUpcomingPlan(
			plugin.app,
			settings.setlistsFolder || "Setlists",
			localISODate(new Date()),
			settings.publishDaysBack,
			settings.publishDaysAhead
		);
	} catch (err) {
		console.error("Stage Binder: publish preflight failed", err);
		new Notice(`Publish preflight failed: ${message(err)}`);
		return;
	}
	if (plan.bundles.length === 0) {
		new Notice(`No dated setlists from ${settings.publishDaysBack} days ago to ${settings.publishDaysAhead} days ahead in ${settings.setlistsFolder || "Setlists"}.`);
		return;
	}
	new PublishUpcomingModal(plugin.app, plan, settings.publishHost, () => {
		void (async () => {
			const result = await sendUpcomingBundles(settings.publishHost, token, plan.bundles);
			for (const failure of result.failed) console.error(`Stage Binder: publishing ${failure.date} failed: ${failure.message}`);
			const done = `Published ${result.published.length} set${result.published.length === 1 ? "" : "s"} to the web stage.`;
			new Notice(result.failed.length === 0
				? done
				: `${done} ${result.failed.length} failed: ${result.failed.map((failure) => `${failure.date} (${failure.message})`).join("; ")}`);
		})();
	}).open();
}

async function unpublishActive(plugin: StageBinderPlugin): Promise<void> {
	const token = tokenOrPrompt(plugin);
	if (!token) return;
	const file = plugin.app.workspace.getActiveFile();
	if (!file || file.extension !== "md") {
		new Notice("Open the service or setlist note you want to unpublish first.");
		return;
	}
	const { meta } = splitFrontmatter(await plugin.app.vault.cachedRead(file));
	const date = parseServiceDate(meta.date, file.basename);
	if (!date) {
		new Notice("This note has no service date (a date property or an ISO date in its name).");
		return;
	}
	const host = plugin.settings.publishHost;
	new UnpublishSetModal(plugin.app, date, host, () => {
		void sendUnpublish(host, token, date).then(
			(result) => new Notice(result.existed ? `Unpublished the ${date} set.` : `No ${date} set was published.`),
			(err) => {
				console.error("Stage Binder: unpublish failed", err);
				new Notice(`Unpublish failed: ${message(err)}`);
			}
		);
	}).open();
}

// --- staff uploads: the inbox --------------------------------------------------

type LocalStore = { loadLocalStorage?(key: string): unknown; saveLocalStorage?(key: string, value: unknown): void };

/**
 * Does this device file staff uploads? Kept per device, because two computers
 * filing the same upload would both write it. Off everywhere, token or not,
 * until someone turns it on for the one computer that should file.
 */
export function inboxFilingEnabled(plugin: StageBinderPlugin): boolean {
	return (plugin.app as unknown as LocalStore).loadLocalStorage?.(INBOX_DEVICE_KEY) === "on";
}

export const FILING_HINT = "Turn on 'File staff uploads on this device' on the one computer that should file uploads.";

/**
 * Called after the publish token is saved. Says once per device where the
 * filing switch is, since a token alone no longer starts filing.
 */
export function noticeFilingHint(plugin: StageBinderPlugin): void {
	const store = plugin.app as unknown as LocalStore;
	if (inboxFilingEnabled(plugin) || store.loadLocalStorage?.(INBOX_HINT_KEY) === "shown") return;
	store.saveLocalStorage?.(INBOX_HINT_KEY, "shown");
	new Notice(FILING_HINT, 12000);
}

export function setInboxFilingEnabled(plugin: StageBinderPlugin, on: boolean): void {
	(plugin.app as unknown as LocalStore).saveLocalStorage?.(INBOX_DEVICE_KEY, on ? "on" : "off");
}

/** The filing log lives with the plugin's own data (beside data.json), not among the vault's notes. */
export function inboxLogPath(plugin: StageBinderPlugin): string {
	const dir = plugin.manifest.dir ?? `${plugin.app.vault.configDir}/plugins/${plugin.manifest.id}`;
	return `${dir}/staff-uploads-log.jsonl`;
}

/** Give Obsidian a moment to index the rewritten setlist, so its new link resolves when the set is built. */
function indexed(plugin: StageBinderPlugin, file: TFile): Promise<void> {
	return new Promise((resolve) => {
		const cache = plugin.app.metadataCache;
		const done = () => {
			window.clearTimeout(timer);
			cache.offref(ref);
			resolve();
		};
		const ref = cache.on("changed", (changed) => { if (changed.path === file.path) done(); });
		const timer = window.setTimeout(done, 2500);
	});
}

function startInboxFiling(plugin: StageBinderPlugin): void {
	const adapter = plugin.app.vault.adapter;
	let filed: Set<string> | null = null;
	let busy = false;
	let passes = 0;
	const republishFailures = new Map<string, number>();
	const told = new Set<string>();

	const pass = async (manual: boolean): Promise<void> => {
		if (busy) return;
		const token = manual ? tokenOrPrompt(plugin) : plugin.getPublishToken();
		if (!token || (!manual && !inboxFilingEnabled(plugin))) return;
		busy = true;
		try {
			const logPath = inboxLogPath(plugin);
			filed ??= filedIdsFromLog((await adapter.exists(logPath)) ? await adapter.read(logPath) : "");
			const { settings } = plugin;
			const folders = serviceFolders(settings.setlistsFolder, settings);
			const result: InboxPassResult = await runInboxPass({
				app: plugin.app,
				host: settings.publishHost,
				token,
				setlistsFolder: folders.setlists,
				songsFolder: settings.songsFolder,
				folders: {
					assets: folders.assets,
					songsChordPro: songLibraryFolder(settings.songsFolder, "chordpro"),
					songsPdf: songLibraryFolder(settings.songsFolder, "pdf"),
					songsText: songLibraryFolder(settings.songsFolder, "text")
				},
				filed,
				log: (entry: FilingLogEntry) => adapter.append(logPath, `${JSON.stringify(entry)}\n`),
				republish: async (setlist) => {
					await indexed(plugin, setlist);
					await sendPublishBundle(settings.publishHost, token, await buildPublishBundle(plugin.app, setlist));
				},
				convertMdSong,
				// Now and then, ask the site to rebuild its list from the stored files.
				scan: manual || passes % 30 === 0,
				republishFailures
			});
			passes++;
			if (result.filed.length > 0) {
				const unplaced = result.filed.filter((entry) => !entry.matched);
				new Notice(`Filed ${result.filed.length} staff upload${result.filed.length === 1 ? "" : "s"}.`
					+ (unplaced.length > 0 ? ` ${unplaced.length} could not be matched to a row: see "Needs a spot" at the end of the setlist.` : ""));
			} else if (manual) {
				new Notice(result.waiting.length > 0 ? `${result.waiting.length} upload${result.waiting.length === 1 ? " is" : "s are"} waiting: ${result.waiting[0].reason}` : "No staff uploads are waiting.");
			}
			for (const problem of [...result.problems, ...result.waiting.map((entry) => entry.reason)]) {
				if (told.has(problem)) continue; // say each thing once, not every minute
				told.add(problem);
				console.error(`Stage Binder: staff uploads: ${problem}`);
				if (result.problems.includes(problem)) new Notice(`Staff uploads: ${problem}`);
			}
		} catch (err) {
			const text = message(err);
			if (manual || !told.has(text)) {
				told.add(text);
				console.error("Stage Binder: checking staff uploads failed", err);
				if (manual) new Notice(`Checking staff uploads failed: ${text}`);
			}
		} finally {
			busy = false;
		}
	};

	plugin.addCommand({
		id: "file-staff-uploads",
		name: "File staff uploads now",
		callback: () => void pass(true)
	});
	const seconds = Math.max(30, Number(plugin.settings.inboxPollSeconds) || STAGE_WEB_DEFAULTS.inboxPollSeconds);
	plugin.app.workspace.onLayoutReady(() => void pass(false));
	plugin.registerInterval(window.setInterval(() => void pass(false), seconds * 1000));
}

export function registerStageWeb(plugin: StageBinderPlugin): void {
	plugin.addCommand({
		id: "publish-upcoming-sets",
		name: "Publish upcoming sets",
		callback: () => void publishUpcoming(plugin)
	});
	plugin.addCommand({
		id: "unpublish-set-web",
		name: "Unpublish set from web",
		callback: () => void unpublishActive(plugin)
	});
	startInboxFiling(plugin);
}
