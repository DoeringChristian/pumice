import { describe, expect, it } from 'vitest';
import { findAll, pageText, piecesOf, textBox } from '../src/search';

const pieces = [
  { str: 'Monte Carlo', hasEOL: true },
  { str: 'integration with ' },
  { str: 'Importance  Sampling.' },
];

describe('finding text in a PDF', () => {
  it('reads a page as one text, a line break as a space', () => {
    const page = pageText(pieces);
    expect(page.text).toBe('Monte Carlo integration with Importance  Sampling.');
    expect(page.starts).toEqual([0, 12, 29]);
  });

  it('finds a query in any case, and over the end of a line', () => {
    const { text } = pageText(pieces);
    expect(findAll(text, 'carlo integration')).toEqual([[6, 23]]);
    expect(findAll(text, 'MONTE')).toEqual([[0, 5]]);
    expect(findAll(text, 'i')).toHaveLength(5);
    expect(findAll(text, '   ')).toEqual([]);
  });

  it('takes runs of white space as one', () => {
    const { text } = pageText(pieces);
    expect(findAll(text, 'importance sampling')).toEqual([[29, 49]]);
    expect(findAll(text, 'importance   sampling')).toEqual([[29, 49]]);
  });

  it('knows which parts of which pieces a match covers', () => {
    const page = pageText(pieces);
    const [[from, to]] = findAll(page.text, 'carlo integration') as [[number, number]];
    expect(piecesOf(page, pieces, from, to)).toEqual([
      { piece: 0, from: 6, to: 11 },
      { piece: 1, from: 0, to: 11 },
    ]);
  });

  it('stops at a limit', () => {
    expect(findAll('a'.repeat(50), 'a', 10)).toHaveLength(10);
  });
});

describe('the box of a match', () => {
  it('runs to the right on an upright page', () => {
    // 10 high, from (100, 200) on its line, 50 long: the middle half.
    expect(textBox([10, 0, 0, -10, 100, 200], 50, 0.25, 0.75)).toEqual({
      left: 112.5,
      top: 190,
      right: 137.5,
      bottom: 202,
    });
  });

  it('runs down the page on a page turned a quarter', () => {
    // The line runs down the screen, its letters stand to the right of it.
    expect(textBox([0, 10, 10, 0, 100, 200], 50, 0, 1)).toEqual({
      left: 98,
      top: 200,
      right: 110,
      bottom: 250,
    });
  });
});
