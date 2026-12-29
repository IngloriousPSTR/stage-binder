// Reading-mode renderer for ```chordpro fenced blocks in .md notes
// (BRIEF.md section 6a). Includes per-block transpose and Nashville-number
// controls; both are display-only and never touch the note. The host note's
// frontmatter properties (key, capo, tempo...) feed the render as directives.
import { setIcon } from "obsidian";
import type StageBinderPlugin from "../main";
import { detectCapo, detectKey, renderChart, transposeSource } from "../core/chordpro";
import { extractChordproBlocks, metaToDirectives } from "../core/frontmatter";
import { toNashvilleSource } from "../core/nashville";
import { hasShapeChords, isPrintNote } from "../core/share";
import { appendDiagramStrip, appendMetaLine, attachChordClicks, setChartHtml, SHAPES_HINT } from "./render-song";

export function renderChordproBlock(
	plugin: StageBinderPlugin,
	text: string,
	el: HTMLElement,
	frontmatter?: Record<string, unknown> | null
): void {
	// A print note made from a print note holds that whole note in its block.
	// Show the song in it, not the note's text around the song.
	const source = extractChordproBlocks(text) ?? text;
	el.addClass("sb-codeblock");
	let offset = 0;
	let nashville = false;

	// Frontmatter is the canonical metadata for .md songs; translate it into
	// directives the block does not already declare.
	const directives = frontmatter ? metaToDirectives(frontmatter, source) : [];
	const resolved = directives.length > 0 ? directives.join("\n") + "\n\n" + source : source;
	const key = detectKey(resolved) ?? undefined;

	// "Top of the chart" (the default) means the Preview, so ordinary notes stay
	// as written. A print note is the paper version of that chart and gets the
	// same strip.
	const forPrint = isPrintNote(frontmatter);
	const placement = plugin.settings.diagramPlacement;
	const showDiagrams = placement === "inline" || (placement === "chart-top" && forPrint);

	const controls = el.createDiv({ cls: "sb-chart-controls sb-codeblock-controls" });
	const body = el.createDiv({ cls: "sb-chart" });

	// Tapping a chord opens the Toolbox fingering dock. The listener is
	// delegated on `body`, which outlives each re-render, so it is attached
	// once here rather than inside render(). Settings changes re-run this
	// whole processor via plugin.rerenderReadingViews().
	if (plugin.settings.chordTapDock) {
		attachChordClicks(body, (symbol) => void plugin.openChordDock(symbol));
	}

	const down = controls.createEl("button", { cls: "sb-transpose-btn" });
	setIcon(down, "minus");
	down.setAttribute("aria-label", "Transpose down a semitone");

	const offsetEl = controls.createSpan({ cls: "sb-transpose-offset", text: "0" });

	const up = controls.createEl("button", { cls: "sb-transpose-btn" });
	setIcon(up, "plus");
	up.setAttribute("aria-label", "Transpose up a semitone");

	const reset = controls.createEl("button", { cls: "sb-chart-btn sb-hidden", text: "Reset" });
	reset.setAttribute("aria-label", "Reset transpose");

	let nashBtn: HTMLButtonElement | null = null;
	if (key) {
		nashBtn = controls.createEl("button", { cls: "sb-chart-btn sb-toggle-btn", text: "Nashville" });
		nashBtn.setAttribute("aria-label", "Toggle Nashville numbers");
	}

	const render = () => {
		offsetEl.setText(offset === 0 ? "0" : offset > 0 ? `+${offset}` : `${offset}`);
		reset.toggleClass("sb-hidden", offset === 0);
		nashBtn?.toggleClass("is-active", nashville);
		let displaySource = transposeSource(resolved, offset, key);
		if (nashville) displaySource = toNashvilleSource(displaySource);
		const chart = renderChart(displaySource, 0);
		setChartHtml(body, chart.html);
		// Paper has no Tools panel, so the key and capo have to be on the page.
		if (forPrint) appendMetaLine(body, chart, detectCapo(resolved), hasShapeChords(resolved) ? SHAPES_HINT : "");
		if (showDiagrams && !nashville) {
			appendDiagramStrip(body, displaySource);
		}
	};

	reset.addEventListener("click", () => {
		offset = 0;
		render();
	});

	down.addEventListener("click", () => {
		offset = Math.max(-11, offset - 1);
		render();
	});
	up.addEventListener("click", () => {
		offset = Math.min(11, offset + 1);
		render();
	});
	nashBtn?.addEventListener("click", () => {
		nashville = !nashville;
		render();
	});

	render();
}
