// Bundle UI tests with the real plugin modules, replacing only Obsidian's
// runtime API. happy-dom supplies the browser DOM that Obsidian normally owns.
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { optionalConverterPlugin } from "./plugin-build-options.mjs";

mkdirSync(".test-build", { recursive: true });

const outfiles = [".test-build/ui.test.mjs", ".test-build/stage-ui.test.mjs"];
await build({
	entryPoints: ["test/ui.test.ts", "test/stage-ui.test.ts"],
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node20",
	outdir: ".test-build",
	outExtension: { ".js": ".mjs" },
	external: ["node:*", "happy-dom"],
	alias: { obsidian: resolve("test/ui/obsidian-mock.ts") },
	plugins: [optionalConverterPlugin()],
	define: { __STAGE_WEB__: "true" },
	logLevel: "warning"
});

const result = spawnSync(process.execPath, ["--test", ...outfiles], { stdio: "inherit" });
process.exit(result.status ?? 1);
