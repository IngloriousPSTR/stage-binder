import obsidianmd from "eslint-plugin-obsidianmd";
import globals from "globals";
import { globalIgnores, defineConfig } from "eslint/config";

export default defineConfig(
	globalIgnores([
		"node_modules",
		".test-build",
		"tmp",
		"main.js",
		"esbuild.config.mjs",
		"package.json",
		"package-lock.json",
		"tsconfig.json",
		"versions.json",
		"examples",
		"web",
		// Private, untracked files that may exist on the maintainer's machine.
		"src/core/ug2chordpro.ts",
		"src/ui/ug-convert-modal.ts"
	]),
	{
		languageOptions: {
			globals: {
				...globals.browser,
				// Build flag replaced by esbuild (scripts/plugin-build-options.mjs).
				__STAGE_WEB__: "readonly"
			},
			parserOptions: {
				projectService: {
					allowDefaultProject: ["eslint.config.mts", "manifest.json"]
				},
				tsconfigRootDir: import.meta.dirname,
				extraFileExtensions: [".json"]
			}
		}
	},
	...obsidianmd.configs.recommended,
	{
		files: ["src/**/*.ts"],
		rules: {
			"obsidianmd/ui/sentence-case": ["warn", {
				brands: [
					"AirTurn", "AirTurns", "ChordPro", "Stage Binder", "Markdown", "Nashville",
					"PraiseCharts", "SongSelect", "Ultimate Guitar", "iA Writer Mono", "Menlo",
					"Obsidian", "SecretStorage"
				],
				acronyms: ["API", "CC", "CCLI", "HTTPS", "MIDI", "PDF", "YAML", "YYYY-MM-DD"],
				enforceCamelCaseLower: true
			}]
		}
	},
	{
		files: ["src/ui/settings.ts"],
		// Declarative settings require Obsidian 1.13.0. The plugin deliberately
		// retains the imperative settings API while supporting 1.8.7, including
		// its older slider tooltip behavior.
		rules: {
			"obsidianmd/settings-tab/prefer-setting-definitions": "off",
			"@typescript-eslint/no-deprecated": "off"
		}
	}
);
