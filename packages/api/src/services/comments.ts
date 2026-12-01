import type { VaultPath } from '@pumice/platform';
import type { Event } from '../lifecycle';
import { defineService } from '../service';

/** Where a comment thread points: the quoted text, its context and last offset (docs/plan/09). */
export interface CommentAnchor {
  exact: string;
  prefix: string;
  suffix: string;
  start: number;
  /** In a drawing: what the comment is on, instead of text (`exact` is empty then). */
  drawing?: DrawingPlace;
  /** In a PDF: the highlight the comment is on, instead of text (`exact` is empty then). */
  pdf?: PdfPlace;
}

/** What a comment in a PDF is on: one of its highlights. */
export interface PdfPlace {
  /** The id of the highlight (an annotation of the PDF). */
  annotation: string;
  /** Page index, starting at 0. */
  page: number;
  /** The highlighted text, to show with the thread. */
  label: string;
}

/** Where a thread that is not on text is: in a drawing, or on a PDF's highlight. */
export type CommentPlace = { drawing: DrawingPlace } | { pdf: PdfPlace };

/** What a comment in a drawing is on: some of its elements, or an area of it. */
export interface DrawingPlace {
  /** Ids of the elements commented on; none for an area. */
  elements: string[];
  /** In drawing coordinates: the area, or the box around the elements when commented on. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** What is there, in a few words (the texts of the elements), to show with the thread. */
  label: string;
}

export interface CommentEntry {
  id: string;
  author: string;
  body: string;
  /** ISO timestamps. */
  created: string;
  edited?: string;
  /** Written but not sent yet: an agent it addresses has not been asked. */
  draft?: boolean;
}

export interface CommentThread {
  id: string;
  anchor: CommentAnchor;
  resolved: boolean;
  comments: CommentEntry[];
}

/** A thread with its current position in the note (null: the quoted text is gone). */
export interface LocatedThread extends CommentThread {
  range: { from: number; to: number } | null;
}

export interface CommentsApi {
  /** Threads of a note in document order (detached ones last). */
  threads(path: VaultPath): Promise<LocatedThread[]>;
  /** Starts a thread on `from`..`to` of the note's current text. */
  addThread(
    path: VaultPath,
    range: { from: number; to: number },
    body: string,
    author?: string,
  ): Promise<CommentThread>;
  /** Starts a thread on a place that is not text: in a drawing, or on a PDF's highlight. */
  addPlacedThread(
    path: VaultPath,
    place: CommentPlace,
    body: string,
    author?: string,
    opts?: { draft?: boolean; created?: string },
  ): Promise<CommentThread>;
  /** Starts a thread on a place in a drawing. */
  addDrawingThread(
    path: VaultPath,
    place: DrawingPlace,
    body: string,
    author?: string,
    opts?: { draft?: boolean },
  ): Promise<CommentThread>;
  reply(path: VaultPath, threadId: string, body: string, author?: string): Promise<CommentEntry>;
  editComment(path: VaultPath, threadId: string, commentId: string, body: string): Promise<void>;
  deleteComment(path: VaultPath, threadId: string, commentId: string): Promise<void>;
  setResolved(path: VaultPath, threadId: string, resolved: boolean): Promise<void>;
  deleteThread(path: VaultPath, threadId: string): Promise<void>;
  /** Fires with the note whose comments changed. */
  readonly onDidChange: Event<VaultPath>;
}

/**
 * Who a comment addresses with an `@mention` of an agent: `@agent` (the default one) or an
 * agent by name (`@chatgpt`, `@claude`, `@codex`, `@gemini`). Undefined when it mentions none.
 */
export function agentMention(
  body: string,
  /** Further names that can be addressed (the open chats). */
  names: readonly string[] = [],
): string | undefined {
  const known = new Set(['agent', 'assistant', 'chatgpt', 'claude', 'codex', 'gemini', ...names]);
  for (const m of body.matchAll(/(?:^|[\s(])@([\w-]+)/g)) {
    const name = m[1]!.toLowerCase().replace(/-+$/, '');
    if (known.has(name)) return name;
  }
  return undefined;
}

export const Comments = defineService<CommentsApi>('core.comments');

/** The comment box and the panel, for views other than the note editor (drawings). */
export interface CommentsUiApi {
  /**
   * Opens the comment box at a point of the window (client coordinates) for a place in a
   * drawing (closing one that is open). `onClose` is called once when it goes away, sent or
   * not; `close()` takes it away, keeping what was written as a draft.
   */
  composeOnDrawing(
    path: VaultPath,
    place: DrawingPlace,
    at: { x: number; y: number },
    opts?: { onClose?(): void },
  ): { close(): void };
  /** The comment box at a point of the window, for a highlight of a PDF (as for a drawing). */
  composeOnPdf(
    path: VaultPath,
    place: PdfPlace,
    at: { x: number; y: number },
    opts?: { onClose?(): void },
  ): { close(): void };
  /** Shows a thread in the comments panel, selected. */
  showThread(path: VaultPath, threadId: string): void;
  /** The thread selected in the comments panel. */
  focusedThread(): string | undefined;
  readonly onDidFocusThread: Event<string | undefined>;
}

export const CommentsUi = defineService<CommentsUiApi>('core.comments.ui');
