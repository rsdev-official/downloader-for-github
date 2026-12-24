/** Control characters, and the direction marks that make "gpj.exe" read as "exe.jpg". */
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** A name safe to hand to the browser as a download's file name. */
export function fileName(name: string): string {
  const clean = name.replace(INVISIBLE, '').replace(/[/\\:]/g, '-').trim();
  return clean && !/^\.+$/.test(clean) ? clean : 'download';
}

/** Text safe to show: a repository chooses its file names, so they are untrusted. */
export function display(name: string): string {
  return name.replace(INVISIBLE, '\ufffd');
}

/**
 * A repository path as a ZIP entry name, or null when it could land outside the
 * folder it is unpacked into. Git refuses such paths; a crafted repository may not.
 */
export function entryPath(path: string): string | null {
  const parts = path.split('/');
  const hostile = parts.some((part) => part === '' || part === '.' || part === '..'
    || part.includes('\0') || /^\.git$/i.test(part) || part.split('\\').includes('..'));
  return hostile ? null : parts.map((part) => part.replaceAll('\\', '_')).join('/');
}

/**
 * Whether a symbolic link at entry (relative to the ZIP's own folder) stays inside that folder.
 * ".." may only lead: after a folder name it could follow another link and climb from there.
 */
export function linkStaysInside(entry: string, target: string): boolean {
  if (!target || target.startsWith('/') || /[\0\\]/.test(target)) return false;
  const parts = target.split('/').filter((part) => part !== '' && part !== '.');
  const down = parts.findIndex((part) => part !== '..');
  const up = down < 0 ? parts.length : down;
  return up <= entry.split('/').length - 1 && !parts.slice(up).includes('..');
}

/** Tells apart names a Mac disk treats as the same ("A.h" and "a.h"), so neither replaces the other. */
export class Names {
  readonly #taken = new Set<string>();

  claim(path: string): string {
    const dot = path.lastIndexOf('.');
    const stem = dot > path.lastIndexOf('/') + 1 ? dot : path.length;
    let name = path;
    for (let n = 2; this.#taken.has(fold(name)); n++) name = path.slice(0, stem) + ' (' + n + ')' + path.slice(stem);
    this.#taken.add(fold(name));
    return name;
  }
}

const fold = (path: string): string => path.normalize('NFC').toLowerCase();

export const leaf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
export const parent = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));
export const encodePath = (path: string): string => path.split('/').map(encodeURIComponent).join('/');
