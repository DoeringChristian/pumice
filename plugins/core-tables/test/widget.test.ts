import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { EditorView, type DecorationSet, type WidgetType } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { tableEditing } from '../src/widget';

const table = (cell: string) => `| a | b |\n|---|---|\n| ${cell} | 2 |`;

const state = (doc: string) =>
  EditorState.create({
    doc,
    extensions: [
      markdown({ base: markdownLanguage }),
      tableEditing({
        renderInline: (text) => text,
        showMenu: () => {},
        openLink: () => {},
        sourceMode: () => false,
        formatOnLeave: () => false,
      }),
    ],
  });

const widgets = (s: EditorState): WidgetType[] => {
  const out: WidgetType[] = [];
  for (const set of s.facet(EditorView.decorations))
    if (typeof set !== 'function')
      (set as DecorationSet).between(0, s.doc.length, (_from, _to, deco) => {
        if (deco.spec.widget) out.push(deco.spec.widget as WidgetType);
      });
  return out;
};

describe('a drawn table', () => {
  const doc = `Some text.\n\n${table('one')}\n\n${table('two')}\n`;

  it('is kept as it is when text above it is typed or deleted', () => {
    const before = state(doc);
    const after = before.update({ changes: { from: 3, to: 4 }, userEvent: 'delete' }).state;
    const [a, b] = [widgets(before), widgets(after)];
    expect(b).toHaveLength(2);
    expect(b.map((w, i) => w.eq(a[i]!))).toEqual([true, true]);
  });

  it('is drawn again when its own text changes', () => {
    const before = state(doc);
    const at = doc.indexOf('two');
    const after = before.update({ changes: { from: at, to: at + 1 } }).state;
    const [a, b] = [widgets(before), widgets(after)];
    expect(b.map((w, i) => w.eq(a[i]!))).toEqual([true, false]);
  });
});
