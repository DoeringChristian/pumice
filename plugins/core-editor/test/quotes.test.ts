import { markdown } from '@codemirror/lang-markdown';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState, type TransactionSpec } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { leaveQuote, newlineInQuote } from '../src/quotes';

/** `|` marks the cursor. */
function at(doc: string): EditorState {
  const head = doc.indexOf('|');
  const state = EditorState.create({
    doc: doc.replace('|', ''),
    selection: EditorSelection.cursor(head),
    extensions: markdown(),
  });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return state;
}

function after(doc: string, command: (s: EditorState) => TransactionSpec | null): string | null {
  const state = at(doc);
  const spec = command(state);
  if (!spec) return null;
  const next = state.update(spec).state;
  const d = next.doc.toString();
  const h = next.selection.main.head;
  return `${d.slice(0, h)}|${d.slice(h)}`;
}

describe('Enter on an empty line of a quote', () => {
  it('ends the quote, with the empty line that ends it in markdown', () => {
    expect(after('> a\n> |', leaveQuote)).toBe('> a\n\n|');
    expect(after('> a\n>|', leaveQuote)).toBe('> a\n\n|');
    expect(after('> a\n> |\n\nNext', leaveQuote)).toBe('> a\n\n|\n\nNext');
  });

  it('ends a callout the same way', () => {
    expect(after('> [!note] Title\n> Body\n> |', leaveQuote)).toBe('> [!note] Title\n> Body\n\n|');
  });

  it('ends only the inner one of a quote in a quote', () => {
    expect(after('> > a\n> > |', leaveQuote)).toBe('> > a\n>\n> |');
  });

  it('knows a quote in a quote that stands further in', () => {
    expect(after('>  > a\n>  > |', leaveQuote)).toBe('>  > a\n>\n>  |');
    expect(after('>    > a\n>    > |', leaveQuote)).toBe('>    > a\n>\n>    |');
  });

  it('ends a quote in a list item, leaving the item', () => {
    expect(after('- item\n\n  > a\n  > |', leaveQuote)).toBe('- item\n\n  > a\n\n  |');
  });

  it('takes an empty quoted line above along', () => {
    expect(after('> a\n>\n> |', leaveQuote)).toBe('> a\n\n|');
  });

  it('just takes the marks away on a quote of nothing yet', () => {
    expect(after('Text\n\n> |', leaveQuote)).toBe('Text\n\n|');
  });

  it('is the usual Enter elsewhere', () => {
    // Text on the line, the cursor in front of the mark, a list in the quote, code.
    expect(after('> a|', leaveQuote)).toBeNull();
    expect(after('> a\n|> ', leaveQuote)).toBeNull();
    expect(after('> - a\n> - |', leaveQuote)).toBeNull();
    expect(after('```\n> a\n> |\n```', leaveQuote)).toBeNull();
    expect(after('plain\n|', leaveQuote)).toBeNull();
  });
});

describe('with several cursors', () => {
  it('leaves Enter and Shift+Enter to the usual commands, which serve them all', () => {
    const state = EditorState.create({
      doc: '> a\n> \n> b\n> ',
      selection: EditorSelection.create([EditorSelection.cursor(6), EditorSelection.cursor(13)]),
      extensions: [markdown(), EditorState.allowMultipleSelections.of(true)],
    });
    ensureSyntaxTree(state, state.doc.length, 5000);
    expect(leaveQuote(state)).toBeNull();
    expect(newlineInQuote(state)).toBeNull();
  });
});

describe('Shift+Enter in a quote', () => {
  it('goes on in the quote', () => {
    expect(after('> a|', newlineInQuote)).toBe('> a\n> |');
    expect(after('> [!tip] Title|', newlineInQuote)).toBe('> [!tip] Title\n> |');
    expect(after('> > a|', newlineInQuote)).toBe('> > a\n> > |');
    expect(after('>a|', newlineInQuote)).toBe('>a\n> |');
  });

  it('goes on in a quote in a quote that stands further in', () => {
    expect(after('>  > a|', newlineInQuote)).toBe('>  > a\n>  > |');
    expect(after('>    > a|', newlineInQuote)).toBe('>    > a\n>    > |');
    // Five spaces in: code in the quote, where Shift+Enter is the usual one.
    expect(after('>     > a|', newlineInQuote)).toBeNull();
  });

  it('goes on in a quote that begins on the line of a list item', () => {
    expect(after('- > a|', newlineInQuote)).toBe('- > a\n  > |');
    expect(after('10. > a|', newlineInQuote)).toBe('10. > a\n    > |');
    // With more space behind the marker, the item's text (and the quote) begins further in.
    expect(after('-  > a|', newlineInQuote)).toBe('-  > a\n   > |');
    expect(after('-   > a|', newlineInQuote)).toBe('-   > a\n    > |');
    const twice = after(after('- > a|', newlineInQuote)!, newlineInQuote);
    expect(twice).toBe('- > a\n  >\n  > |');
    // And Enter on its empty line ends the quote, in the item.
    expect(after('- > a\n  > |', leaveQuote)).toBe('- > a\n\n  |');
  });

  it('parts paragraphs on an empty line, with no space left behind', () => {
    expect(after('> a\n> |', newlineInQuote)).toBe('> a\n>\n> |');
  });

  it('is the usual Shift+Enter elsewhere', () => {
    expect(after('plain|', newlineInQuote)).toBeNull();
    expect(after('```\n> a|\n```', newlineInQuote)).toBeNull();
  });
});

describe('with Windows line breaks', () => {
  const crlf = (doc: string, head: number) => {
    const state = EditorState.create({
      doc,
      selection: EditorSelection.cursor(head),
      extensions: [markdown(), EditorState.lineSeparator.of('\r\n')],
    });
    ensureSyntaxTree(state, state.doc.length, 5000);
    return state;
  };

  it('puts the cursor at the end of what it wrote, also at the end of the note', () => {
    let state = crlf('> a\r\n> ', 5);
    state = state.update(leaveQuote(state)!).state;
    expect(state.sliceDoc()).toBe('> a\r\n\r\n');
    expect(state.selection.main.head).toBe(state.doc.length);
    state = crlf('> a', 3);
    state = state.update(newlineInQuote(state)!).state;
    expect(state.sliceDoc()).toBe('> a\r\n> ');
    expect(state.selection.main.head).toBe(state.doc.length);
  });
});
