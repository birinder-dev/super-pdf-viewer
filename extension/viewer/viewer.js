import * as pdfjsLib from "../vendor/pdfjs/pdf.mjs";
import {
  buildEditedPdfBytes,
  createBlackPageBytes,
  extractSinglePageBytes,
  mergePdfItems,
  getPdfPageCount,
  triggerPdfDownload,
} from "./pdf-ops.js";
import {
  getMergeItems,
  getMergeCounts,
  addMergeItem,
  removeMergeItem,
  reorderMergeItems,
  clearMergeItems,
  saveSessionFile,
  getSessionFile,
} from "./merge-store.js";

/* ------------------------------------------------------------------ setup */

const PDF_TO_CSS = 96 / 72;
const ZOOM_STEPS = [25, 33, 50, 67, 75, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400];
const $ = (id) => document.getElementById(id);

pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL(
  "vendor/pdfjs/pdf.worker.mjs",
);

const ASSET_URLS = {
  cMapUrl: chrome.runtime.getURL("vendor/pdfjs/cmaps/"),
  standardFontDataUrl: chrome.runtime.getURL("vendor/pdfjs/standard_fonts/"),
  wasmUrl: chrome.runtime.getURL("vendor/pdfjs/wasm/"),
  iccUrl: chrome.runtime.getURL("vendor/pdfjs/iccs/"),
};

const els = {
  scroller: $("scroller"),
  pages: $("pages"),
  thumbs: $("thumbs"),
  outline: $("outline"),
  results: $("results"),
  resultsTab: $("resultsTab"),
  resultsCount: $("resultsCount"),
  sidebar: $("sidebar"),
  docTitle: $("docTitle"),
  docSub: $("docSub"),
  pageInput: $("pageInput"),
  pageCount: $("pageCount"),
  zoomLabel: $("zoomLabel"),
  footInfo: $("footInfo"),
  footSlotBtn: $("footSlotBtn"),
  footSlotInput: $("footSlotInput"),
  empty: $("empty"),
  loading: $("loading"),
  loadingText: $("loadingText"),
  loadingSub: $("loadingSub"),
  error: $("error"),
  errorMsg: $("errorMsg"),
  errorHint: $("errorHint"),
  errorRetry: $("errorRetry"),
  errorSettings: $("errorSettings"),
  drop: $("drop"),
  findbar: $("findbar"),
  findInput: $("findInput"),
  findCount: $("findCount"),
  fileInput: $("fileInput"),
  progress: $("progress"),
  progressBar: $("progressBar"),
  toast: $("toast"),
  passwordDialog: $("passwordDialog"),
  passwordForm: $("passwordForm"),
  passwordInput: $("passwordInput"),
  passwordMsg: $("passwordMsg"),
  btnUndo: $("btnUndo"),
  btnRedo: $("btnRedo"),
  btnDeletePage: $("btnDeletePage"),
  btnAddBlackPage: $("btnAddBlackPage"),
  btnSaveToMerge: $("btnSaveToMerge"),
  btnDownload: $("btnDownload"),
  mergeTab: $("mergeTab"),
  mergeCount: $("mergeCount"),
  mergeSlots: $("mergeSlots"),
  mergeList: $("mergeList"),
  mergeFileInput: $("mergeFileInput"),
  btnMergeAddDoc: $("btnMergeAddDoc"),
  btnMergeAddPage: $("btnMergeAddPage"),
  btnMergeAddFile: $("btnMergeAddFile"),
  btnMergeClear: $("btnMergeClear"),
  btnMergeDownload: $("btnMergeDownload"),
};

const state = {
  doc: null,
  token: 0,
  numPages: 0,
  dims: [],
  pages: [],
  pageOrder: [],
  undoStack: [],
  redoStack: [],
  selectedPage: 1,
  sourceBytes: null,
  mergeItems: [],
  mergeSlot: Math.min(3, Math.max(1, Number(localStorage.getItem("spv:merge-slot") || 1) || 1)),
  mergeNames: loadMergeNames(),
  mergeCounts: { 1: 0, 2: 0, 3: 0, total: 0 },
  url: null,
  file: null,
  fileName: "document.pdf",
  fileSize: 0,
  docKey: "",
  zoom: 100,
  scale: (100 / 100) * PDF_TO_CSS,
  fit: "width",
  rotation: 0,
  currentPage: 1,
  theme: "dark",
  sidebarOpen: true,
  activeTab: "thumbs",
  query: "",
  matches: [],
  matchIndex: -1,
  searchToken: 0,
  currentRange: null,
  settings: { theme: "system", defaultZoom: "fit-width" },
};

const renderQueue = [];
let activeRenders = 0;

const thumbQueue = [];
let activeThumbs = 0;

/* ---------------------------------------------------------------- helpers */

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function loadMergeNames() {
  const defaults = { 1: "PDF 1", 2: "PDF 2", 3: "PDF 3" };
  try {
    const raw = JSON.parse(localStorage.getItem("spv:merge-names") || "{}");
    return {
      1: String(raw[1] || "").trim() || defaults[1],
      2: String(raw[2] || "").trim() || defaults[2],
      3: String(raw[3] || "").trim() || defaults[3],
    };
  } catch {
    return defaults;
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function debounce(fn, wait) {
  let timer = 0;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

function fmtBytes(bytes) {
  if (!bytes) return "";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

function nameFromUrl(url) {
  try {
    const parsed = new URL(url);
    const last = parsed.pathname.split("/").filter(Boolean).pop() || "document.pdf";
    return decodeURIComponent(last);
  } catch {
    return "document.pdf";
  }
}

function hostFromUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "file:") return "Local file";
    return parsed.host;
  } catch {
    return "";
  }
}

function isSafeExternalUrl(value) {
  try {
    const parsed = new URL(value, location.href);
    return ["http:", "https:", "mailto:"].includes(parsed.protocol);
  } catch {
    return false;
  }
}

function showToast(message, duration = 2400) {
  els.toast.textContent = message;
  els.toast.hidden = false;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => {
    els.toast.hidden = true;
  }, duration);
}

function setProgress(fraction) {
  els.progressBar.style.width = `${clamp(fraction, 0, 1) * 100}%`;
}

/* ------------------------------------------------------------------ theme */

function resolveTheme(setting) {
  if (setting === "system") {
    return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return setting === "light" ? "light" : "dark";
}

function applyTheme(theme) {
  state.theme = theme;
  document.documentElement.dataset.theme = theme;
}

function toggleTheme() {
  const next = state.theme === "dark" ? "light" : "dark";
  applyTheme(next);
  chrome.storage.sync.set({ theme: next });
}

/* ----------------------------------------------------------------- layout */

function captureAnchor() {
  if (!state.pages.length) return null;
  const top = els.scroller.scrollTop + 6;
  let index = 0;
  for (let i = 0; i < state.pages.length; i++) {
    const el = state.pages[i].el;
    if (el.offsetTop <= top) index = i;
    else break;
  }
  const el = state.pages[index].el;
  return {
    index,
    ratio: (top - el.offsetTop) / Math.max(1, el.offsetHeight),
  };
}

function restoreAnchor(anchor) {
  const page = state.pages[anchor.index];
  if (!page) return;
  els.scroller.scrollTop =
    page.el.offsetTop + anchor.ratio * page.el.offsetHeight - 6;
}

function pageElementTop(page) {
  return page.el.offsetTop;
}

function layout({ anchor = true } = {}) {
  if (!state.doc || !state.pages.length) return;
  const saved = anchor ? captureAnchor() : null;
  const scale = state.scale;

  for (const page of state.pages) {
    const rotated = state.rotation % 180 !== 0;
    const width = (rotated ? page.baseH : page.baseW) * scale;
    const height = (rotated ? page.baseW : page.baseH) * scale;
    page.el.style.width = `${width}px`;
    page.el.style.height = `${height}px`;
    page.el.style.setProperty("--scale-factor", String(scale));
    page.el.style.setProperty("--total-scale-factor", "1");

    if (
      (page.rendered || page.rendering) &&
      (page.renderedScale !== scale || page.renderedRotation !== state.rotation)
    ) {
      if (page.rendering) {
        try {
          page.renderTask?.cancel();
        } catch {
          /* ignore */
        }
        page.renderTask = null;
        page.rendering = false;
      }
      page.rendered = false;
      page.queued = false;
    }
  }

  if (saved) restoreAnchor(saved);
  updateZoomUI();
  updateFitUI();
  updatePageUI();
  renderVisiblePages();
  scheduleHighlights();
}

function computeFitZoom(mode, pageNumber = state.currentPage) {
  const page = state.pages[pageNumber - 1] || state.pages[0];
  if (!page) return 100;
  const rotated = state.rotation % 180 !== 0;
  const baseW = rotated ? page.baseH : page.baseW;
  const baseH = rotated ? page.baseW : page.baseH;
  const availW = Math.max(120, els.scroller.clientWidth - 52);
  const availH = Math.max(120, els.scroller.clientHeight - 44);

  const scale =
    mode === "page"
      ? Math.min(availW / baseW, availH / baseH)
      : availW / baseW;

  return clamp((scale / PDF_TO_CSS) * 100, 10, 500);
}

function setZoom(percent, { anchor = true, fit = null } = {}) {
  const next = clamp(Math.round(percent * 10) / 10, 10, 500);
  const changed = Math.abs(next - state.zoom) > 0.01;
  state.fit = fit;
  state.zoom = next;
  state.scale = (next / 100) * PDF_TO_CSS;
  if (changed) {
    layout({ anchor });
  } else {
    updateZoomUI();
    updateFitUI();
  }
}

function stepZoom(direction) {
  const current = state.zoom;
  let next;
  if (direction > 0) {
    next = ZOOM_STEPS.find((step) => step > current + 0.01) ?? ZOOM_STEPS.at(-1);
  } else {
    next = [...ZOOM_STEPS].reverse().find((step) => step < current - 0.01) ?? ZOOM_STEPS[0];
  }
  setZoom(next);
}

function fitWidth() {
  setZoom(computeFitZoom("width"), { fit: "width" });
}

function fitPage() {
  setZoom(computeFitZoom("page"), { fit: "page" });
}

function updateZoomUI() {
  els.zoomLabel.textContent = `${Math.round(state.zoom)}%`;
}

function updateFitUI() {
  $("btnFit").classList.toggle("active", state.fit === "width");
}

function updatePageUI() {
  els.pageInput.value = String(state.currentPage);
  $("btnPrevPage").disabled = state.currentPage <= 1;
  $("btnNextPage").disabled = state.currentPage >= state.numPages;
  markActiveThumb();
}

function goToPage(number, { smooth = true } = {}) {
  if (!state.pages.length) return;
  const num = clamp(Math.round(number), 1, state.numPages);
  const page = state.pages[num - 1];
  if (!page) return;

  if (state.fit) {
    const next = computeFitZoom(state.fit, num);
    if (Math.abs(next - state.zoom) > 0.5) {
      setZoom(next, { fit: state.fit, anchor: false });
    }
  }

  const top = Math.max(0, pageElementTop(page) - 14);
  els.scroller.scrollTo({
    top,
    behavior: smooth ? "smooth" : "auto",
  });
  state.currentPage = num;
  updatePageUI();
  enqueueRender(page, true);
}

/* --------------------------------------------------------------- rendering */

function clearPage(page) {
  try {
    page.renderTask?.cancel();
  } catch {
    /* already finished */
  }
  page.renderTask = null;
  page.canvas?.remove();
  page.canvas = null;
  page.textLayerEl.replaceChildren();
  page.linkLayerEl.replaceChildren();
  page.rendered = false;
  page.renderedScale = 0;
  page.renderedRotation = -1;
  page.domRanges = null;
}

function enqueueRender(page, priority = false) {
  if (!state.doc || page.rendered || page.rendering || page.queued) return;
  if (
    page.renderedScale === state.scale &&
    page.renderedRotation === state.rotation
  ) {
    return;
  }
  page.queued = true;
  if (priority) renderQueue.unshift(page);
  else renderQueue.push(page);
  pumpRenderQueue();
}

function pumpRenderQueue() {
  while (activeRenders < 2 && renderQueue.length) {
    const page = renderQueue.shift();
    page.queued = false;
    activeRenders++;
    renderPage(page)
      .catch(() => {})
      .finally(() => {
        activeRenders--;
        pumpRenderQueue();
      });
  }
}

async function getTextContent(page) {
  if (page.isBlack) return { items: [], styles: {} };
  if (!page.textContentPromise) {
    page.textContentPromise = state.doc
      .getPage(page.origNum ?? page.num)
      .then((proxy) => proxy.getTextContent());
  }
  return page.textContentPromise;
}

async function renderPage(page) {
  if (!state.doc || page.rendering) return;
  const doc = state.doc;
  const token = state.token;
  const scale = state.scale;
  const rotation = state.rotation;
  if (page.rendered && page.renderedScale === scale && page.renderedRotation === rotation) return;

  if (page.isBlack) {
    page.rendering = true;
    try {
      const rotated = rotation % 180 !== 0;
      const w = (rotated ? page.baseH : page.baseW) * scale;
      const h = (rotated ? page.baseW : page.baseH) * scale;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      const ctx = canvas.getContext("2d", { alpha: false });
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      page.canvas?.remove();
      page.canvas = canvas;
      page.el.prepend(canvas);
      page.rendered = true;
      page.renderedScale = scale;
      page.renderedRotation = rotation;
    } finally {
      page.rendering = false;
    }
    return;
  }

  page.rendering = true;
  const renderId = (page.renderId || 0) + 1;
  page.renderId = renderId;
  try {
    const proxy = await doc.getPage(page.origNum ?? page.num);
    if (token !== state.token || scale !== state.scale || rotation !== state.rotation) return;

    const viewport = proxy.getViewport({ scale, rotation });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(viewport.width * dpr));
    canvas.height = Math.max(1, Math.round(viewport.height * dpr));
    const context = canvas.getContext("2d", { alpha: false });

    const task = proxy.render({
      canvas,
      canvasContext: context,
      viewport,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
      background: "#ffffff",
    });
    page.renderTask = task;
    await task.promise;

    if (token !== state.token || scale !== state.scale || rotation !== state.rotation) {
      return;
    }

    page.canvas?.remove();
    page.canvas = canvas;
    page.el.prepend(canvas);
    page.textLayerEl.replaceChildren();
    page.linkLayerEl.replaceChildren();
    page.domRanges = null;

    try {
      const textContent = await getTextContent(page);
      if (token !== state.token || scale !== state.scale || rotation !== state.rotation) return;
      const textLayer = new pdfjsLib.TextLayer({
        textContentSource: textContent,
        container: page.textLayerEl,
        viewport,
      });
      await textLayer.render();
    } catch (error) {
      console.warn(`Text layer for page ${page.num} failed`, error);
    }

    if (token !== state.token || scale !== state.scale || rotation !== state.rotation) return;

    page.rendered = true;
    page.renderedScale = scale;
    page.renderedRotation = rotation;
    page.domRanges = null;
    page.errorCount = 0;

    addLinkOverlays(page, proxy, viewport, renderId).catch(() => {});
    if (state.query) scheduleHighlights();
  } catch (error) {
    if (error?.name !== "RenderingCancelledException" && token === state.token) {
      page.errorCount = (page.errorCount || 0) + 1;
      console.warn(`Page ${page.num} failed to render`, error);
    }
  } finally {
    page.rendering = false;
    if (
      !page.rendered &&
      state.doc &&
      state.pages[page.num - 1] === page &&
      (page.errorCount || 0) < 3 &&
      page.renderedScale !== state.scale &&
      isPageNearViewport(page)
    ) {
      enqueueRender(page, true);
    }
  }
}

function isPageNearViewport(page) {
  const top = els.scroller.scrollTop - 900;
  const bottom = els.scroller.scrollTop + els.scroller.clientHeight + 900;
  const elTop = pageElementTop(page);
  return elTop + page.el.offsetHeight > top && elTop < bottom;
}

async function addLinkOverlays(page, proxy, viewport, renderId) {
  const annotations = await proxy.getAnnotations({ intent: "display" });
  if (!page.rendered || page.renderId !== renderId) return;
  const fragment = document.createDocumentFragment();

  for (const annotation of annotations) {
    if (annotation.subtype !== "Link" || !annotation.rect) continue;
    const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(annotation.rect);
    const left = Math.min(x1, x2);
    const top = Math.min(y1, y2);
    const width = Math.abs(x2 - x1);
    const height = Math.abs(y2 - y1);
    if (width < 2 || height < 2) continue;

    const link = document.createElement("a");
    link.style.left = `${left}px`;
    link.style.top = `${top}px`;
    link.style.width = `${width}px`;
    link.style.height = `${height}px`;

    if (annotation.url && isSafeExternalUrl(annotation.url)) {
      link.href = annotation.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.title = annotation.url;
    } else if (annotation.dest) {
      link.href = "#";
      link.title = "Go to page";
      link.addEventListener("click", async (event) => {
        event.preventDefault();
        const number = await resolveDestination(annotation.dest);
        if (number) goToPage(number);
      });
    } else {
      continue;
    }

    fragment.append(link);
  }

  page.linkLayerEl.append(fragment);
}

async function resolveDestination(dest) {
  try {
    let destination = dest;
    if (typeof destination === "string") {
      destination = await state.doc.getDestination(destination);
    }
    if (!Array.isArray(destination) || !destination.length) return null;
    const ref = destination[0];
    let origNum = null;
    if (typeof ref === "number") origNum = ref + 1;
    else if (ref && typeof ref === "object") {
      origNum = (await state.doc.getPageIndex(ref)) + 1;
    }
    if (origNum != null) {
      const idx = state.pageOrder.indexOf(origNum);
      if (idx !== -1) return idx + 1;
      return clamp(origNum, 1, state.numPages);
    }
  } catch {
    /* broken destination */
  }
  return null;
}

function renderVisiblePages() {
  if (!state.doc || !state.pages.length) return;
  const top = els.scroller.scrollTop;
  const bottom = top + els.scroller.clientHeight;
  const margin = 900;
  for (const page of state.pages) {
    const elTop = pageElementTop(page);
    const elBottom = elTop + page.el.offsetHeight;
    if (elBottom > top - margin && elTop < bottom + margin) {
      enqueueRender(page);
    }
  }
}

const pageObserver = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      const page = entry.target.__page;
      if (!page) continue;
      if (entry.isIntersecting) {
        enqueueRender(page, true);
      } else if (Math.abs(page.num - state.currentPage) > 4) {
        clearPage(page);
      }
    }
  },
  { root: els.scroller, rootMargin: "900px 0px" },
);

/* ------------------------------------------------------------- thumbnails */

const thumbObserver = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const page = entry.target.__page;
      if (page) enqueueThumb(page);
    }
  },
  { root: els.thumbs.closest(".panel"), rootMargin: "320px" },
);

function buildThumbs() {
  els.thumbs.replaceChildren();
  const fragment = document.createDocumentFragment();

  for (const page of state.pages) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "thumb";
    button.dataset.page = String(page.num);
    button.setAttribute("aria-label", `Page ${page.num}`);
    button.__page = page;

    const skeleton = document.createElement("div");
    skeleton.className = "thumb-skeleton";

    const number = document.createElement("span");
    number.className = "thumb-num";
    number.textContent = String(page.num);

    const del = document.createElement("span");
    del.className = "thumb-delete";
    del.title = "Delete page (Del)";
    del.setAttribute("role", "button");
    del.setAttribute("aria-label", `Delete page ${page.num}`);
    del.innerHTML = '<svg class="icon"><use href="#i-trash"></use></svg>';
    del.addEventListener("click", (event) => {
      event.stopPropagation();
      deletePageAt(page.num);
    });

    button.append(skeleton, number, del);
    button.addEventListener("click", () => {
      selectPage(page.num);
      goToPage(page.num);
    });
    page.thumbEl = button;
    fragment.append(button);
    thumbObserver.observe(button);
  }

  els.thumbs.append(fragment);
  markActiveThumb();
}

function enqueueThumb(page) {
  if (!state.doc || page.thumbRendered || page.thumbQueued || page.thumbRendering) return;
  page.thumbQueued = true;
  thumbQueue.push(page);
  pumpThumbQueue();
}

function pumpThumbQueue() {
  while (activeThumbs < 2 && thumbQueue.length) {
    const page = thumbQueue.shift();
    page.thumbQueued = false;
    activeThumbs++;
    renderThumb(page)
      .catch(() => {})
      .finally(() => {
        activeThumbs--;
        pumpThumbQueue();
      });
  }
}

async function renderThumb(page) {
  if (!state.doc || page.thumbRendered) return;
  page.thumbRendering = true;
  const token = state.token;
  try {
    if (page.isBlack) {
      const cssWidth = 180;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(cssWidth * dpr));
      canvas.height = Math.max(1, Math.round(cssWidth * (page.baseH / page.baseW) * dpr));
      const ctx = canvas.getContext("2d", { alpha: false });
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      if (token !== state.token || !page.thumbEl) return;
      page.thumbEl.querySelector(".thumb-skeleton")?.remove();
      page.thumbEl.prepend(canvas);
      page.thumbRendered = true;
      return;
    }
    const proxy = await state.doc.getPage(page.origNum ?? page.num);
    if (token !== state.token) return;
    const cssWidth = 180;
    const scale = cssWidth / page.baseW;
    const viewport = proxy.getViewport({ scale, rotation: 0 });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(viewport.width * dpr));
    canvas.height = Math.max(1, Math.round(viewport.height * dpr));
    await proxy.render({
      canvas,
      canvasContext: canvas.getContext("2d", { alpha: false }),
      viewport,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
      background: "#ffffff",
    }).promise;
    if (token !== state.token || !page.thumbEl) return;
    page.thumbEl.querySelector(".thumb-skeleton")?.remove();
    page.thumbEl.prepend(canvas);
    page.thumbRendered = true;
  } catch (error) {
    if (error?.name !== "RenderingCancelledException") {
      console.warn(`Thumbnail ${page.num} failed`, error);
    }
  } finally {
    page.thumbRendering = false;
  }
}

function renderVisibleThumbs() {
  const panel = els.thumbs.closest(".panel");
  if (!panel || panel.offsetParent === null) return;
  const top = panel.scrollTop;
  const bottom = top + panel.clientHeight;
  for (const page of state.pages) {
    if (!page.thumbEl) continue;
    const elTop = page.thumbEl.offsetTop;
    if (elTop + page.thumbEl.offsetHeight > top - 320 && elTop < bottom + 320) {
      enqueueThumb(page);
    }
  }
}

function markActiveThumb() {
  if (!state.pages.length) return;
  els.thumbs.querySelector(".thumb.active")?.classList.remove("active");
  els.thumbs.querySelector(".thumb.selected")?.classList.remove("selected");
  const activePage = state.pages[state.currentPage - 1];
  activePage?.thumbEl?.classList.add("active");
  const selectedPage = state.pages[state.selectedPage - 1];
  selectedPage?.thumbEl?.classList.add("selected");
}

function scrollThumbIntoView() {
  const page = state.pages[state.currentPage - 1];
  page?.thumbEl?.scrollIntoView({ block: "nearest" });
}

/* ---------------------------------------------------------------- outline */

async function buildOutline() {
  els.outline.replaceChildren();
  let outline = null;
  try {
    outline = await state.doc.getOutline();
  } catch {
    outline = null;
  }

  if (!outline || !outline.length) {
    const empty = document.createElement("div");
    empty.className = "outline-empty";
    empty.textContent = "This document has no outline.";
    els.outline.append(empty);
    return;
  }

  const fragment = document.createDocumentFragment();

  const buildLevel = (items, depth, container) => {
    for (const item of items) {
      const row = document.createElement("div");
      row.className = "outline-row";

      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "outline-toggle";
      toggle.innerHTML = '<svg class="icon"><use href="#i-chevron-right"></use></svg>';

      const link = document.createElement("button");
      link.type = "button";
      link.className = "outline-link";
      link.textContent = item.title || "(untitled)";
      link.title = item.title || "";
      link.addEventListener("click", async () => {
        const number = await resolveDestination(item.dest);
        if (number) goToPage(number);
      });

      row.append(toggle, link);
      container.append(row);

      if (item.items?.length) {
        const children = document.createElement("div");
        children.className = "outline-children";
        children.hidden = true;
        toggle.addEventListener("click", () => {
          children.hidden = !children.hidden;
          toggle.classList.toggle("open", !children.hidden);
        });
        buildLevel(item.items, depth + 1, children);
        container.append(children);
      } else {
        toggle.classList.add("blank");
      }
    }
  };

  buildLevel(outline, 0, fragment);
  els.outline.append(fragment);
}

/* ----------------------------------------------------------------- search */

const findHighlight = new Highlight();
const findCurrentHighlight = new Highlight();
if (CSS.highlights) {
  CSS.highlights.set("spv-find", findHighlight);
  CSS.highlights.set("spv-find-current", findCurrentHighlight);
}

function normalizeQuery(value) {
  return String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
}

function normalizeWithMap(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let text = "";
  const map = [];
  let previousWasSpace = true;
  let node;

  while ((node = walker.nextNode())) {
    const value = node.nodeValue || "";
    for (let i = 0; i < value.length; i++) {
      const char = value[i];
      if (/\s/.test(char)) {
        if (!previousWasSpace) {
          text += " ";
          map.push({ node, offset: i });
          previousWasSpace = true;
        }
      } else {
        const lower = char.toLowerCase();
        for (let k = 0; k < lower.length; k++) {
          text += lower[k];
          map.push({ node, offset: i });
        }
        previousWasSpace = false;
      }
    }
  }

  return { text, map };
}

function findRangesIn(root, query) {
  const { text, map } = normalizeWithMap(root);
  if (!text || !query) return [];
  const ranges = [];
  let index = 0;
  while ((index = text.indexOf(query, index)) !== -1) {
    const start = map[index];
    const end = map[index + query.length - 1];
    if (start && end) {
      try {
        const range = document.createRange();
        range.setStart(start.node, start.offset);
        range.setEnd(end.node, end.offset + 1);
        ranges.push(range);
      } catch {
        /* offsets no longer valid */
      }
    }
    index += Math.max(1, query.length);
  }
  return ranges;
}

function makeSnippet(raw, offset, length) {
  const radius = 38;
  const start = Math.max(0, offset - radius);
  const end = Math.min(raw.length, offset + length + radius);
  return {
    pre: (start > 0 ? "…" : "") + raw.slice(start, offset),
    hit: raw.slice(offset, offset + length),
    post: raw.slice(offset + length, end) + (end < raw.length ? "…" : ""),
  };
}

async function getPagePlainText(page) {
  if (!page.plainTextPromise) {
    page.plainTextPromise = getTextContent(page).then((textContent) => {
      const raw = textContent.items
        .map((item) => item.str)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      return { raw, lower: raw.toLowerCase() };
    });
  }
  return page.plainTextPromise;
}

async function runSearch(rawQuery) {
  const query = normalizeQuery(rawQuery);
  state.query = query;
  const token = ++state.searchToken;

  state.matches = [];
  state.matchIndex = -1;
  state.currentRange = null;
  findHighlight.clear();
  findCurrentHighlight.clear();

  if (!query) {
    updateFindUI();
    renderResults();
    els.resultsTab.hidden = true;
    return;
  }

  els.resultsTab.hidden = false;
  els.findCount.textContent = "…";
  els.results.replaceChildren();
  setTab("results");

  for (let num = 1; num <= state.numPages; num++) {
    if (token !== state.searchToken) return;
    const page = state.pages[num - 1];
    let plain;
    try {
      plain = await getPagePlainText(page);
    } catch {
      continue;
    }
    let index = 0;
    let onPage = 0;
    while ((index = plain.lower.indexOf(query, index)) !== -1) {
      state.matches.push({
        page: num,
        indexOnPage: onPage,
        snippet: makeSnippet(plain.raw, index, query.length),
      });
      onPage++;
      index += query.length;
    }
    if (num % 25 === 0) {
      if (token !== state.searchToken) return;
      els.findCount.textContent = `… ${state.matches.length}`;
      await tick();
    }
  }

  if (token !== state.searchToken) return;

  els.resultsCount.textContent = String(state.matches.length);
  renderResults();
  updateFindUI();

  if (state.matches.length) {
    await goToMatch(0);
  } else {
    showToast(`No matches for “${rawQuery.trim()}”`);
  }
}

function renderResults() {
  els.results.replaceChildren();
  els.resultsCount.textContent = String(state.matches.length);
  els.resultsTab.hidden = state.matches.length === 0;

  if (!state.matches.length) {
    if (state.query) {
      const empty = document.createElement("div");
      empty.className = "results-empty";
      empty.textContent = "No matches in this document.";
      els.results.append(empty);
    }
    return;
  }

  const fragment = document.createDocumentFragment();
  state.matches.slice(0, 400).forEach((match, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "result";
    button.dataset.index = String(index);

    const pageBadge = document.createElement("span");
    pageBadge.className = "result-page";
    pageBadge.textContent = String(match.page);

    const snippet = document.createElement("span");
    snippet.className = "result-snippet";
    const { pre, hit, post } = match.snippet;
    const mark = document.createElement("mark");
    mark.textContent = hit;
    snippet.append(document.createTextNode(pre), mark, document.createTextNode(post));

    button.append(pageBadge, snippet);
    button.addEventListener("click", () => goToMatch(index));
    fragment.append(button);
  });

  if (state.matches.length > 400) {
    const more = document.createElement("div");
    more.className = "results-empty";
    more.textContent = `Showing the first 400 of ${state.matches.length} matches.`;
    fragment.append(more);
  }

  els.results.append(fragment);
  markActiveResult();
}

function markActiveResult() {
  const current = els.results.querySelector(".result.active");
  current?.classList.remove("active");
  if (state.matchIndex < 0) return;
  const row = els.results.querySelector(
    `.result[data-index="${state.matchIndex}"]`,
  );
  row?.classList.add("active");
  row?.scrollIntoView({ block: "nearest" });
}

function updateFindUI() {
  if (!state.matches.length) {
    els.findCount.textContent = "0/0";
  } else {
    els.findCount.textContent = `${state.matchIndex + 1}/${state.matches.length}`;
  }
  $("findPrev").disabled = !state.matches.length;
  $("findNext").disabled = !state.matches.length;
}

async function goToMatch(index) {
  if (!state.matches.length) return;
  const length = state.matches.length;
  state.matchIndex = ((index % length) + length) % length;
  const match = state.matches[state.matchIndex];
  updateFindUI();
  markActiveResult();

  goToPage(match.page, { smooth: false });
  await ensurePageRendered(match.page);
  applyFindHighlights();

  const range = state.currentRange;
  if (range) {
    const rect = range.getBoundingClientRect();
    if (rect.height > 0) {
      const scrollerRect = els.scroller.getBoundingClientRect();
      const target =
        els.scroller.scrollTop +
        (rect.top - scrollerRect.top) -
        els.scroller.clientHeight * 0.34;
      els.scroller.scrollTo({ top: Math.max(0, target), behavior: "smooth" });
    }
  }
}

function ensurePageRendered(num) {
  const page = state.pages[num - 1];
  if (!page) return Promise.resolve();
  if (page.rendered && page.renderedScale === state.scale) return Promise.resolve();
  enqueueRender(page, true);
  return new Promise((resolve) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (page.rendered || Date.now() - started > 5000) {
        clearInterval(timer);
        resolve();
      }
    }, 40);
  });
}

let highlightFrame = 0;
function scheduleHighlights() {
  if (highlightFrame) return;
  highlightFrame = requestAnimationFrame(() => {
    highlightFrame = 0;
    applyFindHighlights();
  });
}

function applyFindHighlights() {
  findHighlight.clear();
  findCurrentHighlight.clear();
  state.currentRange = null;
  if (!state.query) return;

  const current = state.matches[state.matchIndex];
  for (const page of state.pages) {
    if (!page.rendered || !page.textLayerEl.childElementCount) continue;
    const ranges = findRangesIn(page.textLayerEl, state.query);
    page.domRanges = ranges;
    for (const range of ranges) findHighlight.add(range);
    if (current && current.page === page.num && ranges.length) {
      const range = ranges[Math.min(current.indexOnPage, ranges.length - 1)];
      state.currentRange = range;
      findCurrentHighlight.add(range);
    }
  }
}

function openFind() {
  els.findbar.hidden = false;
  els.findInput.focus();
  els.findInput.select();
}

function closeFind() {
  els.findbar.hidden = true;
  els.findInput.value = "";
  state.query = "";
  state.searchToken++;
  state.matches = [];
  state.matchIndex = -1;
  state.currentRange = null;
  findHighlight.clear();
  findCurrentHighlight.clear();
  els.resultsTab.hidden = true;
  els.results.replaceChildren();
  updateFindUI();
}

/* ------------------------------------------------------------------- open */

function resetViewer() {
  state.token++;
  try {
    state.doc?.destroy();
  } catch {
    /* ignore */
  }
  state.doc = null;
  state.numPages = 0;
  state.pages = [];
  state.dims = [];
  state.pageOrder = [];
  state.undoStack = [];
  state.redoStack = [];
  state.selectedPage = 1;
  state.sourceBytes = null;
  state.matches = [];
  state.matchIndex = -1;
  state.query = "";
  state.searchToken++;
  state.currentPage = 1;
  state.rotation = 0;
  state.currentRange = null;
  updateEditUI();
  findHighlight.clear();
  findCurrentHighlight.clear();
  renderQueue.length = 0;
  thumbQueue.length = 0;

  els.pages.replaceChildren();
  els.thumbs.replaceChildren();
  els.outline.replaceChildren();
  els.results.replaceChildren();
  els.resultsTab.hidden = true;
  els.findbar.hidden = true;
  els.error.hidden = true;
  els.empty.hidden = true;
  els.loading.hidden = true;
  els.progress.hidden = true;
  els.drop.hidden = true;
  document.body.classList.remove("has-doc");
}

async function openUrl(url, { history = false } = {}) {
  if (!url) return;
  if (!/^(https?|file):/i.test(url)) {
    showToast("Only http, https and file URLs can be opened.");
    return;
  }
  if (history && location.hash.slice(1) !== url) {
    location.hash = url;
    return;
  }
  try {
    sessionStorage.removeItem("spv:sessionFileId");
  } catch {
    /* ignore */
  }
  await openSource(
    { url },
    {
      url,
      file: null,
      name: nameFromUrl(url),
      size: 0,
      sub: hostFromUrl(url),
      key: `url:${url}`,
    },
  );
}

async function openFile(file, { persistSession = true } = {}) {
  if (!file) return;
  if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") {
    showToast("That file doesn't look like a PDF.");
    return;
  }
  let data;
  try {
    data = await file.arrayBuffer();
  } catch {
    showToast("Couldn't read that file.");
    return;
  }
  if (persistSession) {
    try {
      let sid = sessionStorage.getItem("spv:sessionFileId");
      if (!sid) {
        sid = typeof crypto?.randomUUID === "function"
          ? crypto.randomUUID()
          : `tab-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        sessionStorage.setItem("spv:sessionFileId", sid);
      }
      await saveSessionFile(sid, {
        name: file.name,
        size: file.size,
        lastModified: file.lastModified,
        bytes: new Uint8Array(data.slice(0)),
      });
    } catch {
      /* ignore session persistence errors */
    }
  }
  if (location.hash) {
    history.replaceState(null, "", location.pathname + location.search);
  }
  await openSource(
    { data },
    {
      url: null,
      file,
      name: file.name,
      size: file.size,
      sub: `${fmtBytes(file.size)} · local file`,
      key: `file:${file.name}:${file.size}:${file.lastModified}`,
    },
  );
}

async function openSource(source, meta) {
  resetViewer();
  const token = state.token;

  state.url = meta.url || null;
  state.file = meta.file || null;
  state.fileName = meta.name || "document.pdf";
  state.fileSize = meta.size || 0;
  state.docKey = meta.key || "";

  els.docTitle.textContent = state.fileName;
  els.docSub.textContent = meta.sub || "";
  els.loading.hidden = false;
  els.loadingText.textContent = "Opening document…";
  els.loadingSub.textContent = state.fileName;
  els.progress.hidden = false;
  setProgress(0.06);
  updateFindUI();
  els.pageCount.textContent = "0";
  els.pageInput.value = "1";

  let task;
  try {
    task = pdfjsLib.getDocument({
      ...source,
      ...ASSET_URLS,
      cMapPacked: true,
      isEvalSupported: false,
      useSystemFonts: true,
      enableXfa: true,
    });
  } catch (error) {
    showError(error, meta);
    return;
  }

  task.onProgress = ({ loaded, total }) => {
    if (token !== state.token) return;
    if (total) {
      const fraction = clamp(loaded / total, 0.06, 0.9);
      setProgress(fraction);
      els.loadingText.textContent = `Downloading… ${Math.round(fraction * 100)}%`;
    }
  };

  task.onPassword = (updatePassword, reason) => {
    promptPassword(reason, updatePassword);
  };

  try {
    const doc = await task.promise;
    if (token !== state.token) {
      doc.destroy();
      return;
    }
    await setupDocument(doc, token, meta);
  } catch (error) {
    if (token !== state.token) return;
    showError(error, meta);
  }
}

async function setupDocument(doc, token, meta) {
  state.doc = doc;
  state.numPages = doc.numPages;

  let title = meta.name || "document.pdf";
  try {
    const metadata = await doc.getMetadata();
    const infoTitle = metadata?.info?.Title;
    if (infoTitle && String(infoTitle).trim()) title = String(infoTitle).trim();
  } catch {
    /* no metadata */
  }

  els.loadingText.textContent = "Preparing pages…";
  els.loadingSub.textContent = `${doc.numPages} pages`;

  const dims = [];
  for (let num = 1; num <= doc.numPages; num++) {
    const proxy = await doc.getPage(num);
    const viewport = proxy.getViewport({ scale: 1, rotation: 0 });
    dims.push({ w: viewport.width, h: viewport.height });
    if (num % 20 === 0) {
      if (token !== state.token) return;
      els.loadingSub.textContent = `Page ${num} of ${doc.numPages}`;
      setProgress(0.9 + (num / doc.numPages) * 0.08);
      await tick();
    }
  }

  if (token !== state.token) return;
  state.dims = dims;
  state.pageOrder = Array.from({ length: doc.numPages }, (_, i) => i + 1);
  state.undoStack = [];
  state.redoStack = [];
  state.selectedPage = 1;
  state.sourceBytes = null;
  state.fileName = title;
  state.rotation = 0;
  state.currentPage = 1;
  state.fit = null;

  els.docTitle.textContent = title;
  els.docSub.textContent =
    meta.sub || `${doc.numPages} pages${state.fileSize ? ` · ${fmtBytes(state.fileSize)}` : ""}`;
  els.pageCount.textContent = String(doc.numPages);
  els.footInfo.textContent = `${doc.numPages} pages${state.fileSize ? ` · ${fmtBytes(state.fileSize)}` : ""}`;

  buildPages();
  buildThumbs();
  await buildOutline();
  if (token !== state.token) return;

  const mode = state.settings.defaultZoom;
  if (mode === "fit-width") {
    state.fit = "width";
    state.zoom = computeFitZoom("width");
  } else if (mode === "fit-page") {
    state.fit = "page";
    state.zoom = computeFitZoom("page");
  } else {
    state.zoom = 100;
    state.fit = null;
  }
  state.scale = (state.zoom / 100) * PDF_TO_CSS;

  layout({ anchor: false });
  if (token !== state.token) return;

  const saved = Number(localStorage.getItem(`spv:pos:${state.docKey}`) || 0);
  if (saved > 1 && saved <= doc.numPages) {
    goToPage(saved, { smooth: false });
  }

  // Show the document once the first page is on screen (or after a short
  // grace period, so a slow page never blocks the whole document).
  await Promise.race([
    ensurePageRendered(state.currentPage),
    new Promise((resolve) => setTimeout(resolve, 2500)),
  ]);
  if (token !== state.token) return;

  document.body.classList.add("has-doc");
  els.loading.hidden = true;
  els.progress.hidden = true;
  updatePageUI();
  updateEditUI();
  renderVisiblePages();
}

function buildPages() {
  els.pages.replaceChildren();
  state.pages = [];
  const fragment = document.createDocumentFragment();
  const order = state.pageOrder;
  state.numPages = order.length;

  for (let i = 0; i < order.length; i++) {
    const num = i + 1;
    const entry = order[i];
    const isBlack = typeof entry !== "number" && entry?.type === "black";
    const origNum = isBlack ? null : entry;
    const dims = isBlack ? { w: entry.w || 612, h: entry.h || 792 } : state.dims[origNum - 1];
    const el = document.createElement("div");
    el.className = "page";
    el.dataset.page = String(num);

    const textLayerEl = document.createElement("div");
    textLayerEl.className = "textLayer";
    const linkLayerEl = document.createElement("div");
    linkLayerEl.className = "linkLayer";
    el.append(textLayerEl, linkLayerEl);

    const page = {
      num,
      origNum,
      isBlack,
      el,
      baseW: dims.w,
      baseH: dims.h,
      canvas: null,
      textLayerEl,
      linkLayerEl,
      rendered: false,
      rendering: false,
      queued: false,
      renderedScale: 0,
      renderedRotation: -1,
      renderTask: null,
      textContentPromise: null,
      plainTextPromise: null,
      domRanges: null,
      renderId: 0,
      errorCount: 0,
      thumbEl: null,
      thumbRendered: false,
      thumbRendering: false,
      thumbQueued: false,
    };

    el.__page = page;
    el.addEventListener("click", () => selectPage(page.num));
    state.pages.push(page);
    fragment.append(el);
    pageObserver.observe(el);
  }

  els.pages.append(fragment);
}

/* --------------------------------------------------------------- documents */

function showEmpty() {
  resetViewer();
  els.docTitle.textContent = "Super PDF Viewer";
  els.docSub.textContent = "Open a PDF to get started";
  els.footInfo.textContent = "No document";
  els.pageCount.textContent = "0";
  els.empty.hidden = false;
  els.error.hidden = true;
  els.loading.hidden = true;
}

function describeError(error) {
  const name = error?.name || "";
  if (name === "PasswordException") {
    return "The password was cancelled or incorrect.";
  }
  if (name === "InvalidPDFException") {
    return "This file isn't a valid PDF, or it is corrupted.";
  }
  if (name === "MissingPDFException") {
    return "The PDF could not be found (404).";
  }
  if (name === "UnexpectedResponseException") {
    return `The server returned HTTP ${error.status ?? "error"}.`;
  }
  if (/fetch|network|cors/i.test(error?.message || "")) {
    return "The document couldn't be downloaded. The site may block extensions, need a login, or require CORS access.";
  }
  return error?.message || "Unknown error.";
}

function showError(error, meta) {
  const isFile = Boolean(meta?.url?.startsWith("file:"));
  els.errorMsg.textContent = describeError(error);
  els.errorHint.hidden = !isFile;
  els.errorRetry.hidden = !(meta?.url || meta?.file);
  els.errorSettings.hidden = !isFile;
  els.loading.hidden = true;
  els.progress.hidden = true;
  els.empty.hidden = true;
  els.error.hidden = false;
  document.body.classList.remove("has-doc");
  els.errorRetry.onclick = () => {
    if (meta.url) openUrl(meta.url);
    else if (meta.file) openFile(meta.file);
  };
}

function promptPassword(reason, updatePassword) {
  els.passwordMsg.textContent =
    reason === 2
      ? "That password didn't work. Try again."
      : "This document is protected. Enter the password to open it.";
  els.passwordInput.value = "";
  els.passwordDialog.showModal();
  els.passwordInput.focus();

  const cleanup = () => {
    els.passwordForm.onsubmit = null;
    $("passwordCancel").onclick = null;
    els.passwordDialog.close();
  };

  els.passwordForm.onsubmit = (event) => {
    event.preventDefault();
    const value = els.passwordInput.value;
    cleanup();
    updatePassword(value);
  };

  $("passwordCancel").onclick = () => {
    cleanup();
    updatePassword(null);
  };
}

/* ------------------------------------------------------------------- zoom */

async function downloadDocument() {
  if (!state.doc) return;
  const baseName = state.fileName.replace(/\.pdf$/i, "");
  if (isDocEdited()) {
    try {
      const bytes = await getActivePdfBytes();
      const saved = await triggerPdfDownload(bytes, `${baseName}-edited.pdf`);
      if (saved) showToast("Downloaded edited PDF");
    } catch (error) {
      showToast(error?.message || "Could not build edited PDF.");
    }
    return;
  }
  if (state.file) {
    const url = URL.createObjectURL(state.file);
    const filename = (state.fileName.endsWith(".pdf") ? state.fileName : `${state.fileName}.pdf`)
      .replace(/[<>:"/\\|?*]+/g, "_");
    try {
      await chrome.downloads.download({ url, filename, saveAs: true });
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (error) {
      URL.revokeObjectURL(url);
      if (!/cancel/i.test(error?.message || "")) {
        const link = document.createElement("a");
        link.href = URL.createObjectURL(state.file);
        link.download = filename;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 15000);
      }
    }
    return;
  }
  if (state.url) {
    chrome.downloads
      .download({
        url: state.url,
        filename: state.fileName.endsWith(".pdf")
          ? state.fileName
          : `${state.fileName}.pdf`,
        saveAs: true,
      })
      .catch(() => window.open(state.url, "_blank"));
  }
}

async function printDocument() {
  if (!state.doc) return;
  const token = state.token;
  const wasHidden = els.loading.hidden;
  els.loading.hidden = false;
  els.loadingText.textContent = "Preparing to print…";
  els.loadingSub.textContent = "Rendering every page";
  try {
    for (const page of state.pages) {
      if (token !== state.token) return;
      await ensurePageRendered(page.num);
    }
    els.loading.hidden = wasHidden;
    window.print();
  } finally {
    els.loading.hidden = wasHidden;
  }
}

/* ---------------------------------------------------------- edit & merge */

function isDocEdited() {
  if (!state.doc) return false;
  if (state.pageOrder.length !== state.doc.numPages) return true;
  return state.pageOrder.some((v, i) => v !== i + 1);
}

async function getSourceBytes() {
  if (state.sourceBytes) return state.sourceBytes;
  if (!state.doc) throw new Error("No document loaded.");
  const data = await state.doc.getData();
  state.sourceBytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  return state.sourceBytes;
}

async function getActivePdfBytes() {
  const raw = await getSourceBytes();
  if (!isDocEdited()) return raw;
  return buildEditedPdfBytes(raw, state.pageOrder);
}

function selectPage(num) {
  if (!state.pages.length) return;
  state.selectedPage = clamp(num, 1, state.pages.length);
  markActiveThumb();
  updateEditUI();
}

function clonePageOrder(order) {
  return order.map((entry) => (typeof entry === "number" ? entry : { ...entry }));
}

function updateEditUI() {
  const hasDoc = Boolean(state.doc);
  els.btnUndo.disabled = !hasDoc || state.undoStack.length === 0;
  els.btnRedo.disabled = !hasDoc || state.redoStack.length === 0;
  els.btnDeletePage.disabled = !hasDoc || state.pageOrder.length <= 1;
  els.btnAddBlackPage.disabled = !hasDoc;
  els.btnSaveToMerge.disabled = !hasDoc;
  els.btnMergeAddDoc.disabled = !hasDoc;
  els.btnMergeAddPage.disabled = !hasDoc;
  els.btnDownload.title = isDocEdited() ? "Download edited PDF" : "Download";
}

function rebuildActivePages() {
  renderQueue.length = 0;
  thumbQueue.length = 0;
  for (const page of state.pages) {
    try {
      page.renderTask?.cancel();
    } catch {
      /* ignore */
    }
  }
  state.currentPage = clamp(state.selectedPage, 1, state.pageOrder.length);
  state.selectedPage = state.currentPage;

  buildPages();
  buildThumbs();

  els.pageCount.textContent = String(state.numPages);
  els.footInfo.textContent = `${state.numPages} page${state.numPages === 1 ? "" : "s"}${isDocEdited() ? " (edited)" : ""}`;
  els.docSub.textContent = `${state.numPages} page${state.numPages === 1 ? "" : "s"}${isDocEdited() ? " · edited" : ""}`;

  if (state.fit) {
    state.zoom = computeFitZoom(state.fit, state.currentPage);
    state.scale = (state.zoom / 100) * PDF_TO_CSS;
  }
  layout({ anchor: false });
  goToPage(state.currentPage, { smooth: false });
  renderVisiblePages();
  renderVisibleThumbs();
  updatePageUI();
  updateEditUI();
}

function deletePageAt(targetNum = state.selectedPage) {
  if (!state.doc) return;
  if (state.pageOrder.length <= 1) {
    showToast("Cannot delete the last remaining page.");
    return;
  }
  const idx = clamp(targetNum, 1, state.pageOrder.length) - 1;
  state.undoStack.push({
    pageOrder: clonePageOrder(state.pageOrder),
    selectedPage: state.selectedPage,
  });
  state.redoStack = [];
  state.pageOrder.splice(idx, 1);
  state.selectedPage = clamp(idx + 1, 1, state.pageOrder.length);
  rebuildActivePages();
  showToast(`Deleted page ${idx + 1} (Ctrl+Z to undo)`);
}

function insertBlackPageBelow(targetNum = state.selectedPage) {
  if (!state.doc) return;
  const idx = clamp(targetNum, 1, state.pageOrder.length) - 1;
  const refPage = state.pages[idx];
  const w = refPage?.baseW || 612;
  const h = refPage?.baseH || 792;
  state.undoStack.push({
    pageOrder: clonePageOrder(state.pageOrder),
    selectedPage: state.selectedPage,
  });
  state.redoStack = [];
  state.pageOrder.splice(idx + 1, 0, { type: "black", w, h });
  state.selectedPage = idx + 2;
  rebuildActivePages();
  showToast(`Inserted black page below page ${idx + 1} (Ctrl+Z to undo)`);
}

function undoEdit() {
  if (!state.doc || !state.undoStack.length) return;
  state.redoStack.push({
    pageOrder: clonePageOrder(state.pageOrder),
    selectedPage: state.selectedPage,
  });
  const snap = state.undoStack.pop();
  state.pageOrder = snap.pageOrder;
  state.selectedPage = snap.selectedPage;
  rebuildActivePages();
  showToast("Undid page change");
}

function redoEdit() {
  if (!state.doc || !state.redoStack.length) return;
  state.undoStack.push({
    pageOrder: clonePageOrder(state.pageOrder),
    selectedPage: state.selectedPage,
  });
  const snap = state.redoStack.pop();
  state.pageOrder = snap.pageOrder;
  state.selectedPage = snap.selectedPage;
  rebuildActivePages();
  showToast("Redid page change");
}

async function refreshMergeList() {
  try {
    const [items, counts] = await Promise.all([
      getMergeItems(state.mergeSlot),
      getMergeCounts(),
    ]);
    state.mergeItems = items;
    state.mergeCounts = counts;
  } catch (error) {
    console.warn("Could not load merge queue", error);
    state.mergeItems = [];
    state.mergeCounts = { 1: 0, 2: 0, 3: 0, total: 0 };
  }
  renderMergeList();
}

function setMergeSlot(slot) {
  const next = slot === 2 || slot === 3 ? slot : 1;
  if (next === state.mergeSlot) return;
  state.mergeSlot = next;
  localStorage.setItem("spv:merge-slot", String(next));
  refreshMergeList();
}

function getMergeSlotName(slot = state.mergeSlot) {
  return state.mergeNames?.[slot] || `PDF ${slot}`;
}

function setMergeSlotName(slot, rawName) {
  const cleaned = String(rawName || "").trim() || `PDF ${slot}`;
  state.mergeNames[slot] = cleaned;
  try {
    localStorage.setItem("spv:merge-names", JSON.stringify(state.mergeNames));
  } catch {
    /* ignore */
  }
  updateMergeSlotUI();
  updateSidebarFoot();
  const emptyEl = els.mergeList.querySelector(".merge-empty");
  if (emptyEl) {
    emptyEl.textContent = `"${cleaned}" is empty. Save the current PDF, add a single page, or pick files to merge.`;
  }
}

function updateSidebarFoot() {
  const inMerge = state.activeTab === "merge";
  els.footInfo.hidden = inMerge;
  els.footSlotBtn.hidden = !inMerge;
  if (!inMerge) {
    els.footSlotInput.hidden = true;
    return;
  }
  if (els.footSlotInput.hidden) {
    els.footSlotBtn.textContent = getMergeSlotName();
  }
}

function updateMergeSlotUI() {
  if (!els.mergeSlots) return;
  els.mergeSlots.querySelectorAll(".merge-slot").forEach((btn) => {
    const slot = Number(btn.dataset.slot);
    btn.classList.toggle("active", slot === state.mergeSlot);
    const label = btn.querySelector("span");
    if (label) label.textContent = getMergeSlotName(slot);
    const badge = btn.querySelector("em");
    if (badge) {
      const count = state.mergeCounts?.[slot] || 0;
      badge.textContent = String(count);
      badge.hidden = count === 0;
    }
  });
  els.btnMergeDownload.textContent = `Download ${getMergeSlotName()}`;
  updateSidebarFoot();
}

const mergeThumbCache = new Map();

async function renderMergeItemThumb(item, thumbEl) {
  const cached = mergeThumbCache.get(item.id);
  if (cached) {
    const img = document.createElement("img");
    img.src = cached;
    img.alt = "";
    thumbEl.querySelector(".thumb-skeleton")?.remove();
    thumbEl.prepend(img);
    return;
  }

  let doc = null;
  try {
    const bytes = item.bytes instanceof Uint8Array ? item.bytes.slice(0) : new Uint8Array(item.bytes);
    doc = await pdfjsLib.getDocument({
      data: bytes,
      ...ASSET_URLS,
      cMapPacked: true,
      isEvalSupported: false,
      useSystemFonts: true,
    }).promise;
    const proxy = await doc.getPage(1);
    const base = proxy.getViewport({ scale: 1, rotation: 0 });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const scale = (180 * dpr) / base.width;
    const viewport = proxy.getViewport({ scale, rotation: 0 });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    await proxy.render({
      canvas,
      canvasContext: canvas.getContext("2d", { alpha: false }),
      viewport,
      background: "#ffffff",
    }).promise;
    const dataUrl = canvas.toDataURL("image/png");
    mergeThumbCache.set(item.id, dataUrl);
    if (!thumbEl.isConnected) return;
    const img = document.createElement("img");
    img.src = dataUrl;
    img.alt = "";
    thumbEl.querySelector(".thumb-skeleton")?.remove();
    thumbEl.prepend(img);
  } catch {
    /* keep skeleton on failure */
  } finally {
    try {
      doc?.destroy();
    } catch {
      /* ignore */
    }
  }
}

function renderMergeList() {
  const items = state.mergeItems;
  const activeIds = new Set(items.map((x) => x.id));
  for (const key of mergeThumbCache.keys()) {
    if (!activeIds.has(key)) mergeThumbCache.delete(key);
  }

  els.mergeCount.textContent = String(state.mergeCounts.total);
  els.mergeCount.hidden = state.mergeCounts.total === 0;
  els.btnMergeClear.disabled = items.length === 0;
  els.btnMergeDownload.disabled = items.length === 0;
  updateMergeSlotUI();

  els.mergeList.replaceChildren();
  if (!items.length) {
    const empty = document.createElement("div");
    empty.className = "merge-empty";
    empty.textContent = `"${getMergeSlotName()}" is empty. Save the current PDF, add a single page, or pick files to merge.`;
    els.mergeList.append(empty);
    return;
  }

  let dragSourceId = null;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const card = document.createElement("div");
    card.className = "thumb merge-thumb-card";
    card.draggable = true;
    card.dataset.id = item.id;
    card.title = `${item.name} (${item.pageCount}p) — drag to reorder`;

    const skeleton = document.createElement("div");
    skeleton.className = "thumb-skeleton";

    const number = document.createElement("span");
    number.className = "thumb-num";
    number.textContent = item.pageCount > 1 ? `${i + 1} · ${item.pageCount}p` : String(i + 1);

    const del = document.createElement("span");
    del.className = "thumb-delete";
    del.title = "Remove from Merge";
    del.setAttribute("role", "button");
    del.setAttribute("aria-label", `Remove ${item.name}`);
    del.innerHTML = '<svg class="icon"><use href="#i-trash"></use></svg>';
    del.addEventListener("click", async (event) => {
      event.stopPropagation();
      await removeMergeItem(item.id);
      await refreshMergeList();
    });

    card.append(skeleton, number, del);
    renderMergeItemThumb(item, card);

    card.addEventListener("dragstart", (event) => {
      dragSourceId = item.id;
      card.classList.add("dragging");
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", item.id);
    });
    card.addEventListener("dragend", () => {
      dragSourceId = null;
      card.classList.remove("dragging");
      els.mergeList.querySelectorAll(".drag-over").forEach((el) => el.classList.remove("drag-over"));
    });
    card.addEventListener("dragover", (event) => {
      if (!dragSourceId || dragSourceId === item.id) return;
      event.preventDefault();
      card.classList.add("drag-over");
    });
    card.addEventListener("dragleave", () => {
      card.classList.remove("drag-over");
    });
    card.addEventListener("drop", async (event) => {
      event.preventDefault();
      card.classList.remove("drag-over");
      if (!dragSourceId || dragSourceId === item.id) return;
      const ids = state.mergeItems.map((x) => x.id);
      const from = ids.indexOf(dragSourceId);
      const to = ids.indexOf(item.id);
      if (from === -1 || to === -1) return;
      ids.splice(from, 1);
      ids.splice(to, 0, dragSourceId);
      await reorderMergeItems(ids);
      await refreshMergeList();
    });

    els.mergeList.append(card);
  }
}

async function moveMergeItem(id, delta) {
  const ids = state.mergeItems.map((x) => x.id);
  const idx = ids.indexOf(id);
  const next = idx + delta;
  if (idx === -1 || next < 0 || next >= ids.length) return;
  [ids[idx], ids[next]] = [ids[next], ids[idx]];
  await reorderMergeItems(ids);
  await refreshMergeList();
}

async function saveCurrentToMerge() {
  if (!state.doc) return;
  try {
    const bytes = await getActivePdfBytes();
    const baseName = state.fileName.replace(/\.pdf$/i, "");
    const label = isDocEdited() ? `${baseName} (edited).pdf` : `${baseName}.pdf`;
    await addMergeItem({ name: label, bytes, pageCount: state.pageOrder.length, slot: state.mergeSlot });
    await refreshMergeList();
    setTab("merge");
    if (!state.sidebarOpen) $("btnSidebar").click();
    showToast(`Saved "${label}" to ${getMergeSlotName()}`);
  } catch (error) {
    showToast(error?.message || "Could not save PDF to Merge.");
  }
}

async function addCurrentPageToMerge() {
  if (!state.doc) return;
  try {
    const entry = state.pageOrder[state.selectedPage - 1];
    let bytes;
    if (typeof entry === "number") {
      const raw = await getSourceBytes();
      bytes = await extractSinglePageBytes(raw, entry);
    } else {
      bytes = await createBlackPageBytes(entry?.w || 612, entry?.h || 792);
    }
    const baseName = state.fileName.replace(/\.pdf$/i, "");
    const label = `${baseName} (p. ${state.selectedPage}).pdf`;
    await addMergeItem({ name: label, bytes, pageCount: 1, slot: state.mergeSlot });
    await refreshMergeList();
    setTab("merge");
    if (!state.sidebarOpen) $("btnSidebar").click();
    showToast(`Added page ${state.selectedPage} to ${getMergeSlotName()}`);
  } catch (error) {
    showToast(error?.message || "Could not add page to Merge.");
  }
}

async function addFilesToMerge(fileList) {
  const files = [...fileList].filter(
    (f) => /\.pdf$/i.test(f.name) || f.type === "application/pdf",
  );
  if (!files.length) return;
  for (const file of files) {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const pageCount = await getPdfPageCount(bytes);
      await addMergeItem({ name: file.name, bytes, pageCount, slot: state.mergeSlot });
    } catch {
      showToast(`Skipped "${file.name}" (invalid PDF).`);
    }
  }
  await refreshMergeList();
  setTab("merge");
}

async function downloadMergedPdf() {
  if (!state.mergeItems.length) return;
  const slot = state.mergeSlot;
  const slotName = getMergeSlotName(slot);
  try {
    const merged = await mergePdfItems(state.mergeItems);
    const defaultName = `${slotName}.pdf`;
    const saved = await triggerPdfDownload(merged, defaultName);
    if (saved) {
      await clearMergeItems(slot);
      setMergeSlotName(slot, `PDF ${slot}`);
      await refreshMergeList();
      showToast(`Downloaded "${defaultName}" and cleared ${slotName}`);
    }
  } catch (error) {
    showToast(error?.message || "Could not merge PDFs.");
  }
}

/* -------------------------------------------------------------------- wire */

function wireUI() {
  $("btnSidebar").addEventListener("click", () => {
    state.sidebarOpen = !state.sidebarOpen;
    document.body.classList.toggle("sidebar-collapsed", !state.sidebarOpen);
    localStorage.setItem("spv:sidebar", state.sidebarOpen ? "1" : "0");
    if (state.sidebarOpen) renderVisibleThumbs();
  });

  const resizer = $("sidebarResizer");
  const defaultSidebarW = parseInt(
    getComputedStyle(document.documentElement).getPropertyValue("--sidebar-w"),
    10,
  ) || 264;
  const maxSidebarW = () => Math.max(defaultSidebarW, Math.min(720, Math.floor(window.innerWidth * 0.6)));
  const savedW = Number(localStorage.getItem("spv:sidebar-w") || 0);
  if (savedW >= defaultSidebarW) {
    document.documentElement.style.setProperty("--sidebar-w", `${Math.min(savedW, maxSidebarW())}px`);
  }
  if (resizer) {
    let startX = 0;
    let startW = defaultSidebarW;
    resizer.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || !state.sidebarOpen) return;
      event.preventDefault();
      resizer.setPointerCapture(event.pointerId);
      startX = event.clientX;
      startW = els.sidebar.getBoundingClientRect().width;
      document.body.classList.add("resizing-sidebar");
    });
    resizer.addEventListener("pointermove", (event) => {
      if (!document.body.classList.contains("resizing-sidebar")) return;
      const next = clamp(Math.round(startW + (event.clientX - startX)), defaultSidebarW, maxSidebarW());
      document.documentElement.style.setProperty("--sidebar-w", `${next}px`);
    });
    const endResize = (event) => {
      if (!document.body.classList.contains("resizing-sidebar")) return;
      document.body.classList.remove("resizing-sidebar");
      try {
        resizer.releasePointerCapture(event.pointerId);
      } catch {
        /* ignore */
      }
      const w = Math.round(els.sidebar.getBoundingClientRect().width);
      localStorage.setItem("spv:sidebar-w", String(w));
      if (state.fit) {
        const next = computeFitZoom(state.fit);
        if (Math.abs(next - state.zoom) > 0.5) setZoom(next, { fit: state.fit });
      }
    };
    resizer.addEventListener("pointerup", endResize);
    resizer.addEventListener("pointercancel", endResize);
  }

  $("btnTheme").addEventListener("click", toggleTheme);
  $("btnOpen").addEventListener("click", () => els.fileInput.click());
  $("emptyOpen").addEventListener("click", () => els.fileInput.click());
  $("errorOpen").addEventListener("click", () => els.fileInput.click());
  $("errorSettings").addEventListener("click", () => {
    chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
  });

  els.fileInput.addEventListener("change", () => {
    const file = els.fileInput.files?.[0];
    els.fileInput.value = "";
    if (file) openFile(file);
  });

  $("btnZoomIn").addEventListener("click", () => stepZoom(1));
  $("btnZoomOut").addEventListener("click", () => stepZoom(-1));
  els.zoomLabel.addEventListener("click", () => setZoom(100));
  $("btnFit").addEventListener("click", () => {
    if (state.fit === "width") fitPage();
    else fitWidth();
  });

  $("btnPrevPage").addEventListener("click", () => goToPage(state.currentPage - 1));
  $("btnNextPage").addEventListener("click", () => goToPage(state.currentPage + 1));
  els.pageInput.addEventListener("focus", () => els.pageInput.select());
  els.pageInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      const value = Number(els.pageInput.value);
      if (Number.isFinite(value)) goToPage(value);
      els.pageInput.blur();
    }
  });
  els.pageInput.addEventListener("blur", () => {
    els.pageInput.value = String(state.currentPage);
  });

  $("btnRotate").addEventListener("click", () => {
    state.rotation = (state.rotation + 90) % 360;
    if (state.fit) {
      setZoom(computeFitZoom(state.fit), { fit: state.fit });
    } else {
      layout();
    }
  });

  $("btnFind").addEventListener("click", openFind);
  $("findClose").addEventListener("click", closeFind);
  $("findNext").addEventListener("click", () => goToMatch(state.matchIndex + 1));
  $("findPrev").addEventListener("click", () => goToMatch(state.matchIndex - 1));
  $("findInput").addEventListener("input", debounce((event) => {
    runSearch(event.target.value);
  }, 220));
  $("findInput").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      goToMatch(state.matchIndex + (event.shiftKey ? -1 : 1));
    } else if (event.key === "Escape") {
      event.preventDefault();
      closeFind();
    }
  });

  $("btnDownload").addEventListener("click", downloadDocument);
  $("btnPrint").addEventListener("click", printDocument);
  els.btnUndo.addEventListener("click", undoEdit);
  els.btnRedo.addEventListener("click", redoEdit);
  els.btnDeletePage.addEventListener("click", () => deletePageAt(state.selectedPage));
  els.btnAddBlackPage.addEventListener("click", () => insertBlackPageBelow(state.selectedPage));
  els.btnSaveToMerge.addEventListener("click", saveCurrentToMerge);
  els.btnMergeAddDoc.addEventListener("click", saveCurrentToMerge);
  els.btnMergeAddPage.addEventListener("click", addCurrentPageToMerge);
  els.btnMergeAddFile.addEventListener("click", () => els.mergeFileInput.click());
  els.mergeFileInput.addEventListener("change", () => {
    const files = els.mergeFileInput.files;
    if (files?.length) addFilesToMerge(files);
    els.mergeFileInput.value = "";
  });
  els.mergeSlots?.querySelectorAll(".merge-slot").forEach((btn) => {
    btn.addEventListener("click", () => setMergeSlot(Number(btn.dataset.slot)));
  });
  els.footSlotBtn.addEventListener("click", () => {
    if (state.activeTab !== "merge") return;
    els.footSlotBtn.hidden = true;
    els.footSlotInput.hidden = false;
    els.footSlotInput.value = getMergeSlotName();
    els.footSlotInput.focus();
    els.footSlotInput.select();
  });
  const finishRename = (commit) => {
    if (els.footSlotInput.hidden) return;
    const val = els.footSlotInput.value;
    els.footSlotInput.hidden = true;
    els.footSlotBtn.hidden = state.activeTab !== "merge";
    if (commit) {
      setMergeSlotName(state.mergeSlot, val);
    }
  };
  els.footSlotInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      finishRename(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      finishRename(false);
    }
  });
  els.footSlotInput.addEventListener("blur", () => finishRename(true));
  els.btnMergeClear.addEventListener("click", async () => {
    const slot = state.mergeSlot;
    const slotName = getMergeSlotName(slot);
    await clearMergeItems(slot);
    await refreshMergeList();
    showToast(`Cleared ${slotName}`);
  });
  els.btnMergeDownload.addEventListener("click", downloadMergedPdf);
  window.addEventListener("focus", refreshMergeList);

  document.querySelectorAll(".sidebar-tab").forEach((tab) => {
    tab.addEventListener("click", () => setTab(tab.dataset.tab));
  });

  els.scroller.addEventListener(
    "scroll",
    () => {
      if (scrollFrame) return;
      scrollFrame = requestAnimationFrame(() => {
        scrollFrame = 0;
        onScroll();
      });
    },
    { passive: true },
  );

  els.pages.addEventListener("scroll", () => {}, { passive: true });

  const resize = new ResizeObserver(debounce(() => {
    if (state.fit) {
      const next = computeFitZoom(state.fit);
      if (Math.abs(next - state.zoom) > 0.5) setZoom(next, { fit: state.fit });
      else renderVisiblePages();
    } else {
      renderVisiblePages();
    }
    renderVisibleThumbs();
  }, 120));
  resize.observe(els.scroller);

  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("hashchange", () => {
    const url = location.hash.slice(1);
    if (url) openUrl(url);
  });

  // Drag and drop anywhere.
  let dragDepth = 0;
  window.addEventListener("dragenter", (event) => {
    if (!event.dataTransfer?.types?.includes("Files")) return;
    event.preventDefault();
    dragDepth++;
    els.drop.hidden = false;
  });
  window.addEventListener("dragover", (event) => {
    if (!event.dataTransfer?.types?.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  });
  window.addEventListener("dragleave", (event) => {
    if (!event.dataTransfer?.types?.includes("Files")) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) els.drop.hidden = true;
  });
  window.addEventListener("drop", (event) => {
    event.preventDefault();
    dragDepth = 0;
    els.drop.hidden = true;
    const file = event.dataTransfer?.files?.[0];
    if (file) {
      openFile(file);
      return;
    }
    const text = event.dataTransfer?.getData("text/uri-list") || event.dataTransfer?.getData("text/plain");
    if (text && /^https?:/i.test(text.trim())) openUrl(text.trim().split("\n")[0]);
  });

  window.addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      if (!state.doc || !event.deltaY) return;
      const factor = Math.exp(-event.deltaY * 0.0022);
      setZoom(state.zoom * factor);
    },
    { passive: false },
  );

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    if (changes.theme) {
      state.settings.theme = changes.theme.newValue;
      applyTheme(resolveTheme(changes.theme.newValue));
    }
    if (changes.defaultZoom) {
      state.settings.defaultZoom = changes.defaultZoom.newValue;
    }
  });
}

let scrollFrame = 0;
const savePosition = debounce(() => {
  if (!state.doc || !state.docKey) return;
  try {
    localStorage.setItem(`spv:pos:${state.docKey}`, String(state.currentPage));
  } catch {
    /* storage full / disabled */
  }
}, 400);

function onScroll() {
  if (!state.pages.length) return;
  const marker = els.scroller.scrollTop + els.scroller.clientHeight * 0.3;
  let num = 1;
  for (const page of state.pages) {
    if (pageElementTop(page) <= marker) num = page.num;
    else break;
  }
  if (num !== state.currentPage) {
    state.currentPage = num;
    state.selectedPage = num;
    updatePageUI();
    scrollThumbIntoView();
    if (state.fit === "width") {
      // Keep the fitted width when moving between differently sized pages.
      const next = computeFitZoom(state.fit);
      if (Math.abs(next - state.zoom) > 1) setZoom(next, { fit: state.fit });
    }
    savePosition();
  }
}

function setTab(name) {
  state.activeTab = name;
  document.querySelectorAll(".sidebar-tab").forEach((tab) => {
    tab.classList.toggle("active", tab.dataset.tab === name);
  });
  document.querySelectorAll(".panel").forEach((panel) => {
    panel.classList.toggle("active", panel.id === `panel-${name}`);
  });
  updateSidebarFoot();
  if (name === "thumbs") renderVisibleThumbs();
}

function onKeyDown(event) {
  const target = event.target;
  const typing =
    target instanceof HTMLElement &&
    (target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.isContentEditable);

  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
    event.preventDefault();
    openFind();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "o") {
    event.preventDefault();
    els.fileInput.click();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "b") {
    event.preventDefault();
    $("btnSidebar").click();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "p") {
    event.preventDefault();
    printDocument();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && (event.key === "+" || event.key === "=")) {
    event.preventDefault();
    if (state.doc) stepZoom(1);
    return;
  }
  if ((event.ctrlKey || event.metaKey) && (event.key === "-" || event.key === "_")) {
    event.preventDefault();
    if (state.doc) stepZoom(-1);
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key === "0") {
    event.preventDefault();
    if (state.doc) setZoom(100);
    return;
  }
  if (typing) return;

  if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "z") {
    if (state.doc) {
      event.preventDefault();
      undoEdit();
    }
    return;
  }
  if (
    (event.ctrlKey || event.metaKey) &&
    (event.key.toLowerCase() === "y" || (event.shiftKey && event.key.toLowerCase() === "z"))
  ) {
    if (state.doc) {
      event.preventDefault();
      redoEdit();
    }
    return;
  }
  if (event.key === "Delete" && state.doc) {
    event.preventDefault();
    deletePageAt(state.selectedPage);
    return;
  }

  if (event.key === "Escape") {
    if (!els.findbar.hidden) closeFind();
    return;
  }
  if (event.key === "+" || event.key === "=") {
    event.preventDefault();
    stepZoom(1);
  } else if (event.key === "-" || event.key === "_") {
    event.preventDefault();
    stepZoom(-1);
  } else if (event.key === "0") {
    event.preventDefault();
    setZoom(100);
  } else if (event.key === "Home" && state.doc) {
    event.preventDefault();
    goToPage(1);
  } else if (event.key === "End" && state.doc) {
    event.preventDefault();
    goToPage(state.numPages);
  } else if (event.key === "ArrowLeft" && state.doc && els.findbar.hidden) {
    goToPage(state.currentPage - 1);
  } else if (event.key === "ArrowRight" && state.doc && els.findbar.hidden) {
    goToPage(state.currentPage + 1);
  }
}

/* -------------------------------------------------------------------- init */

async function init() {
  try {
    state.settings = await chrome.storage.sync.get({
      theme: "system",
      defaultZoom: "fit-width",
    });
  } catch {
    /* storage unavailable */
  }

  applyTheme(resolveTheme(state.settings.theme));
  state.sidebarOpen = localStorage.getItem("spv:sidebar") !== "0";
  document.body.classList.toggle("sidebar-collapsed", !state.sidebarOpen);

  wireUI();
  updateFindUI();
  updateEditUI();
  showEmpty();
  refreshMergeList();

  const raw = location.hash.slice(1);
  if (raw) {
    openUrl(raw);
  } else {
    try {
      const sid = sessionStorage.getItem("spv:sessionFileId");
      if (sid) {
        const record = await getSessionFile(sid);
        if (record?.bytes) {
          const restored = new File([record.bytes], record.name || "document.pdf", {
            type: "application/pdf",
            lastModified: record.lastModified || Date.now(),
          });
          await openFile(restored, { persistSession: false });
        }
      }
    } catch {
      /* ignore session restore errors */
    }
  }

  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (state.settings.theme === "system") {
      applyTheme(resolveTheme("system"));
    }
  });
}

init();
