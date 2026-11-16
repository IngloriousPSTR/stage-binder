// The private converter is optional. The bundler resolves these names to the
// private files when they are present in the checkout and the stage build is
// being made, and to null stubs otherwise (scripts/plugin-build-options.mjs),
// so the public repository builds and runs without them.
declare module "sb-optional:ug2chordpro" {
	export const convertMdSong: ((text: string) => string) | null;
}

declare module "sb-optional:ug-convert-modal" {
	import type { Modal } from "obsidian";
	import type StageBinderPlugin from "../main";
	export const UgConvertModal: (new (plugin: StageBinderPlugin, raw: string) => Modal) | null;
}
