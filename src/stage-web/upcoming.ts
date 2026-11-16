// "Publish upcoming sets" and "Unpublish set from web": the multi-set side of
// web publishing. Vault reads happen here; choosing which notes fall in the
// window is pure (core/upcoming.ts) and the network calls take an injectable
// requester, so both are tested without Obsidian or a server.
import { App, Modal, Setting, TFile } from "obsidian";
import { selectUpcomingSetlists } from "../core/upcoming";
import {
	buildPublishBundle,
	obsidianRequest,
	PublishBundle,
	PublishRequester,
	responseError,
	sendPublishBundle
} from "../ui/publish";

export interface UpcomingBundle {
	path: string;
	bundle: PublishBundle;
}

export interface UpcomingPlan {
	bundles: UpcomingBundle[];
	/** Things the person should read before confirming: skipped notes, notes that could not be built. */
	notes: string[];
}

export interface UpcomingResult {
	published: Array<{ date: string; elements: number; assets: number }>;
	failed: Array<{ date: string; message: string }>;
}

function cleanFolder(folder: string): string {
	return folder.trim().replace(/^\/+|\/+$/g, "");
}

/** Markdown notes directly inside the setlists folder (archives in subfolders are left alone). */
export function setlistNotesIn(app: App, folder: string): TFile[] {
	const root = cleanFolder(folder);
	return app.vault.getMarkdownFiles().filter((file) => {
		const parent = file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : "";
		return parent === root;
	});
}

/** Build one bundle per dated setlist in the window. Read-only: nothing is sent. */
export async function buildUpcomingPlan(app: App, folder: string, today: string, daysBack: number, daysAhead: number): Promise<UpcomingPlan> {
	const files = setlistNotesIn(app, folder);
	const byPath = new Map(files.map((file) => [file.path, file]));
	const { selected, skipped } = selectUpcomingSetlists(files, today, daysBack, daysAhead);
	const notes = skipped.map((entry) => `${entry.basename}: skipped, another note is already the set for ${entry.date}.`);
	const bundles: UpcomingBundle[] = [];
	const dates = new Map<string, string>();
	for (const entry of selected) {
		try {
			const bundle = await buildPublishBundle(app, byPath.get(entry.path)!);
			const date = bundle.set.service.date;
			// A date property can disagree with the file name; two notes must never land on one date.
			if (dates.has(date)) {
				notes.push(`${entry.basename}: skipped, ${dates.get(date)} is already the set for ${date}.`);
				continue;
			}
			dates.set(date, entry.basename);
			bundles.push({ path: entry.path, bundle });
			for (const warning of bundle.warnings) notes.push(`${entry.basename}: ${warning}`);
		} catch (err) {
			notes.push(`${entry.basename}: not published. ${err instanceof Error ? err.message : String(err)}`);
		}
	}
	return { bundles, notes };
}

/** One PUT per set, each with its own assets first. One set failing does not stop the rest. */
export async function sendUpcomingBundles(
	host: string,
	token: string,
	bundles: UpcomingBundle[],
	request: PublishRequester = obsidianRequest
): Promise<UpcomingResult> {
	const result: UpcomingResult = { published: [], failed: [] };
	const sentAssets = new Set<string>();
	for (const { bundle } of bundles) {
		const date = bundle.set.service.date;
		try {
			const sent = await sendPublishBundle(host, token, bundle, request, sentAssets);
			result.published.push({ date, ...sent });
		} catch (err) {
			result.failed.push({ date, message: err instanceof Error ? err.message : String(err) });
		}
	}
	return result;
}

/** Remove one date from the web stage. Other dates and all assets are untouched. */
export async function sendUnpublish(
	host: string,
	token: string,
	date: string,
	request: PublishRequester = obsidianRequest
): Promise<{ existed: boolean }> {
	host = host.trim().replace(/\/+$/, "");
	token = token.trim();
	if (!/^https:\/\//i.test(host)) throw new Error("Publish host must use HTTPS.");
	if (!token) throw new Error("Publish token is missing.");
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Set date must be YYYY-MM-DD.");
	const response = await request({
		url: `${host}/api/set/${date}`,
		method: "DELETE",
		headers: { Authorization: `Bearer ${token}` }
	});
	if (response.status < 200 || response.status >= 300) throw responseError(`Unpublish ${date}`, response);
	return { existed: (response.json as { existed?: unknown } | undefined)?.existed !== false };
}

export class PublishUpcomingModal extends Modal {
	constructor(app: App, private plan: UpcomingPlan, private host: string, private confirm: () => void) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.createEl("h2", { text: "Publish upcoming sets" });
		contentEl.createEl("p", { text: `${this.plan.bundles.length} set${this.plan.bundles.length === 1 ? "" : "s"} to ${this.host}` });
		const list = contentEl.createEl("ul");
		for (const { bundle } of this.plan.bundles) {
			const songs = bundle.set.elements.filter((element) => element.type === "song" || element.type === "pdf").length;
			list.createEl("li", {
				text: `${bundle.set.service.date}: ${bundle.set.service.title} (${bundle.set.elements.length} items, ${songs} songs, ${bundle.assets.length} files)`
			});
		}
		if (this.plan.notes.length > 0) {
			contentEl.createEl("p", { cls: "sb-publish-warning", text: "Review before publishing:" });
			const notes = contentEl.createEl("ul");
			for (const note of this.plan.notes) notes.createEl("li", { text: note });
		}
		contentEl.createEl("p", { text: "Each set is sent on its own. The home page shows the nearest service by date, whatever order they publish in." });
		new Setting(contentEl)
			.addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()))
			.addButton((button) => button.setButtonText("Publish all").setCta().onClick(() => {
				this.close();
				this.confirm();
			}));
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export class UnpublishSetModal extends Modal {
	constructor(app: App, private date: string, private host: string, private confirm: () => void) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.createEl("h2", { text: "Unpublish set from web" });
		contentEl.createEl("p", { text: `Remove the ${this.date} set from ${this.host}?` });
		contentEl.createEl("p", { text: "Only this date is removed. The note in your vault and every other published set stay as they are." });
		new Setting(contentEl)
			.addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()))
			.addButton((button) => button.setButtonText("Unpublish").setWarning().onClick(() => {
				this.close();
				this.confirm();
			}));
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
