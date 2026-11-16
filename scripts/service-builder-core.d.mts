// Types for the parts of service-builder-core.mjs that the plugin source
// imports. The .mjs file stays plain JavaScript so Node can run it directly
// (npm run service:build); this file only tells TypeScript what is in it.

export const SERVICE_TYPES: string[];
export const STANDARD_SLOTS: string[];
export const RECURRING_SLOT_FILES: Record<string, string>;

/** The standard slot a label means ("Kids Question" -> "Kids Questions"), or null. */
export function canonicalSlot(label: string): string | null;

export function defaultOrderLines(): string[];

export interface ServiceFromTemplateInput {
	date: string;
	type: string;
	templateText?: string | null;
	templatePath?: string;
	setlistsFolder: string;
	assetsFolder: string;
	start?: string;
	series?: string;
	hasFile?: (vaultPath: string) => boolean;
}

export interface ServiceFromTemplateResult {
	type: string;
	title: string;
	servicePath: string;
	serviceText: string;
	assetFolder: string;
	warnings: string[];
}

export function buildServiceFromTemplate(input: ServiceFromTemplateInput): ServiceFromTemplateResult;

export function splitFrontmatter(source: string): { meta: Record<string, string>; body: string };
export function headingBody(source: string, heading: string): string;
export function orderLines(source: string): string[];
export function normalizeSongName(value: string): string;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the CLI-only builder is untyped JavaScript
export function buildPerformanceEdition(input: any): any;
