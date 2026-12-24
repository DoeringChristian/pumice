import type { VaultChange } from '@pumice/api';
import { createMemoryPlatform } from '@pumice/platform-memory';
import { describe, expect, it } from 'vitest';
import { VaultImpl } from '../src';

async function setup(files: Record<string, string>) {
  const platform = createMemoryPlatform({ files });
  const vault = new VaultImpl(platform);
  await vault.load();
  const changes: VaultChange[] = [];
  vault.onDidChange((c) => changes.push(...c));
  return { platform, vault, changes };
}

describe('VaultImpl', () => {
  it('loads the tree and hides dot folders', async () => {
    const { vault } = await setup({
      'a.md': '# A',
      'notes/b.md': 'B',
      '.pumice/settings.json': '{}',
      '.git/HEAD': 'ref',
    });
    expect(
      vault
        .files()
        .map((f) => f.path)
        .sort(),
    ).toEqual(['a.md', 'notes/b.md']);
    expect(vault.children('').map((e) => e.name)).toEqual(['notes', 'a.md']);
    expect(vault.get('notes/b.md')).toMatchObject({ basename: 'b', extension: 'md' });
  });

  it('creates files with missing parent folders', async () => {
    const { vault, changes } = await setup({});
    await vault.create('x/y/z.md', 'hi');
    expect(changes.map((c) => [c.type, 'entry' in c ? c.entry.path : c.path])).toEqual([
      ['create', 'x'],
      ['create', 'x/y'],
      ['create', 'x/y/z.md'],
    ]);
    await expect(vault.create('x/y/z.md', 'again')).rejects.toThrow(/exists/);
  });

  it('renames folders with their contents', async () => {
    const { vault, changes } = await setup({ 'f/a.md': 'a', 'f/sub/b.md': 'b' });
    await vault.rename('f', 'g');
    expect(
      vault
        .files()
        .map((f) => f.path)
        .sort(),
    ).toEqual(['g/a.md', 'g/sub/b.md']);
    expect(changes.filter((c) => c.type === 'rename').length).toBe(4);
    expect(await vault.read('g/sub/b.md')).toBe('b');
  });

  it('reports external changes and ignores echoes of its own writes', async () => {
    const { platform, vault, changes } = await setup({ 'a.md': 'a' });
    await vault.write('a.md', 'mine');
    changes.length = 0;
    platform.fs.external.write('a.md', 'theirs');
    await vault.settled();
    platform.fs.external.write('new/n.md', 'n');
    await vault.settled();
    platform.fs.external.remove('a.md');
    await vault.settled();
    expect(changes.map((c) => [c.type, 'entry' in c ? c.entry.path : c.path, c.external])).toEqual([
      ['modify', 'a.md', true],
      ['create', 'new', true],
      ['create', 'new/n.md', true],
      ['delete', 'a.md', true],
    ]);
  });

  it('coalesces changes by stat-ing at processing time', async () => {
    const { platform, vault, changes } = await setup({ 'a.md': 'a' });
    platform.fs.external.write('a.md', 'theirs');
    platform.fs.external.remove('a.md');
    await vault.settled();
    expect(changes.map((c) => c.type)).toEqual(['delete']);
  });

  it('rescans to pick up changes without a watcher', async () => {
    const { platform, vault, changes } = await setup({ 'a.md': 'a', 'b.md': 'b' });
    // Bypass the watcher: mutate the fs directly.
    await platform.fs.write('c.md', 'c');
    await platform.fs.remove('b.md');
    await vault.rescan();
    expect(changes.map((c) => c.type).sort()).toEqual(['create', 'delete']);
  });

  it('finds available paths', async () => {
    const { vault } = await setup({ 'Untitled.md': '', 'Untitled 1.md': '' });
    expect(vault.availablePath('', 'Untitled', 'md')).toBe('Untitled 2.md');
  });
});

/** A disk like those of macOS and Windows: `Bar.md` and `bar.md` are one file, a move overwrites. */
async function caseBlind(files: Record<string, string>) {
  const { platform, vault, changes } = await setup(files);
  const { fs } = platform;
  const real = async (path: string) =>
    (await fs.list()).find((s) => s.path.toLowerCase() === path.toLowerCase());
  const move = fs.rename.bind(fs);
  fs.stat = async (path) => {
    const found = await real(path);
    return found ? { ...found, path } : null;
  };
  fs.rename = async (from, to) => {
    const there = await real(to);
    if (there && there.path !== from) await fs.remove(there.path);
    await move(from, to);
  };
  /** What the system reports after files changed: only names, looked up without their case. */
  const report = async (...paths: string[]) => {
    fs.external.touch(paths);
    await vault.settled();
  };
  return { platform, vault, changes, report };
}

describe('names that differ only in case', () => {
  const paths = (vault: VaultImpl) =>
    vault
      .files()
      .map((f) => f.path)
      .sort();

  it('never overwrites another file by a rename', async () => {
    const { platform, vault } = await caseBlind({ 'Foo.md': 'foo', 'Bar.md': 'bar' });
    await expect(vault.rename('Foo.md', 'bar.md')).rejects.toThrow(/exists/);
    expect(platform.fs.snapshot()).toEqual({ 'Foo.md': 'foo', 'Bar.md': 'bar' });
    expect(paths(vault)).toEqual(['Bar.md', 'Foo.md']);
  });

  it('never overwrites a file it does not know of yet', async () => {
    const { platform, vault } = await caseBlind({ 'Foo.md': 'foo' });
    await platform.fs.write('New.md', 'new'); // (Not reported yet.)
    await expect(vault.rename('Foo.md', 'New.md')).rejects.toThrow(/exists/);
    expect(platform.fs.snapshot()).toEqual({ 'Foo.md': 'foo', 'New.md': 'new' });
  });

  it('shows a file once after its case was changed', async () => {
    const { vault, report } = await caseBlind({ 'Case.md': 'x', 'Dir/a.md': 'a' });
    await vault.rename('Case.md', 'case.md');
    await vault.rename('Dir', 'dir');
    await report('Case.md', 'case.md', 'Dir', 'Dir/a.md', 'dir', 'dir/a.md');
    expect(paths(vault)).toEqual(['case.md', 'dir/a.md']);
    expect(vault.folders().map((f) => f.path)).toEqual(['dir']);
  });

  it('follows a change of case made outside', async () => {
    const { platform, vault, report } = await caseBlind({ 'Case.md': 'x' });
    await platform.fs.rename('Case.md', 'case.md');
    await report('Case.md', 'case.md');
    expect(paths(vault)).toEqual(['case.md']);
  });
});

it('does not take a file for deleted while it is being renamed', async () => {
  const { platform, vault, changes } = await setup({ 'a.md': 'a' });
  const move = platform.fs.rename.bind(platform.fs);
  platform.fs.rename = async (from, to) => {
    await move(from, to);
    platform.fs.external.touch([from, to]);
    await new Promise((r) => setTimeout(r, 5));
  };
  await vault.rename('a.md', 'b.md');
  await vault.settled();
  expect(changes.map((c) => c.type)).toEqual(['rename']);
});
