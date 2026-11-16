// Weekly template: where a new service goes and which Sundays still need one.
// Pure (no Obsidian imports). The setlist text itself comes from the service
// builder (scripts/service-builder-core.mjs), the single generator.
import { addDays, isISODate, parseDatedName, ServiceType } from "./upcoming";

export interface ServiceTemplateSettings {
	/** Vault folder for per-service files. "" = a "Service Assets" folder next to the setlists folder. */
	serviceAssetsFolder: string;
	/** The standard order note. A bare name is looked up inside the setlists folder. */
	serviceTemplateNote: string;
	/** Keep the next few Sunday setlists created automatically. Off until turned on. */
	autoCreateSundays: boolean;
	/** How many Sundays ahead that keeps created. */
	autoCreateSundayCount: number;
}

export const SERVICE_TEMPLATE_DEFAULTS: ServiceTemplateSettings = {
	serviceAssetsFolder: "",
	serviceTemplateNote: "Standard Order of Service",
	autoCreateSundays: false,
	autoCreateSundayCount: 2
};

export interface ServiceFolders {
	setlists: string;
	assets: string;
	/** Vault path of the standard order note, with its .md extension. */
	templateNote: string;
}

function cleanPath(path: string): string {
	return (path ?? "").trim().replace(/^\/+|\/+$/g, "");
}

/** Resolve the three places the template works with from the plugin settings. */
export function serviceFolders(setlistsFolder: string, settings: ServiceTemplateSettings): ServiceFolders {
	const setlists = cleanPath(setlistsFolder) || "Setlists";
	const parent = setlists.includes("/") ? setlists.slice(0, setlists.lastIndexOf("/") + 1) : "";
	const assets = cleanPath(settings.serviceAssetsFolder) || `${parent}Service Assets`;
	const note = cleanPath(settings.serviceTemplateNote) || SERVICE_TEMPLATE_DEFAULTS.serviceTemplateNote;
	const withFolder = note.includes("/") ? note : `${setlists}/${note}`;
	return { setlists, assets, templateNote: /\.md$/i.test(withFolder) ? withFolder : `${withFolder}.md` };
}

/** 0 = Sunday. Read in UTC so the answer never depends on the machine's time zone. */
function weekday(iso: string): number {
	const [year, month, day] = iso.split("-").map(Number);
	return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/** The next `count` Sundays, starting with today when today is a Sunday. */
export function nextSundays(today: string, count: number): string[] {
	if (!isISODate(today)) throw new Error(`Not an ISO date: ${today}`);
	const first = addDays(today, (7 - weekday(today)) % 7);
	return Array.from({ length: Math.max(0, Math.min(12, Math.floor(count))) }, (_, index) => addDays(first, index * 7));
}

/**
 * Which of the next Sundays still need a setlist. A Sunday is covered by a
 * note named "{date} Sunday Service" or the older "{date} Service"; any other
 * note on that date (a midweek gathering, a handout) does not count.
 */
export function sundaysToCreate(today: string, count: number, existingBasenames: string[]): string[] {
	const covered = new Set<string>();
	for (const basename of existingBasenames) {
		const parsed = parseDatedName(basename);
		if (parsed && /^(sunday service|service)$/i.test(parsed.label)) covered.add(parsed.date);
	}
	return nextSundays(today, count).filter((date) => !covered.has(date));
}

/** The date the "New service" dialog starts on: the coming Sunday for a Sunday service, else today. */
export function defaultServiceDate(today: string, type: ServiceType): string {
	return type === "Sunday Service" ? nextSundays(today, 1)[0] : today;
}
