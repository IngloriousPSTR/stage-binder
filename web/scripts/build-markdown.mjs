import { build } from "esbuild";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = dirname(dirname(fileURLToPath(import.meta.url)));

await build({
	entryPoints: [resolve(webRoot, "src/markdown.js")],
	bundle: true,
	platform: "browser",
	format: "iife",
	globalName: "ChordProMarkdown",
	target: "es2020",
	minify: true,
	banner: { js: "/* Generated from web/src/markdown.js. Do not edit directly. */" },
	outfile: resolve(webRoot, "public/markdown.js"),
	logLevel: "warning"
});
