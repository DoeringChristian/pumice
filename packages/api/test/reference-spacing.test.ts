import { EditorSelection, EditorState, type TransactionSpec } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { completedReference, referenceSpacing, typedBehindReference } from '../src';

/** `|` marks the cursor; `[`..`]` what the completion replaces. */
function completing(doc: string, text: string) {
  const from = doc.indexOf('[');
  const to = doc.indexOf(']') - 1;
  const plain = doc.replace('[', '').replace(']', '');
  let state = EditorState.create({
    doc: plain,
    selection: EditorSelection.cursor(to),
    extensions: referenceSpacing,
  });
  const { insert, effects } = completedReference(state, text, to);
  state = state.update({
    changes: { from, to, insert },
    selection: { anchor: from + insert.length },
    effects,
    userEvent: 'input.complete',
  }).state;
  return state;
}

/** Types `text` at the cursor as the editor would, through the reference spacing. */
function type(state: EditorState, text: string): EditorState {
  const head = state.selection.main.head;
  const spec: TransactionSpec = typedBehindReference(state, head, head, text) ?? {
    changes: { from: head, insert: text },
    selection: { anchor: head + text.length },
    userEvent: 'input.type',
  };
  return state.update(spec).state;
}

const shown = (s: EditorState) => {
  const d = s.doc.toString();
  const h = s.selection.main.head;
  return `${d.slice(0, h)}|${d.slice(h)}`;
};

describe('the space behind a completed reference', () => {
  it('is put behind it, to write on', () => {
    expect(shown(completing('See [@fig]in the end', '@fig-a'))).toBe('See @fig-a |in the end');
    expect(shown(completing('See [@fig]', '@fig-a'))).toBe('See @fig-a |');
    expect(shown(completing('See [@fig]\nNext', '@fig-a'))).toBe('See @fig-a |\nNext');
  });

  it('is not put in front of a space, punctuation or the end of an emphasis', () => {
    for (const next of [
      ' x',
      '.',
      ',',
      ';',
      ':',
      '!',
      '?',
      ')',
      ']',
      '}',
      '*',
      '_',
      '~',
      '"',
      "'",
      '|',
    ])
      expect(shown(completing(`See [@fig]${next}`, '@fig-a'))).toBe(`See @fig-a|${next}`);
  });

  it('gives way to punctuation or a space typed next', () => {
    for (const p of ['.', ',', ';', ':', '!', '?', ')', ']', '}', ' '])
      expect(shown(type(completing('See [@fig]', '[[#^fig-a]]'), p))).toBe(`See [[#^fig-a]]${p}|`);
  });

  it('stays for anything else typed next', () => {
    const s = type(completing('See [@fig]', '@fig-a'), 'a');
    expect(shown(s)).toBe('See @fig-a a|');
    // And only the first thing typed counts.
    expect(shown(type(s, '.'))).toBe('See @fig-a a.|');
  });

  it('stays once the cursor has moved away and back', () => {
    let s = completing('See [@fig]', '@fig-a');
    const head = s.selection.main.head;
    s = s.update({ selection: { anchor: 0 } }).state;
    s = s.update({ selection: { anchor: head } }).state;
    expect(shown(type(s, '.'))).toBe('See @fig-a .|');
  });

  it('follows changes made elsewhere (by another device)', () => {
    let s = completing('See [@fig]', '@fig-a');
    s = s.update({ changes: { from: 0, insert: 'Now ' } }).state;
    expect(shown(type(s, ','))).toBe('Now See @fig-a,|');
  });

  it('is nothing to undo or to replace once deleted', () => {
    let s = completing('See [@fig]', '@fig-a');
    const head = s.selection.main.head;
    s = s.update({ changes: { from: head - 1, to: head }, userEvent: 'delete.backward' }).state;
    expect(shown(type(s, '.'))).toBe('See @fig-a.|');
    expect(shown(type(type(s, ' '), '.'))).toBe('See @fig-a .|');
  });

  it('stays when the reference is rewritten without moving the cursor', () => {
    let s = completing('See [@fig]', '@fig2');
    // `@fig2` becoming `@fig-loss` once the cursor has left it.
    s = s.update({
      changes: { from: 5, to: 9, insert: 'fig-loss' },
      userEvent: 'input.reference',
    }).state;
    expect(shown(s)).toBe('See @fig-loss |');
    expect(shown(type(s, '.'))).toBe('See @fig-loss.|');
  });

  it('is nothing to replace once undone', () => {
    let s = completing('See [@fig]', '@fig-a');
    s = s.update({
      changes: { from: 4, to: 11, insert: '@fig' },
      selection: { anchor: 8 },
      userEvent: 'undo',
    }).state;
    expect(shown(type(s, '.'))).toBe('See @fig.|');
  });

  it('is gone once a change from elsewhere deletes or replaces it', () => {
    for (const change of [
      { from: 10, to: 11 },
      { from: 9, to: 11, insert: 'b' },
    ]) {
      let s = completing('See [@fig]', '@fig-a');
      s = s.update({ changes: change }).state;
      const head = s.selection.main.head;
      expect(typedBehindReference(s, head, head, '.')).toBeNull();
    }
  });

  it('is still taken when something is put in behind the cursor by another device', () => {
    let s = completing('See [@fig]', '@fig-a');
    s = s.update({ changes: { from: 11, insert: 'then' } }).state;
    expect(shown(s)).toBe('See @fig-a |then');
    expect(shown(type(s, ','))).toBe('See @fig-a,|then');
  });
});
