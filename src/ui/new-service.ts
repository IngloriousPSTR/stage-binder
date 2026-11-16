// "New service from template": make an empty setlist for one service from the
// standard order note, and optionally keep the next few Sundays created.
// Vault-only (no network), so it ships in every build. The setlist text comes
// from the service builder; this file only reads and writes the vault.
import { App, Modal, Notice, Setting, TFile } from "obsidian";
import type StageBinderPlugin from "../main";
import { buildServiceFromTemplate } from "../../scripts/service-builder-core.mjs";
import {
	defaultServiceDate,
	SERVICE_TEMPLATE_DEFAULTS,
	serviceFolders,
	ServiceTemplateSettings,
	sundaysToCreate
} from "../core/service-template";
import { isISODate, localISODate, SERVICE_TYPES, ServiceType } from "../core/upcoming";

type TemplateSettings = ServiceTemplateSettings & { setlistsFolder: string };

export interface NewServiceResult {
	/** False when the setlist was already there: nothing was written. */
	created: boolean;
	path: string;
	assetFolder: string;
	warnings: string[];
}

/** Create a folder and any missing parents. An existing folder is fine. */
async function ensureFolder(app: App, folder: string): Promise<void> {
	let path = "";
	for (const part of folder.split("/").filter(Boolean)) {
		path = path ? `${path}/${part}` : part;
		if (app.vault.getAbstractFileByPath(path)) continue;
		try {
			await app.vault.createFolder(path);
		} catch {
			// Created meanwhile (sync, another device): nothing to do.
		}
	}
}

/**
 * Write one new setlist and its empty assets folder. Never overwrites: an
 * existing note at the target path is left exactly as it is.
 */
export async function createServiceFromTemplate(app: App, settings: TemplateSettings, date: string, type: ServiceType): Promise<NewServiceResult> {
	if (!isISODate(date)) throw new Error("Pick a real date (YYYY-MM-DD).");
	const folders = serviceFolders(settings.setlistsFolder, settings);
	const template = app.vault.getAbstractFileByPath(folders.templateNote);
	const plan = buildServiceFromTemplate({
		date,
		type,
		templateText: template instanceof TFile ? await app.vault.cachedRead(template) : null,
		templatePath: template instanceof TFile ? folders.templateNote : undefined,
		setlistsFolder: folders.setlists,
		assetsFolder: folders.assets,
		hasFile: (path: string) => app.vault.getAbstractFileByPath(path) instanceof TFile
	});
	const result: NewServiceResult = { created: false, path: plan.servicePath, assetFolder: plan.assetFolder, warnings: plan.warnings };
	if (app.vault.getAbstractFileByPath(plan.servicePath)) return result;
	await ensureFolder(app, folders.setlists);
	try {
		// vault.create refuses to replace a file, so a note that appeared since the check survives too.
		await app.vault.create(plan.servicePath, plan.serviceText);
	} catch (err) {
		if (app.vault.getAbstractFileByPath(plan.servicePath) || /already exists/i.test(err instanceof Error ? err.message : String(err))) return result;
		throw err;
	}
	await ensureFolder(app, plan.assetFolder);
	return { ...result, created: true };
}

/** Create any of the next N Sunday setlists that do not exist yet. Returns what it created. */
export async function ensureUpcomingSundays(app: App, settings: TemplateSettings, today: string): Promise<NewServiceResult[]> {
	const folders = serviceFolders(settings.setlistsFolder, settings);
	const existing = app.vault.getMarkdownFiles()
		.filter((file) => file.path === `${folders.setlists}/${file.name}`)
		.map((file) => file.basename);
	const created: NewServiceResult[] = [];
	for (const date of sundaysToCreate(today, settings.autoCreateSundayCount, existing)) {
		const result = await createServiceFromTemplate(app, settings, date, "Sunday Service");
		if (result.created) created.push(result);
	}
	return created;
}

export class NewServiceModal extends Modal {
	private type: ServiceType = "Sunday Service";
	private date: string;
	private dateTouched = false;

	constructor(app: App, private today: string, private onSubmit: (date: string, type: ServiceType) => void) {
		super(app);
		this.date = defaultServiceDate(today, this.type);
	}

	onOpen(): void {
		this.setTitle("New service from template");
		const { contentEl } = this;
		let dateInput: HTMLInputElement | null = null;

		new Setting(contentEl)
			.setName("Type")
			.addDropdown((dropdown) => {
				for (const type of SERVICE_TYPES) dropdown.addOption(type, type);
				dropdown.setValue(this.type).onChange((value) => {
					this.type = value as ServiceType;
					// Follow the type with a sensible date until the person picks one themselves.
					if (!this.dateTouched) {
						this.date = defaultServiceDate(this.today, this.type);
						if (dateInput) dateInput.value = this.date;
					}
				});
			});

		new Setting(contentEl)
			.setName("Date")
			.setDesc("The day of the service.")
			.addText((text) => {
				dateInput = text.inputEl;
				text.inputEl.type = "date";
				text.setValue(this.date).onChange((value) => {
					this.date = value;
					this.dateTouched = true;
				});
			});

		contentEl.createEl("p", {
			cls: "setting-item-description",
			text: "Made from the standard order note. Welcome, Discussion, and Communion link to their weekly scripts; the other slots are placeholders to fill in. An existing setlist is never replaced."
		});

		new Setting(contentEl)
			.addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()))
			.addButton((button) => button.setButtonText("Create").setCta().onClick(() => {
				if (!isISODate(this.date)) {
					new Notice("Pick a date first.");
					return;
				}
				this.close();
				this.onSubmit(this.date, this.type);
			}));
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

async function runNewService(plugin: StageBinderPlugin, date: string, type: ServiceType): Promise<void> {
	try {
		const result = await createServiceFromTemplate(plugin.app, plugin.settings, date, type);
		const file = plugin.app.vault.getAbstractFileByPath(result.path);
		new Notice(result.created
			? [`Created ${result.path}.`, ...result.warnings].join("\n")
			: `${result.path} already exists. Nothing was changed.`);
		if (file instanceof TFile) await plugin.app.workspace.getLeaf(false).openFile(file);
	} catch (err) {
		console.error("Stage Binder: new service failed", err);
		new Notice(`New service failed: ${err instanceof Error ? err.message : String(err)}`);
	}
}

/** Run the "keep the next N Sundays created" setting once. Quiet when it is off or nothing is missing. */
export async function runAutoCreateSundays(plugin: StageBinderPlugin): Promise<void> {
	if (!plugin.settings.autoCreateSundays) return;
	try {
		const created = await ensureUpcomingSundays(plugin.app, plugin.settings, localISODate(new Date()));
		if (created.length > 0) new Notice(`Created ${created.length} Sunday setlist${created.length === 1 ? "" : "s"}: ${created.map((entry) => entry.path.split("/").pop()).join(", ")}`);
	} catch (err) {
		console.error("Stage Binder: creating upcoming Sundays failed", err);
	}
}

/** The one hook main.ts calls: the command, plus the start-up and daily check. */
export function registerServiceTemplate(plugin: StageBinderPlugin): void {
	plugin.addCommand({
		id: "new-service-from-template",
		name: "New service from template",
		callback: () => {
			new NewServiceModal(plugin.app, localISODate(new Date()), (date, type) => void runNewService(plugin, date, type)).open();
		}
	});

	// When Obsidian starts, then once per calendar day. The hourly tick only
	// does anything when the date has changed, so a sleeping Mac still catches up.
	let lastRun = "";
	const tick = () => {
		const today = localISODate(new Date());
		if (today === lastRun) return;
		lastRun = today;
		void runAutoCreateSundays(plugin);
	};
	plugin.app.workspace.onLayoutReady(tick);
	plugin.registerInterval(window.setInterval(tick, 60 * 60 * 1000));
}

function wholeNumber(value: string, fallback: number, min: number, max: number): number {
	const parsed = Number(value.trim());
	return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

/** Settings rows for the weekly template, shown under the folder settings. */
export function renderServiceTemplateSettings(containerEl: HTMLElement, plugin: StageBinderPlugin): void {
	new Setting(containerEl).setName("Weekly services").setHeading();

	new Setting(containerEl)
		.setName("Standard order note")
		.setDesc("The note \"New service from template\" copies its order from. A bare name is looked up in the Setlists folder. If it is missing, a built-in standard order is used.")
		.addText((text) => {
			text.setPlaceholder(SERVICE_TEMPLATE_DEFAULTS.serviceTemplateNote)
				.setValue(plugin.settings.serviceTemplateNote)
				.onChange(async (value) => {
					plugin.settings.serviceTemplateNote = value.trim().replace(/^\/+|\/+$/g, "");
					await plugin.saveSettings();
				});
		});

	new Setting(containerEl)
		.setName("Service assets folder")
		.setDesc("Where per-service files and the weekly scripts (Welcome Script, Discussion Questions, Communion Liturgy) live. Leave empty to use a \"Service Assets\" folder next to the Setlists folder.")
		.addText((text) => {
			text.setPlaceholder("Service Assets, next to Setlists")
				.setValue(plugin.settings.serviceAssetsFolder)
				.onChange(async (value) => {
					plugin.settings.serviceAssetsFolder = value.trim().replace(/^\/+|\/+$/g, "");
					await plugin.saveSettings();
				});
		});

	new Setting(containerEl)
		.setName("Keep upcoming Sundays created")
		.setDesc("When Obsidian starts and once a day, create any missing Sunday Service setlist for the coming Sundays. Existing setlists are never changed.")
		.addToggle((toggle) => {
			toggle.setValue(plugin.settings.autoCreateSundays).onChange(async (value) => {
				plugin.settings.autoCreateSundays = value;
				await plugin.saveSettings();
				if (value) void runAutoCreateSundays(plugin);
			});
		});

	new Setting(containerEl)
		.setName("Sundays to keep created")
		.setDesc("How many Sundays ahead, counting today when today is a Sunday.")
		.addText((text) => {
			text.setPlaceholder(String(SERVICE_TEMPLATE_DEFAULTS.autoCreateSundayCount))
				.setValue(String(plugin.settings.autoCreateSundayCount))
				.onChange(async (value) => {
					plugin.settings.autoCreateSundayCount = wholeNumber(value, SERVICE_TEMPLATE_DEFAULTS.autoCreateSundayCount, 1, 12);
					await plugin.saveSettings();
				});
		});
}
