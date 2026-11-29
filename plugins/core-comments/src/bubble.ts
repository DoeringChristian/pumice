import { StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, showTooltip, type Tooltip } from '@codemirror/view';
import type { AgentMention, EditorExtensionContext, VaultPath } from '@pumice/api';
import { createIcon } from '@pumice/ui';
import { commentBox } from './comment-box';

/**
 * Commenting where the text is: selecting text shows a small comment button next to it, and
 * the comment is written in a box right there (docs/plan/09). `@agent` in the comment hands it
 * to the assistant.
 */

export interface BubbleDeps {
  /** Comment mode: selecting text opens the comment box right away. */
  commentMode(): boolean;
  /** Whether comments can be sent to an agent (shows the hint and the shortcut button). */
  agentAvailable(): boolean;
  /** The chats and agents a comment can address with `@…`. */
  mentions(): AgentMention[];
  /**
   * The agent a new comment addresses unless the user takes it out (the one last written to),
   * or undefined if comments go to nobody by default.
   */
  defaultAgent(): string | undefined;
  /** The chat that would answer a comment with this text on `range` (undefined: nobody). */
  recipient(
    path: VaultPath,
    range: { from: number; to: number },
    body: string,
  ): Promise<string | undefined>;
  submit(path: VaultPath, range: { from: number; to: number }, body: string): Promise<void>;
  /**
   * Copies where the selection is, with its text, for pasting to an agent (absent where the
   * app cannot: without the links plugin). Resolves to whether it did.
   */
  copyLocation?(): Promise<boolean>;
  /** Keeps what was written when the box is left without sending it. */
  saveDraft(path: VaultPath, range: { from: number; to: number }, body: string): Promise<void>;
}

/** Opens the comment box for a range (null closes it). */
/** A range the comment box is open for; `above`: the box stands over its end, not under it. */
export interface ComposerRange {
  from: number;
  to: number;
  above?: boolean;
}

export const openComposer = StateEffect.define<ComposerRange | null>();
const setDragging = StateEffect.define<boolean>();

interface BubbleState {
  composer: ComposerRange | null;
  /**
   * Stands for this opening of the box: its range moves with the text, the box stays (the
   * editor keeps a tooltip whose `create` is the same, and makes a new, empty one otherwise).
   */
  opened: object | null;
  /** A mouse selection is in progress: the button waits until it ends. */
  dragging: boolean;
}

const bubbleField = StateField.define<BubbleState>({
  create: () => ({ composer: null, opened: null, dragging: false }),
  update(value, tr) {
    let { composer, opened, dragging } = value;
    if (composer && tr.docChanged) {
      composer = {
        ...composer,
        from: tr.changes.mapPos(composer.from, 1),
        to: tr.changes.mapPos(composer.to, -1),
      };
      if (composer.to < composer.from) composer = null;
    }
    for (const e of tr.effects) {
      if (e.is(openComposer)) {
        composer = e.value;
        opened = e.value ? {} : null;
      }
      if (e.is(setDragging)) dragging = e.value;
    }
    if (!composer) opened = null;
    return composer === value.composer && dragging === value.dragging && opened === value.opened
      ? value
      : { composer, opened, dragging };
  },
});

function composerDom(
  view: EditorView,
  range: ComposerRange,
  deps: BubbleDeps,
  path: () => VaultPath | undefined,
): HTMLElement {
  // The range as it is now (the note may have changed while the box was open).
  const current = () => view.state.field(bubbleField).composer ?? range;
  const box = commentBox({
    agentAvailable: deps.agentAvailable,
    mentions: deps.mentions,
    defaultAgent: deps.defaultAgent,
    recipient: (body) => {
      const p = path();
      return p === undefined ? Promise.resolve(undefined) : deps.recipient(p, current(), body);
    },
    submit: async (body) => {
      const p = path();
      if (p !== undefined) await deps.submit(p, current(), body);
    },
    saveDraft: (body) => {
      const p = path();
      if (p !== undefined) void deps.saveDraft(p, current(), body);
    },
    close: (refocus) => {
      view.dispatch({ effects: openComposer.of(null) });
      if (refocus) view.focus();
    },
  });
  // Over a picture's corner it reaches back over the picture, to stand at its comment button.
  if (range.above) box.classList.add('is-over-media');
  return box;
}

const creates = new WeakMap<object, Tooltip['create']>();
/** The same `create` for as long as the box is open. */
function createFor(opened: object, create: Tooltip['create']): Tooltip['create'] {
  let known = creates.get(opened);
  if (!known) creates.set(opened, (known = create));
  return known;
}

function tooltips(
  state: EditorState,
  deps: BubbleDeps,
  path: () => VaultPath | undefined,
): readonly Tooltip[] {
  const { composer, opened, dragging } = state.field(bubbleField);
  if (composer && opened) {
    return [
      {
        pos: composer.to,
        // For a picture or video: over its top right corner, where its comment button is
        // (under its end is the far corner of the picture).
        above: !!composer.above,
        arrow: false,
        create: createFor(opened, (view) => ({ dom: composerDom(view, composer, deps, path) })),
      },
    ];
  }
  const sel = state.selection.main;
  if (sel.empty || dragging || path() === undefined) return [];
  return [
    {
      pos: sel.head,
      above: sel.head < sel.anchor,
      arrow: false,
      create: (view) => {
        const make = (icon: string, title: string, run: (button: HTMLButtonElement) => void) => {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'pm-comment-bubble';
          button.title = title;
          button.setAttribute('aria-label', title);
          button.append(createIcon(icon, 15));
          // mousedown: act before the editor sees the click and drops the selection.
          button.addEventListener('mousedown', (e) => {
            e.preventDefault();
            run(button);
          });
          return button;
        };
        const dom = document.createElement('div');
        dom.className = 'pm-selection-actions';
        dom.append(
          make('message-square-plus', 'Comment on the selection', () => {
            const s = view.state.selection.main;
            view.dispatch({ effects: openComposer.of({ from: s.from, to: s.to }) });
          }),
        );
        if (deps.copyLocation)
          dom.append(
            make(
              'map-pin',
              'Copy where this is, for an agent (file:line:column and the text)',
              (button) =>
                void deps.copyLocation!().then((ok) => {
                  if (!ok) return;
                  // Shows for a moment that it did.
                  button.replaceChildren(createIcon('check', 15));
                  button.classList.add('is-done');
                  setTimeout(() => {
                    button.replaceChildren(createIcon('map-pin', 15));
                    button.classList.remove('is-done');
                  }, 1200);
                }),
            ),
          );
        return { dom };
      },
    },
  ];
}

const pending = Decoration.mark({ class: 'pm-comment-mark is-active' });
function markSet(from: number, to: number) {
  return Decoration.set([pending.range(from, to)]);
}

export function commentBubble(deps: BubbleDeps, ctx: EditorExtensionContext): Extension {
  const path = () => ctx.path();
  return [
    bubbleField,
    showTooltip.computeN([bubbleField, 'selection'], (state) => tooltips(state, deps, path)),
    EditorView.decorations.compute([bubbleField], (state) => {
      const c = state.field(bubbleField).composer;
      return c && c.to > c.from ? markSet(c.from, c.to) : Decoration.none;
    }),
    EditorView.domEventHandlers({
      mousedown(event, view) {
        if (event.button !== 0) return false;
        view.dispatch({ effects: setDragging.of(true) });
        const done = () => {
          window.removeEventListener('mouseup', done, true);
          // After the editor has set the final selection.
          setTimeout(() => {
            const sel = view.state.selection.main;
            view.dispatch({
              effects: [
                setDragging.of(false),
                ...(deps.commentMode() && !sel.empty && !view.state.field(bubbleField).composer
                  ? [openComposer.of({ from: sel.from, to: sel.to })]
                  : []),
              ],
            });
          });
        };
        window.addEventListener('mouseup', done, true);
        return false;
      },
    }),
  ];
}
