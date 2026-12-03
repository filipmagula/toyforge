import { describe, expect, it } from 'vitest';
import { BLANK_RECIPE } from '@toyforge/shared';
import { memoryLibrary, openedEntry, type LibraryEntry } from '../src/device/library';

const entry = (over: Partial<LibraryEntry>): LibraryEntry => ({
  id: 'a', kind: 'toyforge', makerName: 'Maya', title: 'Dino', createdAt: '2026-01-01T10:00:00.000Z',
  recipe: BLANK_RECIPE, stl: new ArrayBuffer(84), thumbnail: new ArrayBuffer(4), ...over,
});

describe('device library', () => {
  it('lists newest first and keeps each maker on their own entries', async () => {
    const lib = memoryLibrary();
    await lib.save(entry({ id: 'old', createdAt: '2026-01-01T10:00:00.000Z' }));
    await lib.save(entry({ id: 'new', makerName: 'Lukas', createdAt: '2026-02-01T10:00:00.000Z' }));
    expect((await lib.list()).map((e) => e.id)).toEqual(['new', 'old']);
    expect((await lib.get('new'))?.makerName).toBe('Lukas');
  });

  it('removes an entry', async () => {
    const lib = memoryLibrary();
    await lib.save(entry({ id: 'x' }));
    await lib.remove('x');
    expect(await lib.get('x')).toBeUndefined();
  });

  it('opens ?open=ID only for the matching app and a valid recipe', async () => {
    const lib = memoryLibrary();
    await lib.save(entry({ id: 'toy', kind: 'toyforge' }));
    await lib.save(entry({ id: 'kc', kind: 'kidcad', recipe: { version: 2, kind: 'kidcad', nodes: [] } as never }));
    expect((await openedEntry(lib, 'toyforge', '?open=toy'))?.id).toBe('toy');
    expect(await openedEntry(lib, 'kidcad', '?open=toy')).toBeNull();
    expect(await openedEntry(lib, 'toyforge', '?open=missing')).toBeNull();
    expect(await openedEntry(lib, 'toyforge', '')).toBeNull();
    // A kidcad entry with no nodes is not a valid recipe (the schema requires at least one).
    expect(await openedEntry(lib, 'kidcad', '?open=kc')).toBeNull();
  });
});
