import esbuild from "esbuild";
import process from "process";
import { pluginBuildOptions, stageWebFromEnv } from "./scripts/plugin-build-options.mjs";

const prod = process.argv[2] === "production";
const stageWeb = stageWebFromEnv();
console.log(stageWeb
	? "stage build: web-stage features are compiled in (STAGE_WEB=1). Not for a community release."
	: "community build: web-stage features are compiled out");

const context = await esbuild.context(pluginBuildOptions({ stageWeb, prod }));

if (prod) {
	await context.rebuild();
	process.exit(0);
} else {
	await context.watch();
}
