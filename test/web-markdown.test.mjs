import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { mountMarkdown, renderMarkdown, sanitizeHtml } from "../web/src/markdown.js";

function hostFor(source) {
	const window = new Window();
	const host = window.document.createElement("div");
	mountMarkdown(host, source, window);
	return host;
}

test("web prose renders real Markdown structure", () => {
	const host = hostFor([
		"# Reading",
		"",
		"## Leader",
		"A paragraph with **bold**, *emphasis*, and a [link](https://example.com).",
		"",
		"- First",
		"  - Nested",
		"",
		"> A quotation",
		"> across one block."
	].join("\n"));

	assert.equal(host.querySelector("h1"), null);
	assert.equal(host.querySelector("h2")?.textContent, "Leader");
	assert.ok(host.querySelector("strong"));
	assert.ok(host.querySelector("em"));
	assert.equal(host.querySelectorAll("ul").length, 2);
	assert.match(host.querySelector("blockquote")?.textContent ?? "", /quotation\s+across one block/);
	assert.equal(host.querySelector("a")?.target, "_blank");
	assert.equal(host.querySelector("a")?.rel, "noopener noreferrer");
});

test("All headings style following prose until the next heading", () => {
	const host = hostFor("## All\nWe respond.\n\n- Together\n\n## Leader\nI continue.");
	const paragraphs = host.querySelectorAll("p");
	assert.ok(paragraphs[0].classList.contains("all"));
	assert.ok(host.querySelector("ul")?.classList.contains("all"));
	assert.ok(!paragraphs[1].classList.contains("all"));
});

test("web prose neutralizes raw HTML and unsafe links", () => {
	const window = new Window();
	const html = renderMarkdown("<script>alert(1)</script>\n\n[Bad](javascript:alert(1))", window);
	const host = window.document.createElement("div");
	host.innerHTML = html;
	assert.equal(host.querySelector("script"), null);
	assert.equal(host.querySelector("a"), null);
	assert.match(host.textContent ?? "", /script/);
});

test("card notes render as Markdown, so raw HTML in a note never becomes markup", () => {
	const window = new Window();
	const host = window.document.createElement("div");
	host.innerHTML = renderMarkdown('Pad in *C* <img src="x" onerror="alert(1)"><script>alert(1)</script>', window);
	assert.equal(host.querySelector("em")?.textContent, "C");
	assert.equal(host.querySelector("img"), null);
	assert.equal(host.querySelector("script"), null);
	// sanitizeHtml guards legacy pre-Markdown prose blocks. DOMPurify needs a real
	// browser DOM to strip markup (happy-dom passes input through), so its
	// stripping is verified in the browser check, not here.
	assert.equal(sanitizeHtml(undefined, window), "");
});
