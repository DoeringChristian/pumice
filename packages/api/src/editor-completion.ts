import type { CompletionSource } from '@codemirror/autocomplete';
import {
  Facet,
  MapMode,
  Prec,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type TransactionSpec,
} from '@codemirror/state';
import { EditorView } from '@codemirror/view';

/**
 * Suggestions while typing in the markdown editor. A plugin adds a source with
 * `Editor.registerExtension(() => editorCompletions.of(source))`; the editor asks the sources
 * in order and shows the suggestions of the first that has any (use `Prec.high` to be asked
 * before the others).
 */
export const editorCompletions = Facet.define<CompletionSource>();

/** What may follow a reference directly: no space is put in front of it. */
const FOLLOWS_DIRECTLY = /^[ \t.,;:!?)\]}*_~`'"”’»|]/;
/** What, typed right behind a reference, takes the place of the space put there. */
const TAKES_THE_SPACE = /^[.,;:!?)\]} ]$/;

const spaced = StateEffect.define<null>();

/** Where the space behind a reference just completed is, while it is still the next thing typed over. */
const spaceBehind = StateField.define<number | null>({
  create: () => null,
  update(at, tr) {
    if (tr.effects.some((e) => e.is(spaced))) {
      const { head, empty } = tr.state.selection.main;
      return empty && tr.state.sliceDoc(head - 1, head) === ' ' ? head - 1 : null;
    }
    if (at === null) return null;
    // Anything that moves the cursor (typing, deleting, a click, undo) ends it. Changes that
    // leave the cursor be (a reference rewritten by label, an edit from another device) only
    // move it along.
    if (tr.selection) return null;
    return tr.docChanged ? tr.changes.mapPos(at, 1, MapMode.TrackDel) : at;
  },
});

/**
 * Typing `text` over `from..to` right behind a completed reference: the change that puts it in
 * place of the space there, or null when it goes in as typed.
 */
export function typedBehindReference(
  state: EditorState,
  from: number,
  to: number,
  text: string,
): TransactionSpec | null {
  const at = state.field(spaceBehind, false);
  const sel = state.selection.main;
  if (
    at == null ||
    from !== to ||
    from !== at + 1 ||
    !sel.empty ||
    sel.head !== from ||
    state.sliceDoc(at, from) !== ' ' ||
    !TAKES_THE_SPACE.test(text)
  )
    return null;
  return {
    changes: { from: at, to: from, insert: text },
    selection: { anchor: at + text.length },
    userEvent: 'input.type',
    scrollIntoView: true,
  };
}

/**
 * Behind a completed reference (`@key`, `@fig-a`, `[[Note]]`) goes a space to write on, and a
 * full stop, comma, closing bracket or space typed next takes its place.
 */
export const referenceSpacing: Extension = [
  spaceBehind,
  Prec.high(
    EditorView.inputHandler.of((view, from, to, text) => {
      // (What an input method is composing is its own.)
      if (view.composing || view.compositionStarted) return false;
      const spec = typedBehindReference(view.state, from, to, text);
      if (spec) view.dispatch(spec);
      return !!spec;
    }),
  ),
];

/**
 * A reference to write in place of a completion, ending at `to`: with a space behind it, unless
 * what follows needs none (a space, punctuation, the end of an emphasis). Dispatch `effects` with
 * the change and put the cursor at its end.
 */
export function completedReference(
  state: EditorState,
  text: string,
  to: number,
): { insert: string; effects: StateEffect<unknown>[] } {
  if (FOLLOWS_DIRECTLY.test(state.sliceDoc(to, to + 1))) return { insert: text, effects: [] };
  return { insert: `${text} `, effects: [spaced.of(null)] };
}
