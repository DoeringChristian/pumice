import { embedSizeCss, parseEmbedSize, parseImageAttributes, withAliasSize } from '@pumice/api';
import { describe, expect, it } from 'vitest';
import { blockSizeEdit, embedAt, sameHeightWidth, snapWidth, rowLayout } from '../src/resize';

describe('embed sizes', () => {
  it('reads them back, also after a caption', () => {
    expect(parseEmbedSize('300')).toMatchObject({ width: 300 });
    expect(parseEmbedSize('640x400')).toMatchObject({ width: 640, height: 400 });
    expect(parseEmbedSize('Figure 1|300')).toMatchObject({ width: 300 });
    expect(parseEmbedSize('Figure 1')).toEqual({});
  });

  it('reads sizes with units', () => {
    expect(parseEmbedSize('50%')).toEqual({ w: { value: 50, unit: '%' } });
    expect(parseEmbedSize('Fig|20em')).toEqual({ w: { value: 20, unit: 'em' } });
    expect(parseEmbedSize('30vwx40vh')).toEqual({
      w: { value: 30, unit: 'vw' },
      h: { value: 40, unit: 'vh' },
    });
    expect(parseEmbedSize('x200').height).toBe(200);
    expect(parseEmbedSize('2.5rem').w).toEqual({ value: 2.5, unit: 'rem' });
    // Not sizes: they stay captions.
    expect(parseEmbedSize('x')).toEqual({});
    expect(parseEmbedSize('50 percent')).toEqual({});
  });

  it('turns a size into CSS: a plain number is a share of the text width', () => {
    expect(embedSizeCss(parseEmbedSize('700')).width).toBe('calc(var(--pm-text-w, 100%) * 1)');
    expect(embedSizeCss(parseEmbedSize('350')).width).toBe('calc(var(--pm-text-w, 100%) * 0.5)');
    expect(embedSizeCss(parseEmbedSize('50%'))).toEqual({
      width: 'calc(var(--pm-text-w, 100%) * 0.5)',
    });
    expect(embedSizeCss(parseEmbedSize('300px'))).toEqual({ width: '300px' });
    // Both plain: the proportions. A height with a unit, or alone: that height.
    expect(embedSizeCss(parseEmbedSize('300x200'))).toEqual({
      width: 'calc(var(--pm-text-w, 100%) * 0.42857)',
      aspectRatio: '300 / 200',
    });
    expect(embedSizeCss(parseEmbedSize('50%x10em'))).toEqual({
      width: 'calc(var(--pm-text-w, 100%) * 0.5)',
      height: '10em',
    });
    expect(embedSizeCss(parseEmbedSize('x200'))).toEqual({ height: '200px' });
    expect(embedSizeCss({})).toEqual({});
  });

  it('reads the attributes pandoc writes after an image', () => {
    expect(parseImageAttributes('{width=50%} and text')).toEqual({ length: 11, size: '50%' });
    expect(parseImageAttributes('{ width=300 height=200 }')).toEqual({
      length: 24,
      size: '300x200',
    });
    expect(parseImageAttributes('{#fig:a .wide height="3cm"}')?.size).toBe('x3cm');
    expect(parseImageAttributes('{width=2inch}')?.size).toBe('2in');
    expect(parseImageAttributes('{.wide}')).toEqual({ length: 7 });
    expect(parseImageAttributes('{}')).toBeUndefined();
    expect(parseImageAttributes('{just text}')).toBeUndefined();
    expect(parseImageAttributes(' {width=50%}')).toBeUndefined();
    expect(withAliasSize('Fig 1|300', '50%')).toBe('Fig 1|50%');
    expect(withAliasSize(undefined, '50%')).toBe('50%');
  });

  it('sets width and height in a frame block', () => {
    const block = '```frame\nfile: [[frames/a/index.html]]\nheight: 200\ntitle: x\n```';
    expect(blockSizeEdit(block, { width: 500, height: 320 })).toBe(
      '```frame\nfile: [[frames/a/index.html]]\nheight: 320\ntitle: x\nwidth: 500\n```',
    );
    expect(blockSizeEdit('```frame\nfile: a\n```\n', { width: 500 })).toBe(
      '```frame\nfile: a\nwidth: 500\n```\n',
    );
    expect(blockSizeEdit('not a block', { width: 1 })).toBe('not a block');
  });

  it('snaps a dragged width to simple fractions of the line', () => {
    expect(snapWidth(352, 700)).toEqual({ name: '1/2', width: 350 });
    expect(snapWidth(180, 700)).toEqual({ name: '1/4', width: 175 });
    expect(snapWidth(240, 700)?.name).toBe('1/3');
    expect(snapWidth(695, 700)?.name).toBe('full');
    expect(snapWidth(290, 700)).toBeUndefined();
  });

  it('finds the embed to remove, with a space beside it', () => {
    const line = 'See ![[a.png|300]] and ![[dir/b.png#x]] here';
    const cut = (offset: number) => {
      const e = embedAt(line, offset)!;
      return [line.slice(0, e.from) + line.slice(e.to), e.target];
    };
    expect(cut(4)).toEqual(['See and ![[dir/b.png#x]] here', 'a.png']);
    expect(cut(23)).toEqual(['See ![[a.png|300]] and here', 'dir/b.png']);
    expect(embedAt('![[a.png]]', 0)).toEqual({ from: 0, to: 10, target: 'a.png' });
    expect(embedAt('nothing', 0)).toBeNull();
  });
});

describe('the caption of a frame block', () => {
  it('is written after the file, replaced, or removed', async () => {
    const { blockCaptionEdit } = await import('../src/resize');
    const block = '```frame\nfile: frames/bars/index.html\nwidth: 300\n```';
    const captioned = blockCaptionEdit(block, 'Sales: 2024 #1');
    expect(captioned).toBe(
      '```frame\nfile: frames/bars/index.html\ncaption: "Sales: 2024 #1"\nwidth: 300\n```',
    );
    expect(blockCaptionEdit(captioned, 'Other')).toBe(
      '```frame\nfile: frames/bars/index.html\ncaption: "Other"\nwidth: 300\n```',
    );
    expect(blockCaptionEdit(captioned, ' ')).toBe(block);
    expect(blockCaptionEdit(block, '')).toBe(block);
  });
});

describe('the width at which a picture of a row is as high as the next', () => {
  /** How high each of a row is drawn, laid out as the style sheet does. */
  const heights = (widths: number[], aspects: number[], line = 700) =>
    rowLayout(widths, line).map((w, k) => w / aspects[k]!);
  it('is half the row for two of the same proportions', () => {
    expect(sameHeightWidth([0, 0], 0, 700, [1.5, 1.5], 700)).toBeCloseTo(350);
  });
  it('gives the wider picture more room', () => {
    const w = sameHeightWidth([0, 0], 0, 700, [4 / 3, 16 / 9], 700)!;
    expect(w).toBeLessThan(350);
    const [a, b] = heights([w, 700 - w], [4 / 3, 16 / 9]);
    expect(a).toBeCloseTo(b!);
  });
  it('holds in a row that does not fill the line (drawn at full width, no gap taken)', () => {
    const w = sameHeightWidth([0, 0], 0, 420, [1, 2], 700)!;
    const [a, b] = heights([w, 420 - w], [1, 2]);
    expect(a).toBeCloseTo(b!);
  });
  it('holds with others in the row, which keep their widths', () => {
    const w = sameHeightWidth([200, 0, 0], 1, 500, [1.5, 0.5], 700)!;
    const [, a, b] = heights([200, w, 500 - w], [1, 1.5, 0.5]);
    expect(a).toBeCloseTo(b!);
  });
  it('is none where they cannot be as high', () => {
    expect(sameHeightWidth([0, 0], 0, 700, [100, 0.01], 700, 40)).toBeUndefined();
    expect(sameHeightWidth([0, 0], 0, 700, [1, 0], 700)).toBeUndefined();
  });
});

describe('sizes', () => {
  it('in percent are shares of the text, as plain numbers are', () => {
    expect(embedSizeCss(parseEmbedSize('50%')).width).toBe('calc(var(--pm-text-w, 100%) * 0.5)');
  });
});

describe('a row as it is laid out', () => {
  it('grows each up to its width, shares what is missing', () => {
    expect(rowLayout([210, 210], 700)).toEqual([210, 210]);
    const full = rowLayout([350, 350], 700);
    expect(full.map(Math.round)).toEqual([344, 344]);
    const over = rowLayout([500, 500], 700);
    expect(Math.round(over[0]! + over[1]! + 12)).toBe(700);
  });
});
