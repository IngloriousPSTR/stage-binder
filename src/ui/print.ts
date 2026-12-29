// Print one rendered chart on its own (issue #8). The chart is copied into a
// print-only element at the end of <body>; the print stylesheet hides the rest
// of the app, and the system print dialog offers paper or Save as PDF.

import { Platform } from "obsidian";

const SHEET_CLASS = "sb-print-sheet";
const PRINTING_CLASS = "sb-printing";

/** One entry per window with a print copy; popouts have their own document. */
const cleanups = new Map<Document, () => void>();

/** Where the system print dialog keeps its PDF choice. */
export function savePdfHint(): string {
	if (Platform.isMacOS) return "To save a PDF: in the print window, open the PDF menu and choose Save as PDF.";
	if (Platform.isWin) return "To save a PDF: in the print window, choose Microsoft Print to PDF as the printer.";
	return "To save a PDF: in the print window, choose Save as PDF or Print to File.";
}

/** Remove the print copies left in any window. Harmless when there are none. */
export function clearAllPrintSheets(): void {
	for (const cleanup of [...cleanups.values()]) cleanup();
}

/**
 * Open the print dialog for a rendered chart, exactly as shown: key, form,
 * columns, text size, and diagrams. The title becomes the suggested PDF name.
 */
export function printChart(chartEl: HTMLElement, title: string): void {
	// A chart in a popout window prints from that window.
	const doc = chartEl.ownerDocument;
	const win = doc.defaultView;
	if (!win) throw new Error("the chart is not in a window");
	cleanups.get(doc)?.();

	// "print" is the class Obsidian's own print stylesheet leaves visible;
	// "theme-light" gives the copy light colors when the app is dark.
	const sheet = doc.body.createDiv({ cls: ["print", "theme-light", SHEET_CLASS] });
	const copy = chartEl.cloneNode(true) as HTMLElement;
	// The "you are here" highlight belongs to the scroll position, not the song.
	for (const chip of Array.from(copy.querySelectorAll(".is-current"))) chip.classList.remove("is-current");
	sheet.append(copy);

	const previousTitle = doc.title;
	const cleanup = () => {
		cleanups.delete(doc);
		win.removeEventListener("afterprint", cleanup);
		win.removeEventListener("pagehide", cleanup);
		sheet.remove();
		doc.body.classList.remove(PRINTING_CLASS);
		// Leave the title alone if Obsidian changed it in the meantime.
		if (doc.title === title) doc.title = previousTitle;
	};
	cleanups.set(doc, cleanup);

	doc.body.classList.add(PRINTING_CLASS);
	doc.title = title;
	win.addEventListener("afterprint", cleanup);
	// A popout closed before afterprint must not stay referenced.
	win.addEventListener("pagehide", cleanup);
	try {
		win.print();
	} catch (err) {
		cleanup();
		throw err;
	}
}
