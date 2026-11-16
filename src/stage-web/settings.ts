// Settings rows for the web-stage features. Called from the settings tab
// after the publish host and token, and compiled out of the community build.
import { Setting } from "obsidian";
import type StageBinderPlugin from "../main";
import { STAGE_WEB_DEFAULTS } from "./defaults";
import { inboxFilingEnabled, setInboxFilingEnabled } from "./register";

function wholeNumber(value: string, fallback: number, max: number): number {
	const parsed = Number(value.trim());
	return Number.isInteger(parsed) && parsed >= 0 && parsed <= max ? parsed : fallback;
}

export function renderStageWebSettings(containerEl: HTMLElement, plugin: StageBinderPlugin): void {
	new Setting(containerEl)
		.setName("Publish upcoming sets: days back")
		.setDesc("How far back \"Publish upcoming sets\" reaches, so recent services stay on the site.")
		.addText((text) => {
			text.setPlaceholder(String(STAGE_WEB_DEFAULTS.publishDaysBack))
				.setValue(String(plugin.settings.publishDaysBack))
				.onChange(async (value) => {
					plugin.settings.publishDaysBack = wholeNumber(value, STAGE_WEB_DEFAULTS.publishDaysBack, 365);
					await plugin.saveSettings();
				});
		});

	new Setting(containerEl)
		.setName("Publish upcoming sets: days ahead")
		.setDesc("How far ahead it reaches. Every dated setlist in the Setlists folder inside this window is published.")
		.addText((text) => {
			text.setPlaceholder(String(STAGE_WEB_DEFAULTS.publishDaysAhead))
				.setValue(String(plugin.settings.publishDaysAhead))
				.onChange(async (value) => {
					plugin.settings.publishDaysAhead = wholeNumber(value, STAGE_WEB_DEFAULTS.publishDaysAhead, 365);
					await plugin.saveSettings();
				});
		});

	new Setting(containerEl)
		.setName("File staff uploads on this device")
		.setDesc("Off by default. Turn it on for the one always-on computer that should file uploads, and leave it off everywhere else. When on, this device checks the site every minute, files what staff sent into the vault, links it on the setlist, and republishes that set. Needs the publish token. Kept on this device, not synced.")
		.addToggle((toggle) => {
			toggle.setValue(inboxFilingEnabled(plugin)).onChange((value) => setInboxFilingEnabled(plugin, value));
		});
}
