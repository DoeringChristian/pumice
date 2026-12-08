import {
  type CommentsApi,
  type CommentsUiApi,
  type LocatedThread,
  basename,
  type VaultApi,
  type VaultPath,
  type ViewContext,
  type ViewInstance,
  type ViewState,
  type WorkspaceApi,
} from '@pumice/api';
import { createIcon, h } from '@pumice/ui';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFDocumentProxy, PDFPageProxy, PageViewport, RenderTask } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.mjs?url';
import { findAll, pageText, piecesOf, textBox, type PageText } from './search';
import {
  HIGHLIGHT_COLORS,
  mergeBoxes,
  tidyText,
  type AnnotationStore,
  type Box,
  type PdfAnnotation,
} from './annotations';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/** Space between a floating box and what it points at, or the edge of the view. */
const FLOAT_GAP = 6;

/** The box around boxes on the screen. */
function around(rects: DOMRect[]): DOMRect | undefined {
  if (!rects.length) return undefined;
  const left = Math.min(...rects.map((r) => r.left));
  const top = Math.min(...rects.map((r) => r.top));
  const right = Math.max(...rects.map((r) => r.right));
  const bottom = Math.max(...rects.map((r) => r.bottom));
  return new DOMRect(left, top, right - left, bottom - top);
}

export interface PdfViewDeps {
  vault: VaultApi;
  workspace: WorkspaceApi;
  store: AnnotationStore;
  /** The link to a place in a PDF, as it is written in a note. */
  link(path: VaultPath, subpath: string): string;
  lastColor(): string;
  setLastColor(color: string): void;
  /** Comments, where the app has them: a highlight's are a thread of them. */
  comments?(): { api: CommentsApi; ui: CommentsUiApi } | undefined;
  /** Where a PDF was read last (from the top in page units), and at what zoom. */
  position(path: VaultPath): { top: number; zoom?: number } | undefined;
  setPosition(path: VaultPath, at: { top: number; zoom?: number }): void;
}

interface Slot {
  index: number;
  el: HTMLElement;
  marks: HTMLElement;
  /** Size in PDF points at scale 1. */
  width: number;
  height: number;
  page?: PDFPageProxy;
  viewport?: PageViewport;
  loading?: Promise<void>;
  canvas?: HTMLCanvasElement;
  task?: RenderTask;
  /** Pixel scale the canvas was drawn at. */
  drawn?: number;
}

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
const GAP = 12;
const px = (v: number) => `calc(var(--total-scale-factor) * ${v.toFixed(2)}px)`;

/** `page=3&annotation=abc` (with or without a leading `#`) from a link like `[[a.pdf#page=3]]`. */
export function parseTarget(subpath: unknown): { page?: number; annotation?: string } {
  if (typeof subpath !== 'string') return {};
  const params = new URLSearchParams(subpath.replace(/^#/, ''));
  const page = Number(params.get('page'));
  return {
    ...(Number.isInteger(page) && page > 0 ? { page } : {}),
    ...(params.get('annotation') ? { annotation: params.get('annotation')! } : {}),
  };
}

/** Notes being moved into comment threads, per PDF: shared by all its views. */
const notesMoving = new Map<string, Promise<void>>();

export function createPdfView(
  view: ViewContext,
  initial: ViewState,
  deps: PdfViewDeps,
): ViewInstance {
  const { vault, store, workspace } = deps;

  const pageLabel = h('span', { class: 'pm-pdf-page-label' });
  const zoomLabel = h('button', { class: 'pm-pdf-zoom-label', title: 'Fit to width' });
  const button = (icon: string, title: string, run: () => void) =>
    h(
      'button',
      { class: 'pm-icon-button', title, 'aria-label': title, onclick: run },
      createIcon(icon, 15),
    );
  const listToggle = button('message-square', 'Show or hide the annotations', () => {
    listOpen = !listOpen;
    renderList();
  });
  const count = h('span', { class: 'pm-pdf-count' });
  listToggle.append(count);
  const searchInput = h('input', {
    class: 'pm-pdf-search-input',
    type: 'text',
    placeholder: 'Find in PDF',
    'aria-label': 'Find in PDF',
    spellcheck: false,
  });
  const searchCount = h('span', { class: 'pm-pdf-search-count' });
  const searchBox = h(
    'div',
    { class: 'pm-pdf-search', hidden: true },
    searchInput,
    searchCount,
    button('chevron-up', 'Previous match (Shift+Enter)', () => void showMatch(current - 1)),
    button('chevron-down', 'Next match (Enter)', () => void showMatch(current + 1)),
    button('x', 'Close (Esc)', () => closeSearch()),
  );
  const bar = h(
    'div',
    { class: 'pm-pdf-bar' },
    pageLabel,
    h('span', { class: 'pm-pdf-spacer' }),
    searchBox,
    button('search', 'Find in PDF (⌘/Ctrl+F)', () => openSearch()),
    h('span', { class: 'pm-pdf-sep' }),
    button('minus', 'Zoom out', () => step(-1)),
    zoomLabel,
    button('plus', 'Zoom in', () => step(1)),
    h('span', { class: 'pm-pdf-sep' }),
    listToggle,
  );
  const pagesEl = h('div', { class: 'pm-pdf-pages' });
  const scroller = h('div', { class: 'pm-pdf-scroll', tabIndex: 0 }, pagesEl);
  const listEl = h('div', { class: 'pm-pdf-list', hidden: true });
  const root = h(
    'div',
    { class: 'pm-pdf' },
    bar,
    h('div', { class: 'pm-pdf-body' }, scroller, listEl),
  );
  view.container.append(root);

  let path: VaultPath | undefined;
  let doc: PDFDocumentProxy | undefined;
  let slots: Slot[] = [];
  let annotations: PdfAnnotation[] = [];
  let zoom: number | 'fit' = 'fit';
  let listOpen: boolean | undefined;
  let generation = 0;
  let floating: HTMLElement | undefined;
  let openId: string | undefined;
  const visible = new Set<Slot>();

  // ---- Layout and zoom ----------------------------------------------------------------------

  const scale = () => {
    if (zoom !== 'fit') return zoom;
    const widest = Math.max(1, ...slots.map((s) => s.width));
    return Math.max(0.25, Math.min(2, (scroller.clientWidth - 2 * GAP - 8) / widest));
  };
  const applyScale = () => {
    const s = scale();
    pagesEl.style.setProperty('--total-scale-factor', String(s));
    pagesEl.style.setProperty('--scale-factor', String(s));
    zoomLabel.textContent =
      zoom === 'fit' ? `Fit (${Math.round(s * 100)}%)` : `${Math.round(s * 100)}%`;
    scheduleDraw();
  };
  /**
   * Zooms about a point of the window (the cursor; the middle of the view by default): the
   * place of the page under it stays under it.
   */
  const setZoom = (next: number | 'fit', at?: { x: number; y: number }) => {
    const box = scroller.getBoundingClientRect();
    const point = at ?? { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    const before = scale();
    // The page at the point (or the nearest one above it), and the place on it in page units.
    let held: { slot: Slot; u: number; v: number } | undefined;
    for (const slot of slots) {
      const r = slot.el.getBoundingClientRect();
      if (r.top > point.y && held) break;
      held = { slot, u: (point.x - r.left) / before, v: (point.y - r.top) / before };
    }
    zoom = next;
    applyScale();
    remember();
    if (!held) return;
    const after = scale();
    const r = held.slot.el.getBoundingClientRect();
    scroller.scrollLeft += r.left + held.u * after - point.x;
    scroller.scrollTop += r.top + held.v * after - point.y;
  };
  const step = (dir: 1 | -1) => {
    const current = scale();
    const next =
      dir > 0
        ? ZOOMS.find((z) => z > current + 0.01)
        : [...ZOOMS].reverse().find((z) => z < current - 0.01);
    if (next !== undefined) setZoom(next);
  };
  zoomLabel.addEventListener('click', () => setZoom(zoom === 'fit' ? 1 : 'fit'));
  scroller.addEventListener(
    'wheel',
    (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      setZoom(Math.min(4, Math.max(0.25, scale() * Math.exp(-e.deltaY / 300))), {
        x: e.clientX,
        y: e.clientY,
      });
    },
    { passive: false },
  );
  const resize = new ResizeObserver(() => zoom === 'fit' && slots.length && applyScale());
  resize.observe(scroller);

  const currentPage = () => {
    const line = scroller.scrollTop + scroller.clientHeight / 3;
    let current = 0;
    for (const s of slots) if (s.el.offsetTop <= line) current = s.index;
    return current;
  };
  const updatePageLabel = () => {
    pageLabel.textContent = slots.length ? `Page ${currentPage() + 1} of ${slots.length}` : '';
  };
  scroller.addEventListener('scroll', updatePageLabel, { passive: true });
  // Where it is read is remembered, a moment after scrolling (or zooming) stops; not while it is
  // being opened and put in place.
  let remembering = false;
  let rememberTimer: ReturnType<typeof setTimeout> | undefined;
  const remember = () => {
    if (!remembering || !path) return;
    clearTimeout(rememberTimer);
    const at = path;
    rememberTimer = setTimeout(() => {
      if (!remembering || at !== path) return;
      deps.setPosition(at, {
        top: Math.round(scroller.scrollTop / scale()),
        ...(zoom === 'fit' ? {} : { zoom }),
      });
    }, 400);
  };
  scroller.addEventListener('scroll', remember, { passive: true });

  // ---- Pages --------------------------------------------------------------------------------

  const observer = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const slot = slots.find((s) => s.el === e.target);
        if (!slot) continue;
        if (e.isIntersecting) {
          visible.add(slot);
          void show(slot);
        } else visible.delete(slot);
      }
      evict();
    },
    { root: scroller, rootMargin: '600px 0px' },
  );

  const sizeSlot = (slot: Slot) => {
    slot.el.style.width = px(slot.width);
    slot.el.style.height = px(slot.height);
  };

  /** Loads a page, builds its text (once) and draws it. */
  const show = async (slot: Slot) => {
    const gen = generation;
    slot.loading ??= (async () => {
      const page = await doc!.getPage(slot.index + 1);
      if (gen !== generation) return;
      const viewport = page.getViewport({ scale: 1 });
      slot.page = page;
      slot.viewport = viewport;
      if (viewport.width !== slot.width || viewport.height !== slot.height) {
        slot.width = viewport.width;
        slot.height = viewport.height;
        sizeSlot(slot);
        // Fitted to the widest page, which this one may be (a page turned sideways).
        if (zoom === 'fit') applyScale();
      }
      const textLayer = h('div', { class: 'textLayer pm-pdf-text' });
      slot.el.append(textLayer);
      await new pdfjs.TextLayer({
        textContentSource: await page.getTextContent(),
        container: textLayer,
        viewport,
      }).render();
      drawMarks(slot);
      void drawFound(slot);
    })();
    await slot.loading.catch(() => undefined);
    if (gen === generation && visible.has(slot)) void draw(slot);
  };

  const draw = async (slot: Slot) => {
    if (!slot.page) return;
    const s = scale();
    // Sharp on high-density screens, within what a canvas can hold.
    let ratio = Math.min(window.devicePixelRatio || 1, 2.5);
    const limit = 24_000_000;
    const area = slot.width * slot.height * s * s * ratio * ratio;
    if (area > limit) ratio *= Math.sqrt(limit / area);
    const target = s * ratio;
    if (slot.drawn && Math.abs(slot.drawn - target) < 0.001) return;
    slot.task?.cancel();
    const viewport = slot.page.getViewport({ scale: target });
    const canvas = h('canvas', { class: 'pm-pdf-canvas' });
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    const task = slot.page.render({ canvas, viewport });
    slot.task = task;
    try {
      await task.promise;
    } catch {
      return; // Replaced by a newer drawing, or the view closed.
    }
    if (slot.task !== task) return;
    slot.canvas?.remove();
    slot.canvas = canvas;
    slot.drawn = target;
    slot.el.prepend(canvas);
  };

  let drawTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleDraw = () => {
    clearTimeout(drawTimer);
    drawTimer = setTimeout(() => visible.forEach((s) => void draw(s)), 120);
  };

  /** Frees the drawings of pages far from the ones in view. */
  const evict = () => {
    const drawn = slots.filter((s) => s.canvas && !visible.has(s));
    if (drawn.length <= 8) return;
    const here = currentPage();
    drawn
      .sort((a, b) => Math.abs(b.index - here) - Math.abs(a.index - here))
      .slice(0, drawn.length - 8)
      .forEach((s) => {
        s.canvas?.remove();
        s.canvas = undefined;
        s.drawn = undefined;
      });
  };

  // ---- Annotations --------------------------------------------------------------------------

  /** An annotation's boxes on screen, at scale 1 from the page's top-left corner. */
  const boxesOf = (slot: Slot, a: PdfAnnotation): Box[] =>
    a.rects.map((r) => {
      const [ax, ay] = slot.viewport!.convertToViewportPoint(r.x1, r.y1) as [number, number];
      const [bx, by] = slot.viewport!.convertToViewportPoint(r.x2, r.y2) as [number, number];
      return {
        left: Math.min(ax, bx),
        top: Math.min(ay, by),
        right: Math.max(ax, bx),
        bottom: Math.max(ay, by),
      };
    });

  const drawMarks = (slot: Slot) => {
    if (!slot.viewport) return;
    slot.marks.replaceChildren();
    for (const a of annotations) {
      if (a.page !== slot.index) continue;
      const boxes = boxesOf(slot, a);
      boxes.forEach((b, i) => {
        const mark = h('div', { class: 'pm-pdf-mark', 'data-id': a.id });
        mark.classList.toggle('is-open', a.id === openId);
        mark.style.left = px(b.left);
        mark.style.top = px(b.top);
        mark.style.width = px(b.right - b.left);
        mark.style.height = px(b.bottom - b.top);
        mark.style.backgroundColor = a.color;
        slot.marks.append(mark);
        const said = saidOf(a);
        if (said && i === boxes.length - 1) {
          const flag = h('div', { class: 'pm-pdf-note-flag', title: said });
          flag.style.left = px(b.right);
          flag.style.top = px(b.top);
          flag.style.backgroundColor = a.color;
          flag.append(createIcon('message-square', 10));
          slot.marks.append(flag);
        }
      });
    }
  };

  // ---- Search -------------------------------------------------------------------------------

  /** A piece of a page's text with its place (pdf.js's text item). */
  type Piece = {
    str: string;
    hasEOL?: boolean;
    transform: number[];
    width: number;
    fontName?: string;
  };
  type Found = {
    text: PageText;
    pieces: Piece[];
    viewport: PageViewport;
    fonts: Record<string, { fontFamily?: string }>;
  };
  /** The text of each page, read once it is searched. */
  const texts = new Map<number, Promise<Found | undefined>>();
  let matches: Array<{ page: number; from: number; to: number }> = [];
  let current = -1;
  let searching = false;
  let searchGen = 0;

  const textOf = (index: number) => {
    let found = texts.get(index);
    if (!found) {
      const d = doc;
      found = (async () => {
        if (!d) return undefined;
        const page = await d.getPage(index + 1);
        const content = await page.getTextContent();
        const pieces = content.items.filter((i) => 'str' in i) as unknown as Piece[];
        return {
          text: pageText(pieces),
          pieces,
          viewport: page.getViewport({ scale: 1 }),
          fonts: content.styles as Found['fonts'],
        };
      })().catch(() => undefined);
      texts.set(index, found);
    }
    return found;
  };

  const measure = document.createElement('canvas').getContext('2d');
  /** How much of a text's width its first `n` letters take, in a font family. */
  const shareOf = (text: string, n: number, family = 'sans-serif') => {
    if (n <= 0 || !text) return 0;
    if (n >= text.length) return 1;
    if (!measure) return n / text.length;
    measure.font = `100px ${family}`;
    const whole = measure.measureText(text).width;
    return whole > 0 ? measure.measureText(text.slice(0, n)).width / whole : n / text.length;
  };

  /** A match's boxes, at scale 1 from the page's top-left corner. */
  const matchBoxes = (f: Found, m: { from: number; to: number }): Box[] =>
    piecesOf(f.text, f.pieces, m.from, m.to).map(({ piece, from, to }) => {
      const it = f.pieces[piece]!;
      const tx = pdfjs.Util.transform(f.viewport.transform, it.transform) as number[];
      // Where in the piece the letters are: by their widths in its font (as near as the
      // browser has it), not as if all letters were as wide.
      const share = (n: number) => shareOf(it.str, n, f.fonts[it.fontName ?? '']?.fontFamily);
      return textBox(tx, it.width, share(from), share(to));
    });

  /** The newest drawing of each page's matches (an older one still reading its text gives up). */
  const foundDrawn = new WeakMap<Slot, number>();
  const drawFound = async (slot: Slot) => {
    const mine = (foundDrawn.get(slot) ?? 0) + 1;
    foundDrawn.set(slot, mine);
    const here = matches.flatMap((m, i) => (m.page === slot.index ? [{ m, i }] : []));
    let layer = slot.el.querySelector<HTMLElement>(':scope > .pm-pdf-found');
    if (!here.length) {
      layer?.remove();
      return;
    }
    // (Made at once: two drawings at the same time share it.)
    if (!layer) {
      layer = h('div', { class: 'pm-pdf-found' });
      slot.el.append(layer);
    }
    const f = await textOf(slot.index);
    if (!f || foundDrawn.get(slot) !== mine) return;
    layer.replaceChildren(
      ...here.flatMap(({ m, i }) =>
        matchBoxes(f, m).map((b) => {
          const hit = h('div', { class: `pm-pdf-hit${i === current ? ' is-current' : ''}` });
          hit.style.left = px(b.left);
          hit.style.top = px(b.top);
          hit.style.width = px(b.right - b.left);
          hit.style.height = px(b.bottom - b.top);
          return hit;
        }),
      ),
    );
  };
  /** Draws the matches again: on the pages that have some, and off those that had. */
  const drawAllFound = () => {
    const pages = new Set(matches.map((m) => m.page));
    for (const slot of slots)
      if (pages.has(slot.index) || slot.el.querySelector(':scope > .pm-pdf-found'))
        void drawFound(slot);
  };

  const updateCount = () => {
    searchCount.textContent = !searchInput.value.trim()
      ? ''
      : matches.length
        ? `${current + 1} of ${matches.length}${searching ? '…' : ''}`
        : searching
          ? 'Searching…'
          : 'No results';
  };

  /** Shows a match (counted round): in the middle of the view, marked as the current one. */
  const showMatch = async (i: number) => {
    if (!matches.length) return;
    current = (i + matches.length) % matches.length;
    updateCount();
    const m = matches[current]!;
    const slot = slots[m.page];
    const f = await textOf(m.page);
    if (!slot || !f) return;
    // Loaded first: until then the page has the first page's size, which a turned one has not.
    await show(slot);
    if (matches[current] !== m) return;
    const b = matchBoxes(f, m)[0];
    if (b) {
      const s = scale();
      scroller.scrollTop = slot.el.offsetTop + b.top * s - scroller.clientHeight / 3;
      const x = slot.el.offsetLeft + b.left * s;
      if (x < scroller.scrollLeft || x > scroller.scrollLeft + scroller.clientWidth - 60)
        scroller.scrollLeft = x - scroller.clientWidth / 3;
    }
    drawAllFound();
  };

  /** Finds a query in all pages, from the first; goes to the first match from the page in view. */
  const runSearch = async (query: string) => {
    const gen = ++searchGen;
    matches = [];
    current = -1;
    searching = !!query.trim() && !!doc;
    updateCount();
    drawAllFound();
    if (!searching) return;
    const here = currentPage();
    let shown = false;
    for (let i = 0; i < slots.length && matches.length < 5000; i++) {
      const f = await textOf(i);
      if (gen !== searchGen) return;
      if (!f) continue;
      for (const [from, to] of findAll(f.text.text, query)) matches.push({ page: i, from, to });
      if (!shown) {
        const k = matches.findIndex((m) => m.page >= here);
        if (k >= 0) {
          shown = true;
          void showMatch(k);
        }
      }
      if (matches.some((m) => m.page === i)) void drawFound(slots[i]!);
      updateCount();
    }
    searching = false;
    if (!shown && matches.length) void showMatch(0);
    updateCount();
  };

  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  /** The query typed is searched for once typing pauses (at once when asked to go on). */
  const searchNow = () => {
    clearTimeout(searchTimer);
    searchTimer = undefined;
    void runSearch(searchInput.value);
  };
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(searchNow, 200);
  });
  searchInput.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      if (searchTimer) searchNow();
      else void showMatch(current + (e.shiftKey ? -1 : 1));
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeSearch();
    }
  });
  const openSearch = () => {
    const wasOpen = !searchBox.hidden;
    searchBox.hidden = false;
    searchInput.focus();
    searchInput.select();
    // What was searched before is searched again (closing took its matches away).
    if (!wasOpen && searchInput.value.trim()) searchNow();
  };
  const closeSearch = () => {
    searchBox.hidden = true;
    clearTimeout(searchTimer);
    searchTimer = undefined;
    searchGen++;
    searching = false;
    matches = [];
    current = -1;
    drawAllFound();
    scroller.focus();
  };
  root.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      e.stopPropagation();
      openSearch();
    }
  });

  // ---- Comments on highlights ---------------------------------------------------------------

  /** The comment threads on this PDF's highlights. */
  let threads: LocatedThread[] = [];
  const threadOf = (id: string) => {
    const on = threads.filter((t) => t.anchor.pdf?.annotation === id);
    return on.find((t) => !t.resolved) ?? on[0];
  };
  /** What is said about a highlight: its thread's first comment (or an old note). */
  const saidOf = (a: PdfAnnotation) => threadOf(a.id)?.comments[0]?.body ?? a.note;
  const placeOf = (a: PdfAnnotation) => ({ annotation: a.id, page: a.page, label: a.text });

  /**
   * Highlights' notes become the first comment of a thread on them (once): one PDF at a time
   * for all its views, each note looked at again just before.
   */
  const moveNotes = (file: VaultPath, api: CommentsApi) => {
    const run = async () => {
      const [now, existing] = await Promise.all([store.list(file), api.threads(file)]);
      for (const a of now) {
        if (!a.note?.trim() || existing.some((t) => t.anchor.pdf?.annotation === a.id)) continue;
        await api.addPlacedThread(file, { pdf: placeOf(a) }, a.note.trim(), undefined, {
          created: a.updated ?? a.created,
        });
        await store.update(file, a.id, { note: '' });
      }
    };
    const next = (notesMoving.get(file) ?? Promise.resolve()).then(run, run);
    notesMoving.set(file, next);
    return next.finally(() => {
      if (notesMoving.get(file) === next) notesMoving.delete(file);
    });
  };

  const refresh = async () => {
    if (!path) return;
    const gen = generation;
    const file = path;
    const next = await store.list(file);
    const commenting = deps.comments?.();
    const found = commenting ? await commenting.api.threads(file).catch(() => []) : [];
    if (gen !== generation) return;
    annotations = next;
    threads = found.filter((t) => t.anchor.pdf);
    slots.forEach(drawMarks);
    renderList();
    if (commenting && annotations.some((a) => a.note?.trim())) void moveNotes(file, commenting.api);
  };

  const closeFloating = () => {
    floating?.remove();
    floating = undefined;
    floatingAt = undefined;
    if (openId) {
      openId = undefined;
      slots.forEach(drawMarks);
      renderList();
    }
  };

  /** What the floating box points at, on the screen (asked again after each scroll). */
  let floatingAt: (() => DOMRect | undefined) | undefined;

  /**
   * Puts the floating box where it can be seen, as PDF readers do (Zotero's, for one): under
   * what it points at and centred on it, above it when there is no room below, and always
   * inside the part of the view that shows, also when zoomed in and what it points at is partly
   * or wholly out of view (it then waits at the edge).
   */
  const placeFloating = () => {
    const el = floating;
    const at = floatingAt?.();
    if (!el || !at || (!at.width && !at.height)) return;
    const view = scroller.getBoundingClientRect();
    const [minX, minY] = [view.left + FLOAT_GAP, view.top + FLOAT_GAP];
    const maxX = view.left + scroller.clientWidth - el.offsetWidth - FLOAT_GAP;
    const maxY = view.top + scroller.clientHeight - el.offsetHeight - FLOAT_GAP;
    let top = at.bottom + FLOAT_GAP;
    const above = at.top - FLOAT_GAP - el.offsetHeight;
    if (top > maxY && above >= minY) top = above;
    const left = Math.max(minX, Math.min(at.left + at.width / 2 - el.offsetWidth / 2, maxX));
    top = Math.max(minY, Math.min(top, maxY));
    const origin = pagesEl.getBoundingClientRect();
    el.style.left = `${left - origin.left}px`;
    el.style.top = `${top - origin.top}px`;
  };
  scroller.addEventListener('scroll', placeFloating, { passive: true });

  /** Shows a floating box by what `at` gives (see placeFloating). */
  const float = (el: HTMLElement, at: () => DOMRect | undefined) => {
    floating?.remove();
    floating = el;
    floatingAt = at;
    pagesEl.append(el);
    placeFloating();
  };

  const swatches = (current: string | undefined, pick: (color: string) => void) =>
    HIGHLIGHT_COLORS.map((c) => {
      const b = h('button', {
        class: 'pm-pdf-swatch',
        type: 'button',
        title: `Highlight ${c.name.toLowerCase()}`,
        'aria-label': `Highlight ${c.name.toLowerCase()}`,
      });
      b.style.backgroundColor = c.value;
      b.classList.toggle('is-current', c.value === current);
      // mousedown: keep the text selection until the highlight is made.
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => pick(c.value));
      return b;
    });

  /** The current text selection as highlights, one per page it touches. */
  const selectionParts = () => {
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return [];
    const range = sel.getRangeAt(0);
    if (!pagesEl.contains(range.commonAncestorContainer)) return [];
    const s = scale();
    const parts: Array<{ slot: Slot; boxes: Box[]; text: string }> = [];
    for (const slot of slots) {
      const layer = slot.el.querySelector('.pm-pdf-text');
      if (!layer || !slot.viewport || !range.intersectsNode(layer)) continue;
      const origin = slot.el.getBoundingClientRect();
      const boxes: Box[] = [];
      let text = '';
      const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!range.intersectsNode(node)) continue;
        const part = document.createRange();
        part.selectNodeContents(node);
        if (node === range.startContainer) part.setStart(node, range.startOffset);
        if (node === range.endContainer) part.setEnd(node, range.endOffset);
        const piece = part.toString();
        if (!piece) continue;
        // Text runs follow each other without the spaces and breaks the page shows.
        const isBreak = node.parentElement?.previousElementSibling?.tagName === 'BR';
        text += (text && (isBreak || !/\s$/.test(text)) && !/^\s/.test(piece) ? ' ' : '') + piece;
        for (const r of part.getClientRects()) {
          if (r.width < 1 || r.height < 1) continue;
          boxes.push({
            left: (r.left - origin.left) / s,
            top: (r.top - origin.top) / s,
            right: (r.right - origin.left) / s,
            bottom: (r.bottom - origin.top) / s,
          });
        }
      }
      const merged = mergeBoxes(boxes);
      if (merged.length) parts.push({ slot, boxes: merged, text: tidyText(text) });
    }
    return parts;
  };

  const highlightSelection = async (color: string, withNote: boolean) => {
    const parts = selectionParts();
    if (!parts.length || !path) return;
    deps.setLastColor(color);
    let last: PdfAnnotation | undefined;
    for (const part of parts) {
      last = await store.add(path, {
        page: part.slot.index,
        color,
        text: part.text,
        rects: part.boxes.map((b) => {
          const [x1, y1] = part.slot.viewport!.convertToPdfPoint(b.left, b.top) as [number, number];
          const [x2, y2] = part.slot.viewport!.convertToPdfPoint(b.right, b.bottom) as [
            number,
            number,
          ];
          return { x1, y1, x2, y2 };
        }),
      });
    }
    document.getSelection()?.removeAllRanges();
    closeFloating();
    await refresh();
    if (withNote && last) openAnnotation(last.id, true);
  };

  const showSelectionBar = () => {
    const parts = selectionParts();
    if (!parts.length) {
      if (floating?.classList.contains('pm-pdf-selbar')) closeFloating();
      return;
    }
    closeFloating();
    const noteButton = h(
      'button',
      {
        class: 'pm-pdf-tool',
        type: 'button',
        title: deps.comments?.() ? 'Highlight and comment' : 'Highlight and add a note',
      },
      createIcon('message-square-plus', 15),
    );
    noteButton.addEventListener('mousedown', (e) => e.preventDefault());
    noteButton.addEventListener('click', () => void highlightSelection(deps.lastColor(), true));
    const copy = h(
      'button',
      { class: 'pm-pdf-tool', type: 'button', title: 'Copy as a quote with a link to this page' },
      createIcon('quote', 15),
    );
    copy.addEventListener('mousedown', (e) => e.preventDefault());
    copy.addEventListener('click', () => {
      const first = parts[0]!;
      void copyQuote(parts.map((p) => p.text).join(' '), `page=${first.slot.index + 1}`);
      closeFloating();
    });
    const barEl = h(
      'div',
      { class: 'pm-pdf-floating pm-pdf-selbar' },
      ...swatches(undefined, (c) => void highlightSelection(c, false)),
      h('span', { class: 'pm-pdf-sep' }),
      noteButton,
      copy,
    );
    // (The selection as it is now; a copy, so that the box keeps to it while it stays.)
    const range = document.getSelection()!.getRangeAt(0).cloneRange();
    float(barEl, () => range.getBoundingClientRect());
  };

  const copyQuote = async (text: string, subpath: string) => {
    if (!path) return;
    const quote = `> ${text}\n> — ${deps.link(path, subpath)}\n`;
    try {
      await navigator.clipboard.writeText(quote);
      workspace.notify('Quote copied. Paste it into a note.', { timeout: 2500 });
    } catch {
      workspace.notify('Could not copy to the clipboard.', { kind: 'warning' });
    }
  };

  const reveal = (a: PdfAnnotation) => {
    const slot = slots[a.page];
    if (!slot) return;
    const s = scale();
    const top = slot.viewport
      ? Math.min(...boxesOf(slot, a).map((b) => b.top)) * s
      : // Not loaded yet: PDF units run upwards from the bottom of the page.
        (slot.height - Math.max(...a.rects.map((r) => Math.max(r.y1, r.y2)))) * s;
    scroller.scrollTop = slot.el.offsetTop + top - scroller.clientHeight / 3;
  };

  const openAnnotation = (id: string, focusNote = false) => {
    const a = annotations.find((x) => x.id === id);
    const slot = a && slots[a.page];
    if (!a || !slot || !path) return;
    const file = path;
    closeFloating();
    openId = id;
    slots.forEach(drawMarks);
    renderList();
    const commenting = deps.comments?.();
    const thread = threadOf(id);
    /** Where the comment box opens: under the highlight's last line. */
    const under = () => {
      const marks = slot.marks.querySelectorAll<HTMLElement>(`.pm-pdf-mark[data-id="${id}"]`);
      const last = marks[marks.length - 1]?.getBoundingClientRect();
      return last ? { x: last.left, y: last.bottom + 8 } : { x: 0, y: 0 };
    };
    const comment = async () => {
      if (!commenting) return;
      closeFloating();
      if (!thread) return void commenting.ui.composeOnPdf(file, placeOf(a), under());
      // A resolved thread is opened again to be replied to (the panel hides resolved ones).
      if (thread.resolved) await commenting.api.setResolved(file, thread.id, false);
      commenting.ui.showThread(file, thread.id);
    };
    // The field of the highlight's note, as it always was: with comments, its thread's first
    // comment (typing into an empty one starts the thread; emptying it takes a thread of only
    // that comment away).
    const first = thread?.comments[0];
    const note = h('textarea', {
      class: 'pm-pdf-note-input',
      rows: 3,
      placeholder: commenting ? 'Add a comment…' : 'Add a note…',
      'aria-label': commenting ? 'Comment' : 'Note',
    });
    note.value = commenting ? (first?.body ?? '') : (a.note ?? '');
    let saved = note.value;
    const save = () => {
      if (note.value === saved) return;
      saved = note.value;
      if (!commenting) return void store.update(file, id, { note: note.value });
      const body = note.value.trim();
      if (thread && first) {
        if (body) void commenting.api.editComment(file, thread.id, first.id, body);
        else if (thread.comments.length === 1) void commenting.api.deleteThread(file, thread.id);
      } else if (body) void commenting.api.addPlacedThread(file, { pdf: placeOf(a) }, body);
    };
    note.addEventListener('blur', save);
    note.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
        e.preventDefault();
        save();
        closeFloating();
      }
    });
    const tool = (icon: string, title: string, run: () => void, cls = '') =>
      h(
        'button',
        { class: `pm-pdf-tool ${cls}`, type: 'button', title, 'aria-label': title, onclick: run },
        createIcon(icon, 15),
      );
    const box = h(
      'div',
      { class: 'pm-pdf-floating pm-pdf-popover' },
      h(
        'div',
        { class: 'pm-pdf-popover-row' },
        ...swatches(a.color, (color) => {
          deps.setLastColor(color);
          save();
          // Reopen with the new color marked.
          void store
            .update(file, id, { color })
            .then(refresh)
            .then(() => openAnnotation(id));
        }),
        h('span', { class: 'pm-pdf-spacer' }),
        tool(
          'quote',
          'Copy as a quote with a link to this highlight',
          () => void copyQuote(a.text, `page=${a.page + 1}&annotation=${a.id}`),
        ),
        tool(
          'trash',
          'Delete this highlight',
          () => {
            closeFloating();
            void store.remove(file, id);
          },
          'is-danger',
        ),
      ),
      note,
      commenting && thread
        ? h(
            'div',
            { class: 'pm-pdf-comments' },
            // The replies, as they read; they are answered and changed in the panel.
            ...thread.comments
              .slice(1)
              .slice(-3)
              .map((c) =>
                h(
                  'div',
                  { class: 'pm-pdf-comment' },
                  h('span', { class: 'pm-pdf-comment-author' }, c.author),
                  ' ',
                  c.body,
                ),
              ),
            h(
              'button',
              {
                class: 'pm-pdf-comment-add',
                type: 'button',
                title: thread.resolved
                  ? 'Open the resolved thread again, to reply'
                  : 'Reply in the comments panel',
                onclick: () => {
                  save();
                  void comment();
                },
              },
              createIcon('message-square', 14),
              thread.resolved
                ? ' Reopen'
                : ` Reply${thread.comments.length > 4 ? ` (${thread.comments.length} comments)` : ''}`,
            ),
          )
        : null,
    );
    const place = () =>
      float(box, () =>
        around(
          [...slot.marks.querySelectorAll<HTMLElement>(`.pm-pdf-mark[data-id="${id}"]`)].map((m) =>
            m.getBoundingClientRect(),
          ),
        ),
      );
    if (slot.viewport) place();
    else void show(slot).then(place);
    if (focusNote) requestAnimationFrame(() => note.focus());
  };

  // Text selection → the highlight bar; a click on a highlight → its note.
  let pointerDown = false;
  pagesEl.addEventListener('mousedown', (e) => {
    if (floating?.contains(e.target as Node)) return;
    pointerDown = true;
    if (floating?.classList.contains('pm-pdf-selbar')) closeFloating();
  });
  const onMouseUp = (e: MouseEvent) => {
    if (!pointerDown) return;
    pointerDown = false;
    if (floating?.contains(e.target as Node)) return;
    // After the browser has settled the selection.
    setTimeout(() => {
      const sel = document.getSelection();
      if (sel && !sel.isCollapsed && pagesEl.contains(sel.anchorNode)) return showSelectionBar();
      const slot = slots.find((s) => s.el.contains(e.target as Node));
      if (!slot?.viewport) return closeFloating();
      const origin = slot.el.getBoundingClientRect();
      const s = scale();
      const x = (e.clientX - origin.left) / s;
      const y = (e.clientY - origin.top) / s;
      const hit = annotations.find(
        (a) =>
          a.page === slot.index &&
          boxesOf(slot, a).some(
            (b) => x >= b.left - 1 && x <= b.right + 12 && y >= b.top - 1 && y <= b.bottom + 1,
          ),
      );
      if (hit) openAnnotation(hit.id);
      else closeFloating();
    });
  };
  window.addEventListener('mouseup', onMouseUp);
  // Selections made with the keyboard (Shift+arrows) or by touch.
  let selTimer: ReturnType<typeof setTimeout> | undefined;
  const onSelectionChange = () => {
    if (pointerDown || floating?.classList.contains('pm-pdf-popover')) return;
    clearTimeout(selTimer);
    selTimer = setTimeout(showSelectionBar, 250);
  };
  document.addEventListener('selectionchange', onSelectionChange);
  scroller.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeFloating();
  });

  // ---- The list of annotations --------------------------------------------------------------

  const renderList = () => {
    count.textContent = annotations.length ? String(annotations.length) : '';
    const open = listOpen ?? annotations.length > 0;
    listEl.hidden = !open;
    listToggle.classList.toggle('is-active', open);
    if (!open) return;
    if (!annotations.length) {
      listEl.replaceChildren(
        h(
          'div',
          { class: 'pm-pdf-list-empty' },
          'No highlights yet. Select text on a page and pick a color.',
        ),
      );
      return;
    }
    listEl.replaceChildren(
      ...annotations.map((a) => {
        const dot = h('span', { class: 'pm-pdf-dot' });
        dot.style.backgroundColor = a.color;
        const item = h(
          'button',
          { class: 'pm-pdf-list-item', type: 'button' },
          h('div', { class: 'pm-pdf-list-head' }, dot, `Page ${a.page + 1}`),
          h('div', { class: 'pm-pdf-list-text' }, a.text || '(no text)'),
          saidOf(a) ? h('div', { class: 'pm-pdf-list-note' }, saidOf(a)!) : null,
        );
        item.classList.toggle('is-open', a.id === openId);
        item.addEventListener('click', () => {
          reveal(a);
          // After the scroll, so the box lands next to the highlight.
          requestAnimationFrame(() => openAnnotation(a.id));
        });
        return item;
      }),
    );
  };

  // ---- Loading ------------------------------------------------------------------------------

  const goTo = (target: { page?: number; annotation?: string }) => {
    const a = target.annotation && annotations.find((x) => x.id === target.annotation);
    if (a) {
      reveal(a);
      requestAnimationFrame(() => openAnnotation(a.id));
    } else if (target.page && slots[target.page - 1]) {
      scroller.scrollTop = slots[target.page - 1]!.el.offsetTop - GAP;
    }
  };

  const unload = () => {
    // Where it is read now, even if scrolled a moment ago.
    if (remembering && path && slots.length)
      deps.setPosition(path, {
        top: Math.round(scroller.scrollTop / scale()),
        ...(zoom === 'fit' ? {} : { zoom }),
      });
    texts.clear();
    searchGen++;
    matches = [];
    current = -1;
    remembering = false;
    clearTimeout(rememberTimer);
    generation++;
    closeFloating();
    observer.disconnect();
    visible.clear();
    slots.forEach((s) => s.task?.cancel());
    slots = [];
    annotations = [];
    pagesEl.replaceChildren();
    void doc?.loadingTask.destroy();
    doc = undefined;
  };

  const message = (text: string) =>
    pagesEl.replaceChildren(h('div', { class: 'pm-pdf-message' }, text));

  const sha256 = async (bytes: Uint8Array) =>
    [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');

  const load = async (next: VaultPath | undefined, state: ViewState) => {
    unload();
    const gen = generation;
    path = next;
    listOpen = undefined;
    // Where it was read last, unless told where to go.
    const last =
      next && state.top === undefined && !state.subpath && !state.page
        ? deps.position(next)
        : undefined;
    zoom = typeof state.zoom === 'number' ? state.zoom : (last?.zoom ?? 'fit');
    updatePageLabel();
    if (!path) return;
    view.setFile(path);
    view.setTitle(basename(path));
    message('Opening…');
    let loaded: PDFDocumentProxy;
    try {
      const bytes = await vault.readBinary(path);
      if (gen !== generation) return;
      // Highlights made in Obsidian's PDF Annotator, for a PDF that has none here yet.
      if (await store.isNew(path)) {
        const found = await store.readObsidianAnnotations(await sha256(bytes));
        if (found.length) await store.import(path, found);
      }
      // The reader takes the bytes over.
      loaded = await pdfjs.getDocument({ data: bytes }).promise;
    } catch (e) {
      if (gen !== generation) return;
      const reason = e instanceof Error ? e.message : String(e);
      message(
        /password/i.test(reason)
          ? 'This PDF is protected by a password and can’t be opened here.'
          : `Could not open this PDF: ${reason}`,
      );
      return;
    }
    if (gen !== generation) {
      void loaded.loadingTask.destroy();
      return;
    }
    doc = loaded;
    const first = (await doc.getPage(1)).getViewport({ scale: 1 });
    if (gen !== generation) return;
    pagesEl.replaceChildren();
    slots = Array.from({ length: doc.numPages }, (_, index) => {
      const marks = h('div', { class: 'pm-pdf-marks' });
      const el = h('div', { class: 'pm-pdf-page', 'data-page': String(index + 1) }, marks);
      const slot: Slot = { index, el, marks, width: first.width, height: first.height };
      sizeSlot(slot);
      pagesEl.append(el);
      return slot;
    });
    applyScale();
    await refresh();
    if (gen !== generation) return;
    slots.forEach((s) => observer.observe(s.el));
    const target = parseTarget(state.subpath);
    if (target.page || target.annotation) goTo(target);
    else if (typeof state.top === 'number') scroller.scrollTop = state.top * scale();
    else if (typeof state.page === 'number') goTo({ page: state.page });
    else if (last) scroller.scrollTop = last.top * scale();
    remembering = true;
    // A search that was open goes on in this PDF.
    if (!searchBox.hidden && searchInput.value.trim()) void runSearch(searchInput.value);
    updatePageLabel();
  };

  const commentsChanged = deps.comments?.()?.api.onDidChange((changed) => {
    if (changed === path) void refresh();
  });
  const subs = [
    ...(commentsChanged ? [commentsChanged] : []),
    store.onDidChange((changed) => {
      if (changed === path) void refresh();
    }),
    vault.onDidChange((changes) => {
      for (const c of changes) {
        if (c.type === 'rename' && c.oldPath === path) {
          path = c.entry.path;
          view.setFile(path);
          view.setTitle(basename(path));
          // The annotations file moves along; read it from its new place.
          setTimeout(() => void refresh(), 300);
        }
      }
    }),
  ];

  void load(typeof initial.path === 'string' ? initial.path : undefined, initial);

  return {
    getState: (): ViewState =>
      path
        ? {
            path,
            page: currentPage() + 1,
            // Independent of the zoom: the distance from the top in page units.
            top: Math.round(scroller.scrollTop / scale()),
            ...(zoom === 'fit' ? {} : { zoom }),
          }
        : {},
    setState: async (state) => {
      const next = typeof state.path === 'string' ? state.path : undefined;
      // A link into the PDF that is already open only moves to its target.
      if (next === path && doc) {
        const target = parseTarget(state.subpath);
        goTo(target.page || target.annotation ? target : { page: Number(state.page) || undefined });
        return;
      }
      await load(next, state);
    },
    focus: () => scroller.focus(),
    dispose() {
      unload();
      subs.forEach((s) => s.dispose());
      resize.disconnect();
      clearTimeout(drawTimer);
      clearTimeout(rememberTimer);
      clearTimeout(searchTimer);
      clearTimeout(selTimer);
      window.removeEventListener('mouseup', onMouseUp);
      document.removeEventListener('selectionchange', onSelectionChange);
    },
  };
}
