// Bundle the dependency-free music engine for the browser stage app. The
// generated file is committed because Cloudflare serves web/public directly.
import { build } from "esbuild";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));

const result = await build({
	entryPoints: [resolve(repoRoot, "src/core/music.ts")],
	bundle: true,
	platform: "browser",
	format: "iife",
	globalName: "ChordProCore",
	target: "es2020",
	minify: true,
	metafile: true,
	banner: { js: "/* Generated from src/core/music.ts. Do not edit directly. */" },
	outfile: resolve(repoRoot, "web/public/chordpro-core.js"),
	logLevel: "warning"
});

const bundledDependencies = Object.keys(result.metafile.inputs).filter((path) => path.includes("node_modules/"));
if (bundledDependencies.length > 0) {
	throw new Error(`Web core pulled runtime dependencies: ${bundledDependencies.join(", ")}`);
}
