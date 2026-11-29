/**
 * Comments in a drawing: a marker on what each thread is on (some elements, or an area), the
 * comment box beside a selection or an area marked with the comment tool, and the drawing
 * brought to a thread chosen in the comments panel. The threads are the notes' (one store, one
 * panel); only where they point is the drawing's.
 */
import {
  getCommonBounds,
  sceneCoordsToViewportCoords,
  viewportCoordsToSceneCoords,
} from '@excalidraw/excalidraw';
import type { AppState, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import {
  Emitter,
  type CommentsApi,
  type CommentsUiApi,
  type Disposable,
  type DrawingPlace,
  type LocatedThread,
  type VaultPath,
} from '@pumice/api';
import { createIcon } from '@pumice/ui';

export interface DrawingCommentsDeps {
  api(): ExcalidrawImperativeAPI | undefined;
  path(): VaultPath | undefined;
  comments: CommentsApi;
  ui: CommentsUiApi;
}

type Box = { x: number; y: number; width: number; height: number };

/** How far the outline of a place stands off it, on the screen. */
const PAD = 6;

const KINDS: Record<string, string> = {
  rectangle: 'box',
  ellipse: 'ellipse',
  diamond: 'diamond',
  arrow: 'arrow',
  line: 'line',
  text: 'text',
  image: 'picture',
  freedraw: 'drawing',
  frame: 'frame',
  magicframe: 'frame',
  embeddable: 'embed',
  iframe: 'embed',
};

const live = (e: ExcalidrawElement) => !e.isDeleted;

const boxOf = (elements: readonly ExcalidrawElement[]): Box => {
  const [minX, minY, maxX, maxY] = getCommonBounds(elements as ExcalidrawElement[]);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
};

/** The text an element shows: its own, or its label's. */
function textOf(e: ExcalidrawElement, byId: Map<string, ExcalidrawElement>): string {
  const own =
    (e as { originalText?: string; text?: string }).originalText ?? (e as { text?: string }).text;
  if (typeof own === 'string' && own.trim()) return own.replace(/\s+/g, ' ').trim();
  for (const b of e.boundElements ?? []) {
    if (b.type !== 'text') continue;
    const label = byId.get(b.id);
    if (label && live(label)) return textOf(label, byId);
  }
  return '';
}

const quoted = (texts: string[]) => {
  const shown = texts.slice(0, 3).map((t) => `“${t.length > 40 ? `${t.slice(0, 39)}…` : t}”`);
  return shown.join(', ') + (texts.length > 3 ? ', …' : '');
};

/** In a few words, what is commented on: shown with the thread and told to an agent. */
export function placeLabel(
  elements: readonly ExcalidrawElement[],
  all: readonly ExcalidrawElement[],
  area?: Box,
): string {
  const byId = new Map(all.map((e) => [e.id, e]));
  if (area) {
    // What lies in the area (labels with what they label).
    const inside = all.filter((e) => {
      if (!live(e) || (e.type === 'text' && e.containerId && byId.has(e.containerId))) return false;
      const b = boxOf([e]);
      return (
        b.x >= area.x &&
        b.y >= area.y &&
        b.x + b.width <= area.x + area.width &&
        b.y + b.height <= area.y + area.height
      );
    });
    const texts = inside.map((e) => textOf(e, byId)).filter(Boolean);
    if (!area.width && !area.height) return 'A point of the drawing';
    return texts.length ? `An area with ${quoted(texts)}` : 'An area of the drawing';
  }
  if (elements.length === 1) {
    const e = elements[0]!;
    const text = textOf(e, byId);
    const kind = KINDS[e.type] ?? e.type;
    return text
      ? e.type === 'text'
        ? `Text ${quoted([text])}`
        : `${kind} ${quoted([text])}`
      : kind;
  }
  const texts = elements.map((e) => textOf(e, byId)).filter(Boolean);
  return `${elements.length} elements${texts.length ? `: ${quoted(texts)}` : ''}`;
}

/** The elements a selection is on: a label goes with what it labels. */
export function selectedElements(
  all: readonly ExcalidrawElement[],
  selectedIds: Readonly<Record<string, unknown>>,
): ExcalidrawElement[] {
  const chosen = all.filter((e) => live(e) && selectedIds[e.id]);
  const ids = new Set(chosen.map((e) => e.id));
  return chosen.filter((e) => !(e.type === 'text' && e.containerId && ids.has(e.containerId)));
}

export class DrawingComments {
  private readonly overlay = document.createElement('div');
  private threads: LocatedThread[] = [];
  private readonly subs: Disposable[] = [];
  private frame = 0;
  /** A place a comment is being written on (the box is open). */
  private pending: Box | undefined;
  /** The area being marked, in drawing coordinates, while the mouse is down. */
  private marking: { from: { x: number; y: number }; to: { x: number; y: number } } | undefined;
  private marks = false;
  private readonly markChanged = new Emitter<boolean>();
  /** The comment tool was switched on or off. */
  readonly onDidChangeMarking = this.markChanged.event;
  private disposed = false;
  /** The comment box this drawing opened, while it is open. */
  private composing: { close(): void } | undefined;

  constructor(
    private readonly host: HTMLElement,
    private readonly deps: DrawingCommentsDeps,
  ) {
    this.overlay.className = 'pm-drawing-comments';
    host.append(this.overlay);
    this.subs.push(
      deps.comments.onDidChange((p) => {
        if (p === deps.path()) void this.load();
      }),
      deps.ui.onDidFocusThread(() => this.layout()),
    );
    this.overlay.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('keydown', this.onKey, true);
    void this.load();
  }

  dispose(): void {
    // A comment being written on this drawing is kept as a draft.
    this.composing?.close();
    this.composing = undefined;
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    for (const s of this.subs) s.dispose();
    this.markChanged.dispose();
    window.removeEventListener('keydown', this.onKey, true);
    this.overlay.remove();
  }

  /** Whether the comment tool is on (the next drag marks an area). */
  get isMarking(): boolean {
    return this.marks;
  }

  private async load(): Promise<void> {
    const path = this.deps.path();
    if (!path) return;
    const threads = await this.deps.comments.threads(path).catch(() => []);
    if (this.disposed || path !== this.deps.path()) return;
    this.threads = threads.filter((t) => t.anchor.drawing);
    this.layout();
  }

  /** Puts the markers where their places are now (after a change, a scroll, a zoom). */
  layout(): void {
    if (this.frame || this.disposed) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  /** Where a place is now: around its elements, or where it was if they are gone. */
  private where(
    place: DrawingPlace,
    scene: readonly ExcalidrawElement[],
  ): { box: Box; gone: boolean } {
    if (!place.elements.length) return { box: place, gone: false };
    const ids = new Set(place.elements);
    const els = scene.filter((e) => ids.has(e.id) && live(e));
    return els.length ? { box: boxOf(els), gone: false } : { box: place, gone: true };
  }

  private toLocal(appState: AppState, x: number, y: number): { x: number; y: number } {
    const v = sceneCoordsToViewportCoords({ sceneX: x, sceneY: y }, appState);
    const r = this.overlay.getBoundingClientRect();
    return { x: v.x - r.left, y: v.y - r.top };
  }

  private outline(appState: AppState, box: Box, className: string): HTMLElement {
    const a = this.toLocal(appState, box.x, box.y);
    const b = this.toLocal(appState, box.x + box.width, box.y + box.height);
    const pad = PAD;
    const div = document.createElement('div');
    div.className = `pm-drawing-comment-area ${className}`;
    Object.assign(div.style, {
      left: `${a.x - pad}px`,
      top: `${a.y - pad}px`,
      width: `${b.x - a.x + 2 * pad}px`,
      height: `${b.y - a.y + 2 * pad}px`,
    });
    return div;
  }

  private draw(): void {
    const api = this.deps.api();
    const path = this.deps.path();
    if (!api || !path) return;
    const appState = api.getAppState();
    const scene = api.getSceneElementsIncludingDeleted();
    const focused = this.deps.ui.focusedThread();
    const children: HTMLElement[] = [];
    for (const t of this.threads) {
      const place = t.anchor.drawing!;
      if (t.resolved && t.id !== focused) continue;
      const { box, gone } = this.where(place, scene);
      if (t.id === focused) children.push(this.outline(appState, box, 'is-focused'));
      // At the top right corner of what it is on.
      // Outside its top right corner, the bubble's tail at the corner of its outline.
      const corner = this.toLocal(appState, box.x + box.width, box.y);
      const at = { x: corner.x + PAD, y: corner.y - PAD };
      const pin = document.createElement('button');
      pin.type = 'button';
      pin.className = `pm-drawing-comment-pin${t.id === focused ? ' is-focused' : ''}${gone ? ' is-gone' : ''}${t.resolved ? ' is-resolved' : ''}`;
      const first = t.comments[0];
      pin.title = `${place.label}${first ? `\n${first.author}: ${first.body}` : ''}${gone ? '\n(What it was on was deleted.)' : ''}`;
      pin.style.left = `${at.x}px`;
      pin.style.top = `${at.y}px`;
      pin.append(createIcon('message-square', 14));
      if (t.comments.length > 1) {
        const n = document.createElement('span');
        n.className = 'pm-drawing-comment-count';
        n.textContent = String(t.comments.length);
        pin.append(n);
      }
      pin.addEventListener('pointerdown', (e) => e.stopPropagation());
      pin.addEventListener('click', (e) => {
        e.stopPropagation();
        this.deps.ui.showThread(path, t.id);
      });
      children.push(pin);
    }
    if (this.pending) children.push(this.outline(appState, this.pending, 'is-pending'));
    if (this.marking) {
      const { from, to } = this.marking;
      const box = {
        x: Math.min(from.x, to.x),
        y: Math.min(from.y, to.y),
        width: Math.abs(to.x - from.x),
        height: Math.abs(to.y - from.y),
      };
      children.push(this.outline(appState, box, 'is-pending'));
    }
    this.overlay.replaceChildren(...children);
  }

  /** Comments on what is selected; without a selection, the comment tool marks an area. */
  addComment(): void {
    if (!this.commentOnSelection()) this.setMarking(!this.marks);
  }

  /** Opens the comment box beside the selected elements. False when nothing is selected. */
  commentOnSelection(): boolean {
    const api = this.deps.api();
    if (!api) return false;
    const all = api.getSceneElements();
    const chosen = selectedElements(all, api.getAppState().selectedElementIds);
    if (!chosen.length) return false;
    this.setMarking(false);
    const box = boxOf(chosen);
    this.compose(
      {
        elements: chosen.map((e) => e.id),
        ...box,
        label: placeLabel(chosen, all),
      },
      box,
    );
    return true;
  }

  setMarking(on: boolean): void {
    if (on === this.marks) return;
    this.marks = on;
    this.marking = undefined;
    this.overlay.classList.toggle('is-marking', on);
    this.markChanged.fire(on);
    this.layout();
  }

  private compose(place: DrawingPlace, box: Box): void {
    const api = this.deps.api();
    const path = this.deps.path();
    if (!api || !path) return;
    // A box open here goes first (its closing would take the new place's outline along).
    this.composing?.close();
    const appState = api.getAppState();
    const topRight = sceneCoordsToViewportCoords(
      { sceneX: box.x + box.width, sceneY: box.y },
      appState,
    );
    const bottomLeft = sceneCoordsToViewportCoords(
      { sceneX: box.x, sceneY: box.y + box.height },
      appState,
    );
    // Beside the place, or under it where there is no room beside it (the box is 320 wide).
    const at =
      topRight.x + 12 + 330 <= window.innerWidth
        ? { x: topRight.x + 12, y: topRight.y }
        : { x: bottomLeft.x, y: bottomLeft.y + 12 };
    this.pending = box;
    this.layout();
    this.composing = this.deps.ui.composeOnDrawing(path, place, at, {
      onClose: () => {
        this.composing = undefined;
        this.pending = undefined;
        this.layout();
      },
    });
  }

  private readonly onPointerDown = (e: PointerEvent) => {
    const api = this.deps.api();
    if (!this.marks || !api || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const scene = (ev: PointerEvent) => {
      const p = viewportCoordsToSceneCoords(
        { clientX: ev.clientX, clientY: ev.clientY },
        api.getAppState(),
      );
      return { x: p.x, y: p.y };
    };
    const from = scene(e);
    this.marking = { from, to: from };
    this.overlay.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      if (!this.marking) return;
      this.marking.to = scene(ev);
      this.layout();
    };
    const up = (ev: PointerEvent) => {
      this.overlay.removeEventListener('pointermove', move);
      this.overlay.removeEventListener('pointerup', up);
      this.overlay.removeEventListener('pointercancel', up);
      const marked = this.marking;
      this.marking = undefined;
      this.setMarking(false);
      if (!marked || ev.type === 'pointercancel') return;
      const to = scene(ev);
      // Hardly moved: a point, not an area.
      const zoom = api.getAppState().zoom.value;
      const tiny =
        Math.abs(to.x - marked.from.x) * zoom < 4 && Math.abs(to.y - marked.from.y) * zoom < 4;
      const box = tiny
        ? { x: marked.from.x, y: marked.from.y, width: 0, height: 0 }
        : {
            x: Math.min(marked.from.x, to.x),
            y: Math.min(marked.from.y, to.y),
            width: Math.abs(to.x - marked.from.x),
            height: Math.abs(to.y - marked.from.y),
          };
      const all = api.getSceneElements();
      this.compose({ elements: [], ...box, label: placeLabel([], all, box) }, box);
    };
    this.overlay.addEventListener('pointermove', move);
    this.overlay.addEventListener('pointerup', up);
    this.overlay.addEventListener('pointercancel', up);
  };

  private readonly onKey = (e: KeyboardEvent) => {
    // ⌘/Ctrl+Alt+M, as in a note: before the drawing, which takes any M for its math mode.
    const mod = /mac/i.test(navigator.platform) ? e.metaKey : e.ctrlKey;
    const target = e.target as Node | null;
    if (
      mod &&
      e.altKey &&
      !e.shiftKey &&
      e.code === 'KeyM' &&
      target &&
      this.host.contains(target) &&
      !(target as Element).closest?.('.pm-comment-popover')
    ) {
      e.preventDefault();
      e.stopPropagation();
      this.addComment();
      return;
    }
    // Escape ends the comment tool of the drawing on screen, not of one in a tab behind.
    if (this.marks && e.key === 'Escape' && this.host.offsetParent !== null) {
      e.preventDefault();
      e.stopPropagation();
      this.setMarking(false);
    }
  };

  /** Brings the drawing to a place commented on. */
  reveal(place: DrawingPlace): void {
    const api = this.deps.api();
    if (!api) return;
    const ids = new Set(place.elements);
    const els = api.getSceneElements().filter((e) => ids.has(e.id));
    const pad = 40;
    api.setViewport({
      target: els.length
        ? els
        : {
            x: place.x - pad,
            y: place.y - pad,
            width: place.width + 2 * pad,
            height: place.height + 2 * pad,
          },
      fit: 'scale-down',
      animation: true,
    });
    this.layout();
  }
}
