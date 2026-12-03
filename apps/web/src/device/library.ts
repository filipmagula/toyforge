import { openDB, type IDBPDatabase } from 'idb';
import { recipeSchema, kidcadRecipeSchema, type ModelRecipe } from '@toyforge/shared';

export type ModelKind = 'toyforge' | 'kidcad';

/** A finished model kept on this device. Each entry stores its own maker, so several kids can share one device. */
export interface LibraryEntry {
  id: string;
  kind: ModelKind;
  makerName: string;
  title: string;
  createdAt: string;
  recipe: ModelRecipe;
  /** ArrayBuffers, not Blobs: Blobs in IndexedDB are unreliable on older iOS Safari. */
  stl: ArrayBuffer;
  thumbnail: ArrayBuffer;
}

export interface Library {
  save(e: LibraryEntry): Promise<void>;
  /** Newest first. */
  list(): Promise<LibraryEntry[]>;
  get(id: string): Promise<LibraryEntry | undefined>;
  remove(id: string): Promise<void>;
}

const STORE = 'models';

function newestFirst(a: LibraryEntry, b: LibraryEntry): number {
  return b.createdAt.localeCompare(a.createdAt);
}

export async function openLibrary(dbName = 'toyforge-library'): Promise<Library> {
  const db: IDBPDatabase = await openDB(dbName, 1, {
    upgrade(d) {
      d.createObjectStore(STORE, { keyPath: 'id' });
    },
  });
  return {
    async save(e) { await db.put(STORE, e); },
    async list() { return ((await db.getAll(STORE)) as LibraryEntry[]).sort(newestFirst); },
    async get(id) { return (await db.get(STORE, id)) as LibraryEntry | undefined; },
    async remove(id) { await db.delete(STORE, id); },
  };
}

/** In-memory fallback when IndexedDB is unavailable. Models last only as long as the tab. */
export function memoryLibrary(): Library {
  const m = new Map<string, LibraryEntry>();
  return {
    async save(e) { m.set(e.id, e); },
    async list() { return [...m.values()].sort(newestFirst); },
    async get(id) { return m.get(id); },
    async remove(id) { m.delete(id); },
  };
}

/**
 * The entry named by `?open=ID`, if it exists and is of the wanted kind and still valid.
 * Used by both editors to reopen a model from the library.
 */
export async function openedEntry(library: Library, kind: ModelKind, search = location.search): Promise<LibraryEntry | null> {
  const id = new URLSearchParams(search).get('open');
  if (!id) return null;
  const entry = await library.get(id).catch(() => undefined);
  if (!entry || entry.kind !== kind) return null;
  const schema = kind === 'kidcad' ? kidcadRecipeSchema : recipeSchema;
  return schema.safeParse(entry.recipe).success ? entry : null;
}
