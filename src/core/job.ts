import { contentRequest, gitCommand, list, parsePage, resolve, type Access, type Page, type RemoteFile, type Route } from './github.ts';
import { lfsPointer, matchesBlob, matchesPointer, type LfsPointer } from './integrity.ts';
import { entryPath, fileName, leaf, linkStaysInside, Names, parent } from './names.ts';
import { browserNet, HttpError, Transfer, type Net, type Pause } from './transfer.ts';
import { assemble, EXECUTABLE, FILE, pack, SYMLINK, type ZipEntry } from './zip.ts';

export const LIMITS = {
  /** Asked about first: probably not meant. */
  askFiles: 1_000,
  askBytes: 250 * 2 ** 20,
  /** Refused, with a git command instead: more than a tab can hold. */
  maxFiles: 10_000,
  maxBytes: 2 * 2 ** 30,
};
/** Small files spend their time waiting, so many travel at once. Large ones are held back by what they weigh. */
const PARALLEL = 48;
const PARALLEL_BYTES = 64 * 2 ** 20;
/** github.com itself is asked more gently than its file servers. */
const PARALLEL_SESSION = 12;

export interface Choice {
  /** "ref/path", as in Page.rest. */
  rest: string;
  folder: boolean;
}

export type Status =
  | { step: 'reading'; name: string }
  | { step: 'large'; name: string; files: number; bytes: number | null }
  | { step: 'fetching'; name: string; done: number; files: number; bytes: number; total: number | null; pause: Pause }
  | { step: 'partial'; name: string; failed: string[]; files: number }
  /** submodules were left out; renamed files had names a Mac cannot tell apart. */
  | { step: 'done'; name: string; submodules: number; renamed: number }
  | { step: 'failed'; name: string; reason: 'missing' | 'empty' | 'unreachable' }
  | { step: 'failed'; name: string; reason: 'too-large'; files: number; bytes: number | null; command: string };

export interface Shell {
  show(status: Status): void;
  /** Shows a question and waits; cancelling aborts the job instead of answering. */
  ask(status: Status): Promise<'go' | 'retry' | 'save'>;
  /** Hands a finished file, or GitHub's own archive address, to the browser. */
  save(content: Blob | string, name: string): void;
}

class TooLarge extends Error {
  readonly files: number;
  readonly bytes: number | null;
  constructor(files: number, bytes: number | null) {
    super('Too large');
    this.files = files;
    this.bytes = bytes;
  }
}

/** What to call a download on screen, before anything is known but the address. */
export function nameOf(page: Page, picks: readonly Choice[]): string {
  if (picks.length > 1) return picks.length + ' items';
  if (picks[0]) return leaf(picks[0].rest);
  // At the top of a branch the last segment is the ref, but only GitHub knows that; run() corrects it.
  return page.rest.includes('/') ? leaf(page.rest) : page.repo;
}

export async function run(pathname: string, picks: readonly Choice[], shell: Shell, signal: AbortSignal, net: Net = browserNet): Promise<void> {
  const page = parsePage(pathname);
  if (!page) return;
  let name = nameOf(page, picks);
  let command = '';
  try {
    shell.show({ step: 'reading', name });
    const setup = new Transfer(net, signal);
    const route = await resolve(page.kind === 'blob' ? folderOf(page) : page, setup);

    const chosen = page.kind === 'blob'
      ? [{ path: (route.dir ? route.dir + '/' : '') + leaf(page.rest), folder: false }]
      : picks.map((pick) => ({ path: pathIn(pick.rest, page, route), folder: pick.folder }));
    if (chosen.length === 0 && !route.dir) {
      signal.throwIfAborted();
      shell.save(route.archive, page.repo + '.zip');
      shell.show({ step: 'done', name: page.repo, submodules: 0, renamed: 0 });
      return;
    }

    const only = chosen.length === 1 ? chosen[0] : undefined;
    const base = only?.folder ? only.path : route.dir;
    const root = fileName(only && !only.folder ? leaf(only.path) : base ? leaf(base) : page.repo);
    if (chosen.length <= 1) name = root;
    command = gitCommand({ ...route, dir: base });

    // One chosen folder is listed by itself, not with everything around it.
    const listing = await list(only?.folder ? { ...route, dir: only.path } : route, chosen.length === 0 || chosen.some((item) => item.folder), setup);
    const wanted = (path: string): boolean => chosen.length === 0
      || chosen.some((item) => item.folder ? path.startsWith(item.path + '/') : path === item.path);
    const files = listing.files.filter((file) => wanted(file.path));
    if (files.length === 0) {
      shell.show({ step: 'failed', name, reason: 'empty' });
      return;
    }

    const known = files.every((file) => file.size !== null) ? files.reduce((sum, file) => sum + (file.size ?? 0), 0) : null;
    const allow = gate(shell, name, files.length);
    await allow(known);
    await fetchAll({
      route, files, total: known, access: listing.access, submodules: listing.submodules.filter(wanted).length,
      name, root, base, single: !!only && !only.folder, allow, shell, signal, net,
    });
  } catch (error) {
    if (signal.aborted) return;
    if (error instanceof TooLarge) shell.show({ step: 'failed', name, reason: 'too-large', files: error.files, bytes: error.bytes, command });
    else shell.show({ step: 'failed', name, reason: error instanceof HttpError && error.status === 404 ? 'missing' : 'unreachable' });
  }
}

/** The folder page a file page belongs to. */
function folderOf(page: Page): Page {
  return { ...page, kind: 'tree', rest: parent(page.rest), pathname: parent(page.pathname).replace(/^(\/[^/]+\/[^/]+)\/blob/, '$1/tree') };
}

/** "ref/path" without its ref, which the address, GitHub's links and GitHub's data may each spell differently (HEAD, a short commit). */
function pathIn(rest: string, page: Page, route: Route): string {
  const inAddress = route.dir ? page.rest.slice(0, -route.dir.length - 1) : page.rest;
  const ref = [route.ref, inAddress, route.oid].find((spelling) => spelling && rest.startsWith(spelling + '/'));
  if (!ref) throw new Error('Unfamiliar link');
  return rest.slice(ref.length + 1);
}

/** Refuses what cannot work and asks once about what is large. Called again when LFS files turn out to weigh more. */
function gate(shell: Shell, name: string, files: number): (bytes: number | null) => Promise<void> {
  let agreed = false;
  return async (bytes) => {
    if (files > LIMITS.maxFiles || (bytes ?? 0) > LIMITS.maxBytes) throw new TooLarge(files, bytes);
    if (agreed || (files <= LIMITS.askFiles && (bytes ?? 0) <= LIMITS.askBytes)) return;
    await shell.ask({ step: 'large', name, files, bytes });
    agreed = true;
  };
}

interface Work {
  route: Route;
  files: RemoteFile[];
  total: number | null;
  access: Access;
  submodules: number;
  /** On screen. */
  name: string;
  /** The file, or the ZIP and the folder inside it. */
  root: string;
  base: string;
  single: boolean;
  allow: (bytes: number | null) => Promise<void>;
  shell: Shell;
  signal: AbortSignal;
  net: Net;
}

async function fetchAll(work: Work): Promise<void> {
  const { route, files, name, root, base, single, allow, shell, signal, net } = work;
  const strip = base ? base.length + 1 : 0;
  const entries = new Map<RemoteFile, ZipEntry>();
  /** Files whose real content is in LFS; fetched after the rest, once their weight is known. */
  const pointers = new Map<RemoteFile, { pointer: LfsPointer; text: Uint8Array<ArrayBuffer> }>();
  let whole: Blob | null = null;
  let { access, total } = work;
  let bytes = 0;
  let pause: Pause = null;

  const stop = new AbortController();
  const report = (): void => shell.show({ step: 'fetching', name, done: entries.size, files: files.length, bytes, total, pause });
  const transfer = new Transfer(net, AbortSignal.any([signal, stop.signal]), (delta) => {
    bytes += delta;
    // Sizes can be unknown until the bytes arrive.
    if (bytes > LIMITS.maxBytes) stop.abort(new TooLarge(files.length, null));
    else report();
  }, (value) => { pause = value; report(); });

  /** Null when the file turned out to be an LFS pointer. */
  const content = async (file: RemoteFile): Promise<Uint8Array<ArrayBuffer> | null> => {
    const { sha } = file;
    const known = pointers.get(file);
    if (known) {
      return transfer.file(...contentRequest(route, file.path, 'site'), async (real) =>
        // A pointer that LFS knows nothing about is an ordinary file, and comes back as it is.
        await matchesPointer(real, known.pointer) || (real.length === known.text.length && real.every((byte, at) => byte === known.text[at])));
    }
    if (access !== 'session') {
      try {
        const data = await transfer.file(...contentRequest(route, file.path, 'raw'), sha ? (data) => matchesBlob(data, sha) : undefined);
        const pointer = lfsPointer(data);
        if (!pointer) return data;
        pointers.set(file, { pointer, text: data });
        if (total !== null) total += pointer.size;
        return null;
      } catch (error) {
        // Not "=== 'unknown'": files already on their way when the first one found out get here too.
        if (access === 'public' || !(error instanceof HttpError && error.status === 404)) throw error;
        access = 'session'; // private after all
      }
    }
    return transfer.file(...contentRequest(route, file.path, 'site'));
  };

  const take = async (file: RemoteFile): Promise<void> => {
    const path = entryPath(file.path.slice(strip));
    if (!path) throw new Error('Unsafe path');
    const data = await content(file);
    if (!data) return;
    if (single) {
      whole = new Blob([data], { type: 'application/octet-stream' });
      return;
    }
    entries.set(file, await pack(path, data, modeOf(file, path, data)));
    report();
  };

  /** Returns the files that could not be had. */
  const fetchSome = async (some: readonly RemoteFile[]): Promise<RemoteFile[]> => {
    const failed: RemoteFile[] = [];
    const pending = some.values();
    const room = new Room(PARALLEL_BYTES);
    report();
    await Promise.all(Array.from({ length: Math.min(access === 'session' ? PARALLEL_SESSION : PARALLEL, some.length) }, async () => {
      for (const file of pending) {
        const leave = await room.enter(pointers.get(file)?.pointer.size ?? file.size ?? 0);
        try {
          await take(file);
        } catch (error) {
          if (stop.signal.aborted) throw stop.signal.reason;
          signal.throwIfAborted();
          failed.push(file);
        } finally {
          leave();
        }
      }
    }));
    return failed;
  };

  let queue = files;
  for (;;) {
    const failed = await fetchSome(queue);
    const inLfs = queue.filter((file) => pointers.has(file) && !entries.has(file) && !failed.includes(file));
    if (inLfs.length) {
      await allow(total ?? [...pointers.values()].reduce((sum, { pointer }) => sum + pointer.size, bytes));
      failed.push(...await fetchSome(inLfs));
    }
    if (failed.length === 0) break;
    if (failed.length === files.length) throw new Error('Nothing could be downloaded');
    const answer = await shell.ask({ step: 'partial', name, failed: failed.map((file) => file.path.slice(strip)), files: files.length });
    if (answer === 'save') break;
    queue = failed;
  }

  let renamed = 0;
  let result: Blob;
  if (whole) result = whole;
  else {
    const names = new Names();
    result = assemble(files.flatMap((file) => {
      const entry = entries.get(file);
      if (!entry) return [];
      const path = names.claim(entry.path);
      if (path !== entry.path) renamed++;
      return { ...entry, path: root + '/' + path };
    }));
  }
  signal.throwIfAborted(); // cancelled while the last file was being packed
  shell.save(result, whole ? root : root + '.zip');
  shell.show({ step: 'done', name, submodules: work.submodules, renamed });
}

function modeOf(file: RemoteFile, path: string, data: Uint8Array): number {
  if (file.mode === SYMLINK) return linkStaysInside(path, new TextDecoder().decode(data)) ? SYMLINK : FILE;
  // Without a mode from GitHub, a script that names its interpreter is meant to run.
  const runs = file.mode === EXECUTABLE || (file.mode === null && data[0] === 0x23 && data[1] === 0x21);
  return runs ? EXECUTABLE : FILE;
}

/** Admits work while its combined weight fits; something heavier than the whole room goes in alone. */
class Room {
  readonly #limit: number;
  #inside = 0;
  #waiting: (() => void)[] = [];

  constructor(limit: number) {
    this.#limit = limit;
  }

  async enter(weight: number): Promise<() => void> {
    while (this.#inside > 0 && this.#inside + weight > this.#limit) await new Promise<void>((go) => this.#waiting.push(go));
    this.#inside += weight;
    return () => {
      this.#inside -= weight;
      for (const go of this.#waiting.splice(0)) go();
    };
  }
}
