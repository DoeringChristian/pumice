/**
 * Finding text in a PDF: the text of a page as pdf.js gives it (in pieces, each with its place),
 * where a query is found in it, and which part of which piece a match covers.
 */

/** A piece of a page's text, as pdf.js gives it. */
export interface TextPiece {
  str: string;
  /** A line ends behind it. */
  hasEOL?: boolean;
}

/** A page's text in one string, and where each piece starts in it. */
export interface PageText {
  text: string;
  starts: number[];
}

/** The pieces joined: a line break is a space (a word broken over two lines is not found). */
export function pageText(pieces: readonly TextPiece[]): PageText {
  let text = '';
  const starts: number[] = [];
  for (const p of pieces) {
    starts.push(text.length);
    text += p.str;
    if (p.hasEOL && !/\s$/.test(text)) text += ' ';
  }
  return { text, starts };
}

/** What a text is compared as: lower case, with runs of white space as one space. */
function folded(text: string): { text: string; at: number[] } {
  let out = '';
  // Where each character of the folded text came from.
  const at: number[] = [];
  let space = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (/\s/.test(c)) {
      if (space) continue;
      space = true;
      out += ' ';
      at.push(i);
      continue;
    }
    space = false;
    const lower = c.toLowerCase();
    // (A letter whose lower case is longer, as some are, stands for itself.)
    out += lower.length === 1 ? lower : c;
    at.push(i);
  }
  at.push(text.length);
  return { text: out, at };
}

/** Where a query is in a page's text: from and to, as offsets of the text. Case is ignored. */
export function findAll(text: string, query: string, most = 1000): Array<[number, number]> {
  const q = folded(query.trim()).text;
  if (!q) return [];
  const { text: t, at } = folded(text);
  const found: Array<[number, number]> = [];
  for (let i = t.indexOf(q); i >= 0 && found.length < most; i = t.indexOf(q, i + q.length))
    found.push([at[i]!, at[i + q.length - 1]! + 1]);
  return found;
}

/** The parts of pieces that `from..to` of the page's text covers: piece, and from and to in it. */
export function piecesOf(
  page: PageText,
  pieces: readonly TextPiece[],
  from: number,
  to: number,
): Array<{ piece: number; from: number; to: number }> {
  const parts: Array<{ piece: number; from: number; to: number }> = [];
  page.starts.forEach((start, i) => {
    const end = start + pieces[i]!.str.length;
    const a = Math.max(from, start);
    const b = Math.min(to, end);
    if (b > a) parts.push({ piece: i, from: a - start, to: b - start });
  });
  return parts;
}

/** A box on the page, from its top left corner, as on the screen. */
export interface ScreenBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * The box around a part of a piece of text: from `a` to `b` of its length (0 to 1), where `tx`
 * puts the piece on the page (pdf.js: its text matrix times the page's viewport) and `width` is
 * its length. Along the way the text runs, which on a turned page is not to the right.
 */
export function textBox(tx: readonly number[], width: number, a: number, b: number): ScreenBox {
  const [m0 = 1, m1 = 0, m2 = 0, m3 = -1, ox = 0, oy = 0] = tx;
  const run = Math.hypot(m0, m1) || 1;
  const height = Math.hypot(m2, m3) || run;
  // Along the line, and up from it (on the page as shown: y grows downwards).
  const [dx, dy] = [m0 / run, m1 / run];
  const [ux, uy] = [m2 / height, m3 / height];
  const xs: number[] = [];
  const ys: number[] = [];
  for (const t of [a, b])
    for (const h of [-0.2 * height, height]) {
      xs.push(ox + dx * width * t + ux * h);
      ys.push(oy + dy * width * t + uy * h);
    }
  return {
    left: Math.min(...xs),
    top: Math.min(...ys),
    right: Math.max(...xs),
    bottom: Math.max(...ys),
  };
}
