import createDOMPurify from "dompurify";
import MarkdownIt from "markdown-it";

const markdown = new MarkdownIt({
	html: false,
	linkify: false,
	typographer: false,
	breaks: false
});

const defaultLinkOpen = markdown.renderer.rules.link_open
	?? ((tokens, index, options, _env, renderer) => renderer.renderToken(tokens, index, options));

markdown.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
	tokens[index].attrSet("target", "_blank");
	tokens[index].attrSet("rel", "noopener noreferrer");
	return defaultLinkOpen(tokens, index, options, env, renderer);
};

const purifiers = new WeakMap();

function purifierFor(windowObject) {
	let purifier = purifiers.get(windowObject);
	if (!purifier) {
		purifier = createDOMPurify(windowObject);
		purifiers.set(windowObject, purifier);
	}
	return purifier;
}

/** Render CommonMark-compatible Markdown, then sanitize it before it reaches the DOM. */
export function renderMarkdown(source, windowObject = window) {
	const html = markdown.render(typeof source === "string" ? source : "");
	const sanitized = purifierFor(windowObject).sanitize(`<div data-cps-markdown-root>${html}</div>`, {
		USE_PROFILES: { html: true },
		FORBID_TAGS: ["style"]
	});
	const template = windowObject.document.createElement("template");
	template.innerHTML = sanitized;
	return template.content.querySelector("[data-cps-markdown-root]")?.innerHTML ?? sanitized;
}

/** Sanitize a publisher-supplied HTML fragment (card notes, legacy prose blocks). */
export function sanitizeHtml(html, windowObject = window) {
	return purifierFor(windowObject).sanitize(typeof html === "string" ? html : "", {
		USE_PROFILES: { html: true },
		FORBID_TAGS: ["style"]
	});
}

/** Mount stage prose and attach the presentation classes used by the existing app. */
export function mountMarkdown(host, source, windowObject = window) {
	host.innerHTML = renderMarkdown(source, windowObject);
	let allVoice = false;

	for (const element of [...host.children]) {
		if (element.tagName === "H1") {
			element.remove(); // the stage element already supplies the document title
			continue;
		}
		if (/^H[2-6]$/.test(element.tagName)) {
			element.classList.add("who", "reveal");
			allVoice = /\ball\b/i.test(element.textContent ?? "");
			continue;
		}

		element.classList.add("reveal");
		if (element.matches("p, ul, ol, blockquote")) element.classList.add("say");
		if (element.matches("ul, ol")) element.classList.add("saylist");
		if (element.matches("blockquote")) element.classList.add("sayquote");
		if (allVoice && element.matches("p, ul, ol, blockquote")) element.classList.add("all");
	}

	for (const link of host.querySelectorAll("a")) {
		link.target = "_blank";
		link.rel = "noopener noreferrer";
	}
}
