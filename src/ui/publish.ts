// Obsidian adapter for "Publish set to web": resolve vault links, build the
// pure payload, confirm the external write, and call the tested API workflow.
import { App, Modal, Setting, TFile, requestUrl } from "obsidian";
import { applyFrontmatter } from "../core/frontmatter";
import { isLikelySong } from "../core/ccli";
import { buildWebStageSet, WebLinkedInput, WebStageSet } from "../core/web-set";
import { KEY_OVERRIDE_RE } from "./render-song";

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"]);
const CONTENT_TYPES: Record<string, string> = {
	pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
	gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", bmp: "image/bmp", avif: "image/avif"
};

export interface PublishBundle {
	set: WebStageSet;
	assets: PublishAsset[];
	warnings: string[];
}

export interface PublishAsset {
	name: string;
	contentType: string;
	body: ArrayBuffer;
}

export interface PublishRequest {
	url: string;
	method: "GET" | "PUT" | "DELETE";
	headers?: Record<string, string>;
	contentType?: string;
	body?: string | ArrayBuffer;
}

export interface PublishResponse {
	status: number;
	text: string;
	json?: unknown;
}

export type PublishRequester = (request: PublishRequest) => Promise<PublishResponse>;

function safeAssetName(name: string, used: Set<string>): string {
	const cleaned = name.replace(/\s+/g, "-").replace(/[^\w.-]/g, "-") || "asset";
	if (!used.has(cleaned)) {
		used.add(cleaned);
		return cleaned;
	}
	const dot = cleaned.lastIndexOf(".");
	const stem = dot > 0 ? cleaned.slice(0, dot) : cleaned;
	const ext = dot > 0 ? cleaned.slice(dot) : "";
	let index = 2;
	while (used.has(`${stem}-${index}${ext}`)) index++;
	const unique = `${stem}-${index}${ext}`;
	used.add(unique);
	return unique;
}

/** Resolve one service note into payload plus binary assets without writing. */
export async function buildPublishBundle(app: App, sourceFile: TFile): Promise<PublishBundle> {
	const source = await app.vault.cachedRead(sourceFile);
	const lines = source.split(/\r?\n/);
	const cache = app.metadataCache.getFileCache(sourceFile);
	const refs = [...(cache?.links ?? []), ...(cache?.embeds ?? [])]
		.sort((a, b) => a.position.start.offset - b.position.start.offset);
	const linked: WebLinkedInput[] = [];
	const assets: PublishAsset[] = [];
	const warnings: string[] = [];
	const usedNames = new Set<string>();

	for (const ref of refs) {
		const file = app.metadataCache.getFirstLinkpathDest(ref.link.split("#")[0], sourceFile.path);
		if (!(file instanceof TFile)) {
			warnings.push(`Unresolved link on line ${ref.position.start.line + 1}: ${ref.link}`);
			continue;
		}
		const extension = file.extension.toLowerCase();
		const alias = ref.displayText?.trim() || null;
		const line = ref.position.start.line;
		if (extension === "pdf" || IMAGE_EXTENSIONS.has(extension)) {
			const assetName = safeAssetName(file.name, usedNames);
			linked.push({ line, kind: extension === "pdf" ? "pdf" : "image", basename: file.basename, alias, assetName });
			assets.push({
				name: assetName,
				contentType: CONTENT_TYPES[extension] ?? "application/octet-stream",
				body: await app.vault.readBinary(file)
			});
			continue;
		}
		if (extension !== "md" && extension !== "chordpro") {
			warnings.push(`Unsupported linked file skipped: ${file.path}`);
			continue;
		}
		const raw = await app.vault.cachedRead(file);
		const after = (lines[line] ?? "").slice(ref.position.end.col);
		const override = after.match(KEY_OVERRIDE_RE);
		linked.push({
			line,
			kind: isLikelySong(applyFrontmatter(raw), extension) ? "song" : "prose",
			basename: file.basename,
			alias,
			raw,
			targetKey: override ? override[1] : null
		});
	}

	const set = buildWebStageSet({ source, basename: sourceFile.basename, linked });
	if (set.elements.length === 0) throw new Error("The service note has no publishable list items.");
	return { set, assets, warnings };
}

export async function obsidianRequest(request: PublishRequest): Promise<PublishResponse> {
	const response = await requestUrl({ ...request, throw: false });
	let json: unknown;
	try { json = JSON.parse(response.text); } catch { json = undefined; }
	return { status: response.status, text: response.text, json };
}

export function responseError(action: string, response: PublishResponse): Error {
	return new Error(`${action} failed (${response.status}): ${response.text || "No response body"}`);
}

/**
 * Upload assets first, write the set last, then verify the live read.
 * `sentAssets` lets a multi-set publish skip a file an earlier set already sent.
 */
export async function sendPublishBundle(
	host: string,
	token: string,
	bundle: PublishBundle,
	request: PublishRequester = obsidianRequest,
	sentAssets: Set<string> = new Set()
): Promise<{ elements: number; assets: number }> {
	host = host.trim().replace(/\/+$/, "");
	token = token.trim();
	if (!/^https:\/\//i.test(host)) throw new Error("Publish host must use HTTPS.");
	if (!token) throw new Error("Publish token is missing.");
	const date = bundle.set.service.date;
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Set date must be YYYY-MM-DD.");
	const headers = { Authorization: `Bearer ${token}` };

	for (const asset of bundle.assets) {
		if (!/^[\w.-]+$/.test(asset.name)) throw new Error(`Unsafe asset name: ${asset.name}`);
		const sentKey = `${asset.name}:${asset.body.byteLength}`;
		if (sentAssets.has(sentKey)) continue;
		const response = await request({
			url: `${host}/api/asset/${asset.name}`,
			method: "PUT",
			headers,
			contentType: asset.contentType,
			body: asset.body
		});
		if (response.status < 200 || response.status >= 300) throw responseError(`Upload ${asset.name}`, response);
		sentAssets.add(sentKey);
	}

	const published = await request({
		url: `${host}/api/set/${date}`,
		method: "PUT",
		headers,
		contentType: "application/json",
		body: JSON.stringify(bundle.set)
	});
	if (published.status < 200 || published.status >= 300) throw responseError("Publish set", published);

	// Read the dated set back, not /api/set/current: the site picks "current"
	// by date, so a past or far-future service is published without being it.
	const verified = await request({ url: `${host}/api/set/${date}`, method: "GET" });
	if (verified.status < 200 || verified.status >= 300) throw responseError("Verify published set", verified);
	const stored = verified.json as Partial<WebStageSet> | undefined;
	if (stored?.generatedAt !== bundle.set.generatedAt || stored?.elements?.length !== bundle.set.elements.length) {
		throw new Error(`Published set did not match /api/set/${date}.`);
	}
	return { elements: bundle.set.elements.length, assets: bundle.assets.length };
}

export class PublishSetModal extends Modal {
	constructor(app: App, private bundle: PublishBundle, private host: string, private confirm: () => void) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.createEl("h2", { text: "Publish set to web" });
		const songs = this.bundle.set.elements.filter((element) => element.type === "song").length;
		contentEl.createEl("p", { text: `${this.bundle.set.service.title} · ${this.bundle.set.service.date}` });
		contentEl.createEl("p", {
			text: `${this.bundle.set.elements.length} elements · ${songs} songs · ${this.bundle.assets.length} assets · ${this.host}`
		});
		if (this.bundle.warnings.length > 0) {
			contentEl.createEl("p", { cls: "sb-publish-warning", text: "Review before publishing:" });
			const list = contentEl.createEl("ul");
			for (const warning of this.bundle.warnings) list.createEl("li", { text: warning });
		}
		contentEl.createEl("p", { text: "Assets upload first. The set on the web changes only after every asset succeeds." });
		new Setting(contentEl)
			.addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()))
			.addButton((button) => button.setButtonText("Publish").setCta().onClick(() => {
				this.close();
				this.confirm();
			}));
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export class PublishTokenModal extends Modal {
	constructor(app: App, private save: (token: string) => void) {
		super(app);
	}

	onOpen(): void {
		this.contentEl.createEl("h2", { text: "Set web publish token" });
		let value = "";
		new Setting(this.contentEl).setName("Publish token").addText((text) => {
			text.inputEl.type = "password";
			text.setPlaceholder("Bearer token").onChange((next) => { value = next; });
		});
		new Setting(this.contentEl)
			.addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()))
			.addButton((button) => button.setButtonText("Save token").setCta().onClick(() => {
				if (!value.trim()) return;
				this.save(value.trim());
				this.close();
			}));
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
