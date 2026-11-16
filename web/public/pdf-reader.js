import * as pdfjs from "/vendor/pdfjs/pdf.min.mjs";

pdfjs.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs/pdf.worker.min.mjs";

const LAYOUT_KEY = "st-stage-pdf-layout-v2";
const NIGHT_KEY = "st-stage-pdf-night";
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

/** Night pages default to the stage theme; a player's own choice then sticks. */
function savedNight() {
  try {
    const value = localStorage.getItem(NIGHT_KEY);
    if (value === "1" || value === "0") return value === "1";
  } catch {
    // Storage may be unavailable in a restricted or private browser session.
  }
  return document.documentElement.dataset.theme !== "light";
}

const NIGHT_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 13.2A8.5 8.5 0 1 1 10.8 3.5a6.6 6.6 0 0 0 9.7 9.7z"/></svg>';

function savedLayout() {
  try {
    const value = localStorage.getItem(LAYOUT_KEY);
    if (value === "vertical" || value === "horizontal") return value;
  } catch {
    // Storage may be unavailable in a restricted or private browser session.
  }
  return "vertical";
}

function iconButton(label, icon) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "pdf-control";
  button.setAttribute("aria-label", label);
  button.title = label;
  button.innerHTML = icon;
  return button;
}

function pageIcon(horizontal) {
  return horizontal
    ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="8" height="14" rx="1.5"/><rect x="13" y="5" width="8" height="14" rx="1.5"/></svg>'
    : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="3" width="14" height="8" rx="1.5"/><rect x="5" y="13" width="14" height="8" rx="1.5"/></svg>';
}

function arrowIcon(direction) {
  const path = direction < 0 ? "M15 18l-6-6 6-6" : "M9 6l6 6-6 6";
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
}

/** Mount one app-owned, responsive PDF reader into an existing host. */
export async function mountPdfReader(host, { src, title }) {
  let disposed = false;
  let layout = savedLayout();
  let night = savedNight();
  let current = 0;
  let pdf = null;
  let loadingTask = null;
  let observer = null;
  let resizeObserver = null;
  let scrollFrame = 0;
  const pages = [];

  host.replaceChildren();
  host.classList.add("pdf-reader", `is-${layout}`);
  host.classList.toggle("is-night", night);
  host.setAttribute("aria-label", `${title} PDF reader`);

  const toolbar = document.createElement("div");
  toolbar.className = "pdf-toolbar";
  const previous = iconButton("Previous PDF page", arrowIcon(-1));
  const status = document.createElement("span");
  status.className = "pdf-status";
  status.textContent = "Loading PDF...";
  status.setAttribute("aria-live", "polite");
  const next = iconButton("Next PDF page", arrowIcon(1));
  const layoutButton = iconButton("Switch PDF page layout", pageIcon(layout === "horizontal"));
  layoutButton.classList.add("pdf-layout");
  const nightButton = iconButton("Night pages", NIGHT_ICON);
  nightButton.classList.add("pdf-night");
  toolbar.append(previous, status, next, layoutButton, nightButton);

  const viewport = document.createElement("div");
  viewport.className = "pdf-pages";
  viewport.tabIndex = 0;
  viewport.setAttribute("role", "region");
  viewport.setAttribute("aria-label", `${title} pages`);
  host.append(toolbar, viewport);
  const outerScroll = host.closest(".scroll");

  function syncControls() {
    const count = pages.length;
    status.textContent = count ? `Page ${current + 1} of ${count}` : "Loading PDF...";
    previous.disabled = current <= 0;
    next.disabled = current >= count - 1;
    layoutButton.setAttribute("aria-pressed", String(layout === "horizontal"));
    layoutButton.setAttribute("aria-label", layout === "horizontal"
      ? "PDF layout: horizontal pages. Switch to vertical pages"
      : "PDF layout: vertical pages. Switch to horizontal pages");
    layoutButton.title = layoutButton.getAttribute("aria-label");
    layoutButton.innerHTML = pageIcon(layout === "horizontal");
    nightButton.setAttribute("aria-pressed", String(night));
    nightButton.setAttribute("aria-label", night
      ? "Night pages are on: light notes on a dark page. Switch to white pages"
      : "White pages. Switch to night pages for a dark room");
    nightButton.title = night ? "Night pages on" : "Night pages off";
  }

  function pageScale(record) {
    const availableWidth = Math.max(280, viewport.clientWidth - (layout === "vertical" ? 24 : 8));
    const availableHeight = Math.max(360, viewport.clientHeight - (layout === "horizontal" ? 8 : 0));
    return layout === "horizontal"
      ? Math.min(availableWidth / record.base.width, availableHeight / record.base.height)
      : availableWidth / record.base.width;
  }

  async function renderPage(record) {
    if (disposed) return;
    const cssScale = pageScale(record);
    const outputScale = Math.min(window.devicePixelRatio || 1, 2);
    const renderScale = cssScale * outputScale;
    if (record.renderedScale && Math.abs(record.renderedScale - renderScale) < 0.15) return;
    if (record.rendering) return;
    record.rendering = true;
    try {
      const target = record.page.getViewport({ scale: renderScale });
      const css = record.page.getViewport({ scale: cssScale });
      record.canvas.width = Math.max(1, Math.ceil(target.width));
      record.canvas.height = Math.max(1, Math.ceil(target.height));
      record.canvas.style.width = `${Math.floor(css.width)}px`;
      record.canvas.style.height = `${Math.floor(css.height)}px`;
      record.renderTask = record.page.render({
        canvasContext: record.canvas.getContext("2d", { alpha: false }),
        viewport: target
      });
      await record.renderTask.promise;
      record.renderedScale = renderScale;
      record.element.classList.add("is-rendered");
    } catch (error) {
      if (error?.name !== "RenderingCancelledException" && !disposed) {
        console.error("St. Thomas Stage: PDF page render failed", src, error);
      }
    } finally {
      record.rendering = false;
      record.renderTask = null;
    }
  }

  function renderNearby() {
    for (let index = Math.max(0, current - 1); index <= Math.min(pages.length - 1, current + 1); index++) {
      void renderPage(pages[index]);
    }
  }

  function goTo(index, smooth = true) {
    const target = Math.max(0, Math.min(pages.length - 1, index));
    if (!pages[target] || target === current) return false;
    current = target;
    pages[target].element.scrollIntoView({
      behavior: smooth && !reduceMotion.matches ? "smooth" : "auto",
      block: layout === "vertical" ? "start" : "nearest",
      inline: layout === "horizontal" ? "start" : "nearest"
    });
    syncControls();
    renderNearby();
    return true;
  }

  function nearestPage() {
    if (pages.length < 2) return 0;
    const reference = layout === "horizontal"
      ? viewport.getBoundingClientRect().left
      : (outerScroll?.getBoundingClientRect().top ?? 0);
    return pages.reduce((best, record, index) => {
      const rect = record.element.getBoundingClientRect();
      const bestRect = pages[best].element.getBoundingClientRect();
      const position = layout === "horizontal" ? rect.left : rect.top;
      const bestPosition = layout === "horizontal" ? bestRect.left : bestRect.top;
      return Math.abs(position - reference) < Math.abs(bestPosition - reference) ? index : best;
    }, 0);
  }

  function syncFromScroll() {
    scrollFrame = 0;
    const nearest = nearestPage();
    if (nearest !== current) {
      current = nearest;
      syncControls();
      renderNearby();
    }
  }

  function applyLayout() {
    host.classList.toggle("is-horizontal", layout === "horizontal");
    host.classList.toggle("is-vertical", layout === "vertical");
    for (const record of pages) {
      record.renderedScale = 0;
      record.canvas.style.width = "";
      record.canvas.style.height = "";
    }
    syncControls();
    requestAnimationFrame(() => {
      if (!disposed && pages[current]) {
        pages[current].element.scrollIntoView({ block: "start", inline: "start" });
        renderNearby();
      }
    });
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    observer?.disconnect();
    resizeObserver?.disconnect();
    if (scrollFrame) cancelAnimationFrame(scrollFrame);
    for (const record of pages) record.renderTask?.cancel();
    void loadingTask?.destroy?.();
    void pdf?.destroy?.();
  }

  previous.addEventListener("click", () => goTo(current - 1));
  next.addEventListener("click", () => goTo(current + 1));
  layoutButton.addEventListener("click", () => {
    layout = layout === "horizontal" ? "vertical" : "horizontal";
    try { localStorage.setItem(LAYOUT_KEY, layout); } catch { /* Keep the session choice. */ }
    applyLayout();
  });
  nightButton.addEventListener("click", () => {
    night = !night;
    try { localStorage.setItem(NIGHT_KEY, night ? "1" : "0"); } catch { /* Keep the session choice. */ }
    host.classList.toggle("is-night", night);
    syncControls();
  });
  viewport.addEventListener("scroll", () => {
    if (!scrollFrame) scrollFrame = requestAnimationFrame(syncFromScroll);
  }, { passive: true });
  outerScroll?.addEventListener("scroll", () => {
    if (layout === "vertical" && !scrollFrame) scrollFrame = requestAnimationFrame(syncFromScroll);
  }, { passive: true });
  host.addEventListener("cps-pdf-step", (event) => {
    const detail = event.detail;
    detail.found = true;
    detail.moved = goTo(current + detail.delta);
  });
  host.addEventListener("cps-pdf-dispose", dispose, { once: true });
  syncControls();

  try {
    loadingTask = pdfjs.getDocument({
      url: src,
      cMapUrl: "/vendor/pdfjs/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "/vendor/pdfjs/standard_fonts/",
      wasmUrl: "/vendor/pdfjs/wasm/"
    });
    pdf = await loadingTask.promise;
    if (disposed) return;

    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      if (disposed) return;
      const base = page.getViewport({ scale: 1 });
      const element = document.createElement("section");
      element.className = "pdf-page";
      element.style.setProperty("--pdf-page-ratio", String(base.width / base.height));
      element.setAttribute("aria-label", `Page ${number} of ${pdf.numPages}`);
      const canvas = document.createElement("canvas");
      canvas.setAttribute("role", "img");
      canvas.setAttribute("aria-label", `${title}, page ${number}`);
      element.appendChild(canvas);
      viewport.appendChild(element);
      pages.push({ page, base, element, canvas, rendering: false, renderedScale: 0, renderTask: null });
    }
    host.setAttribute("aria-busy", "false");

    observer = "IntersectionObserver" in window
      ? new IntersectionObserver((entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const record = pages.find((candidate) => candidate.element === entry.target);
            if (record) void renderPage(record);
          }
        }, { root: outerScroll, rootMargin: "100%" })
      : null;
    for (const record of pages) observer?.observe(record.element);

    if ("ResizeObserver" in window) {
      resizeObserver = new ResizeObserver(() => {
        for (const record of pages) record.renderedScale = 0;
        renderNearby();
      });
      resizeObserver.observe(viewport);
    }
    syncControls();
    renderNearby();
  } catch (error) {
    if (disposed) return;
    console.error("St. Thomas Stage: PDF render failed", src, error);
    viewport.replaceChildren();
    const message = document.createElement("p");
    message.className = "pdf-error";
    message.textContent = "This PDF could not be rendered.";
    const open = document.createElement("a");
    open.className = "pdf-open-original";
    open.href = src;
    open.target = "_blank";
    open.rel = "noopener";
    open.textContent = "Open original PDF";
    viewport.append(message, open);
    status.textContent = "PDF unavailable";
    host.setAttribute("aria-busy", "false");
    previous.disabled = true;
    next.disabled = true;
  }
}
