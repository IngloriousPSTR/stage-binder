// The optional chart converter command. Stage build only.
//
// The converter itself and its dialog are private files that are not in this
// repository (see .gitignore and scripts/plugin-build-options.mjs). When they
// are present in the checkout, the stage build picks them up and this adds the
// command. When they are not, UgConvertModal is null and nothing is added.
import { Notice } from "obsidian";
import { UgConvertModal } from "sb-optional:ug-convert-modal";
import type StageBinderPlugin from "../main";

/** A line that opens with a [section] or a chord name: enough to call it a chart. */
const LOOKS_LIKE_CHART_RE = /^(?:\[|.{0,4}[A-G](#|b)?\b)/m;

/** True when this build carries the private converter. */
export function hasOptionalConverter(): boolean {
	return UgConvertModal !== null;
}

export function registerOptionalConverter(plugin: StageBinderPlugin): void {
	const ConvertModal = UgConvertModal;
	if (!ConvertModal) return;
	plugin.addCommand({
		id: "ug-paste-convert",
		name: "Convert Ultimate Guitar text to ChordPro",
		callback: () => {
			void (async () => {
				const text = await navigator.clipboard.readText().catch(() => "");
				if (!text || !LOOKS_LIKE_CHART_RE.test(text)) {
					new Notice("Clipboard doesn't look like a chord chart.");
					return;
				}
				new ConvertModal(plugin, text).open();
			})();
		}
	});
}
