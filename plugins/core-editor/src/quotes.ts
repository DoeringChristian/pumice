import { syntaxTree } from '@codemirror/language';
import { Prec, type EditorState, type Extension, type TransactionSpec } from '@codemirror/state';
import { keymap, type EditorView } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { MARKER } from './lists';

/**
 * Editing quotes and callouts: Enter on an empty quoted line ends the quote, as it ends a
 * list; Shift+Enter goes on in it (a new paragraph of the quote).
 */

// A quote in a quote may stand up to three spaces further in than the space behind a mark
// (`>  > `); four would make it code.

/** A line that is nothing but the marks of quotes, `> ` or `> > `: what is outside the last. */
const EMPTY_QUOTED = /^([ \t]*(?:>[ \t]? {0,3})*)>[ \t]*$/;
/** The marks a quoted line begins with (and the indentation in front of them). */
const QUOTE_MARKS = /^[ \t]*(?:>[ \t]? {0,3})*>[ \t]?/;

/** The quote `pos` is in, if a quote is what it is in most closely (not a list or code in one). */
function quoteAt(state: EditorState, pos: number): { from: number } | null {
  for (
    let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1);
    node;
    node = node.parent
  ) {
    if (node.name === 'Blockquote') return node;
    if (/^(ListItem|FencedCode|CodeBlock|HTMLBlock|FrontMatter)$/.test(node.name)) return null;
  }
  return null;
}

/**
 * Enter on an empty line of a quote: the quote ends there, with the empty line markdown needs
 * behind it (text right below a quote would still be part of it). In a quote in a quote, the
 * inner one ends.
 */
export function leaveQuote(state: EditorState): TransactionSpec | null {
  // (With several cursors the usual Enter, which serves them all.)
  if (state.selection.ranges.length > 1) return null;
  const sel = state.selection.main;
  if (!sel.empty) return null;
  const line = state.doc.lineAt(sel.head);
  const m = EMPTY_QUOTED.exec(line.text);
  if (!m) return null;
  const outer = m[1]!;
  // From behind the last mark only.
  if (sel.head - line.from <= outer.length) return null;
  const quote = quoteAt(state, line.to);
  if (!quote) return null;
  // The first line of the quote: only its marks go.
  if (quote.from >= line.from)
    return {
      changes: { from: line.from, to: line.to, insert: outer },
      selection: { anchor: line.from + outer.length },
      userEvent: 'input',
      scrollIntoView: true,
    };
  // An empty quoted line above (a paragraph break that led nowhere) goes too.
  let from = line.from;
  if (line.number > 1) {
    const above = state.doc.line(line.number - 1);
    const a = EMPTY_QUOTED.exec(above.text);
    if (a && a[1]!.trimEnd() === outer.trimEnd() && quote.from < above.from) from = above.from;
  }
  const insert = `${outer.trimEnd()}${state.lineBreak}${outer}`;
  return {
    changes: { from, to: line.to, insert },
    selection: { anchor: from + state.toText(insert).length },
    userEvent: 'input',
    scrollIntoView: true,
  };
}

/** Shift+Enter in a quote: a new line of the same quote (an empty one parts its paragraphs). */
export function newlineInQuote(state: EditorState): TransactionSpec | null {
  if (state.selection.ranges.length > 1) return null;
  const sel = state.selection.main;
  const line = state.doc.lineAt(sel.from);
  if (state.doc.lineAt(sel.to).number !== line.number) return null;
  // A quote may begin on the line of a list item (`- > `): the item goes on as indentation.
  const item = MARKER.exec(line.text);
  const offset = item ? item[0].length : 0;
  const marks = QUOTE_MARKS.exec(line.text.slice(offset))?.[0];
  if (!marks || sel.from - line.from < offset + marks.trimEnd().length) return null;
  if (!quoteAt(state, line.to)) return null;
  const spaced = /[ \t]$/.test(marks) ? marks : `${marks} `;
  // (The item's text begins behind the spaces after its marker, up to four of them.)
  const lead = item ? item[1]! + ' '.repeat(item[2]!.length) + item[3]! : '';
  const next = lead + spaced;
  // On a line of nothing but marks, no space is left behind them.
  const bare = !item && EMPTY_QUOTED.test(line.text);
  const from = bare ? line.from + marks.trimEnd().length : sel.from;
  const to = bare ? line.to : sel.to;
  const insert = state.lineBreak + next;
  return {
    changes: { from, to, insert },
    selection: { anchor: from + state.toText(insert).length },
    userEvent: 'input',
    scrollIntoView: true,
  };
}

const run = (command: (state: EditorState) => TransactionSpec | null) => (view: EditorView) => {
  if (view.state.readOnly) return false;
  const spec = command(view.state);
  if (spec) view.dispatch(spec);
  return !!spec;
};

export function quoteEditing(): Extension {
  return Prec.high(
    keymap.of([
      { key: 'Enter', run: run(leaveQuote) },
      { key: 'Shift-Enter', run: run(newlineInQuote) },
    ]),
  );
}
