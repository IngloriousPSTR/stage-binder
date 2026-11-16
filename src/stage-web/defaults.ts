// Settings owned by the web-stage features. Types and defaults only, so
// main.ts can merge them without pulling any web code into the bundle.

export interface StageWebSettings {
	/** "Publish upcoming sets" reaches this many days back (recent services stay on the site). */
	publishDaysBack: number;
	/** ...and this many days ahead. */
	publishDaysAhead: number;
	/** How often this device checks the site for staff uploads to file, in seconds. */
	inboxPollSeconds: number;
}

export const STAGE_WEB_DEFAULTS: StageWebSettings = {
	publishDaysBack: 14,
	publishDaysAhead: 35,
	inboxPollSeconds: 60
};

/**
 * Filing staff uploads is switched per device (Obsidian's local storage, not
 * the synced settings file): one always-on computer files, the others do not.
 * It starts off on every device.
 */
export const INBOX_DEVICE_KEY = "stage-binder-inbox-filing";
/** Set once the "turn filing on" hint has been shown on this device. */
export const INBOX_HINT_KEY = "stage-binder-inbox-filing-hint";
