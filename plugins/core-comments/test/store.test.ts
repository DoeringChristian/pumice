import { describe, expect, it } from 'vitest';
import type { DocumentsApi, MetadataIndexApi, PlatformFs } from '@pumice/api';
import { CommentStore } from '../src/store';

function setup() {
  const files: Record<string, string> = {};
  const fs = {
    stat: async (p: string) => (p in files ? { path: p } : null),
    readText: async (p: string) => files[p]!,
    write: async (p: string, data: string) => void (files[p] = data),
    remove: async (p: string) => void delete files[p],
  } as unknown as PlatformFs;
  const store = new CommentStore({
    fs,
    index: { getFile: () => ({ path: 'note.md' }) } as unknown as MetadataIndexApi,
    documents: {
      read: async () => 'Hello world, this is a note.',
      peek: () => 'Hello world, this is a note.',
    } as unknown as DocumentsApi,
    author: () => 'Me',
  });
  return { store, files };
}

describe('deleting comments', () => {
  it('brings a deleted thread back where it was', async () => {
    const { store } = setup();
    const a = await store.addThread('note.md', { from: 0, to: 5 }, 'first');
    const b = await store.addThread('note.md', { from: 6, to: 11 }, 'second');
    await store.deleteThread('note.md', a.id);
    expect((await store.threads('note.md')).map((t) => t.id)).toEqual([b.id]);
    expect(store.canUndoDelete).toBe(true);
    expect(await store.undoDelete()).toBe('note.md');
    expect((await store.threads('note.md')).map((t) => t.comments[0]!.body)).toEqual([
      'first',
      'second',
    ]);
    expect(store.canUndoDelete).toBe(false);
    expect(await store.undoDelete()).toBeUndefined();
  });

  it('brings back a reply, and a thread that went with its last comment', async () => {
    const { store } = setup();
    const t = await store.addThread('note.md', { from: 0, to: 5 }, 'question');
    const reply = await store.reply('note.md', t.id, 'answer');
    await store.reply('note.md', t.id, 'thanks');
    await store.deleteComment('note.md', t.id, reply.id);
    await store.undoDelete();
    expect((await store.threads('note.md'))[0]!.comments.map((c) => c.body)).toEqual([
      'question',
      'answer',
      'thanks',
    ]);

    const lone = await store.addThread('note.md', { from: 6, to: 11 }, 'alone');
    await store.deleteComment('note.md', lone.id, lone.comments[0]!.id);
    expect(await store.threads('note.md')).toHaveLength(1);
    await store.undoDelete();
    expect((await store.threads('note.md')).map((x) => x.comments[0]!.body)).toEqual([
      'question',
      'alone',
    ]);
  });

  it('undoes the most recent deletion first', async () => {
    const { store } = setup();
    const a = await store.addThread('note.md', { from: 0, to: 5 }, 'a');
    const b = await store.addThread('note.md', { from: 6, to: 11 }, 'b');
    await store.deleteThread('note.md', a.id);
    await store.deleteThread('note.md', b.id);
    await store.undoDelete();
    expect((await store.threads('note.md')).map((t) => t.comments[0]!.body)).toEqual(['b']);
    await store.undoDelete();
    expect((await store.threads('note.md')).map((t) => t.comments[0]!.body)).toEqual(['a', 'b']);
  });
});

describe('comments in a drawing', () => {
  const place = (y: number, x = 0) => ({
    elements: ['box'],
    x,
    y,
    width: 100,
    height: 40,
    label: 'box “Client”',
  });

  it('keeps where in the drawing a thread is, and no text', async () => {
    const { store, files } = setup();
    const t = await store.addDrawingThread('note.md', place(10), '@agent bigger', 'Me');
    const [saved] = JSON.parse(files['.pumice/comments/note.md.json']!).threads;
    expect(saved.anchor).toEqual({
      exact: '',
      prefix: '',
      suffix: '',
      start: 0,
      drawing: place(10),
    });
    const [located] = await store.threads('note.md');
    expect(located!.id).toBe(t.id);
    expect(located!.range).toBeNull();
    expect(located!.anchor.drawing!.label).toBe('box “Client”');
  });

  it('lists them from the top down, before comments on text', async () => {
    const { store } = setup();
    await store.addThread('note.md', { from: 0, to: 5 }, 'on text');
    await store.addDrawingThread('note.md', place(200), 'lower');
    await store.addDrawingThread('note.md', place(10, 50), 'upper right');
    await store.addDrawingThread('note.md', place(10), 'upper left');
    expect((await store.threads('note.md')).map((t) => t.comments[0]!.body)).toEqual([
      'upper left',
      'upper right',
      'lower',
      'on text',
    ]);
  });

  it('leaves them alone when the ranges of text comments are saved', async () => {
    const { store } = setup();
    const t = await store.addDrawingThread('note.md', place(10), 'drawn');
    await store.updateRanges('note.md', new Map(), 'Hello world, this is a note.');
    const [after] = await store.threads('note.md');
    expect(after!.id).toBe(t.id);
    expect(after!.anchor.drawing).toEqual(place(10));
  });

  it('keeps a draft as a draft', async () => {
    const { store } = setup();
    await store.addDrawingThread('note.md', place(10), 'later', 'Me', { draft: true });
    expect((await store.threads('note.md'))[0]!.comments[0]!.draft).toBe(true);
  });
});

describe('comments on a PDF’s highlights', () => {
  it('keeps the highlight a thread is on, and never reads the PDF as text', async () => {
    const files: Record<string, string> = {};
    let reads = 0;
    const store = new CommentStore({
      fs: {
        stat: async (p: string) => (p in files ? { path: p } : null),
        readText: async (p: string) => files[p]!,
        write: async (p: string, data: string) => void (files[p] = data),
        remove: async (p: string) => void delete files[p],
      } as unknown as PlatformFs,
      index: { getFile: () => ({ path: 'paper.pdf' }) } as unknown as MetadataIndexApi,
      documents: {
        read: async () => {
          reads++;
          return '%PDF-1.4 …';
        },
        peek: () => undefined,
      } as unknown as DocumentsApi,
      author: () => 'Me',
    });
    const place = { annotation: 'h1', page: 2, label: 'importance sampling' };
    await store.addPlacedThread('paper.pdf', { pdf: place }, 'Why this?', 'Me', {
      created: '2026-01-02T03:04:05.000Z',
    });
    await store.addPlacedThread(
      'paper.pdf',
      { pdf: { ...place, annotation: 'h0', page: 0 } },
      'First',
    );
    const threads = await store.threads('paper.pdf');
    expect(threads.map((t) => t.comments[0]!.body)).toEqual(['First', 'Why this?']);
    expect(threads[1]!.anchor.pdf).toEqual(place);
    expect(threads[1]!.range).toBeNull();
    expect(threads[1]!.comments[0]!.created).toBe('2026-01-02T03:04:05.000Z');
    expect(reads).toBe(0);
  });
});
