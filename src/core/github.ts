import { encodePath } from './names.ts';
import { HttpError, type Transfer } from './transfer.ts';

const SITE = 'https://github.com';
const API = 'https://api.github.com';
const RAW = 'https://raw.githubusercontent.com';

/** First path segments that look like an owner but are GitHub's own pages. */
const NOT_OWNERS = new Set(['about', 'account', 'apps', 'codespaces', 'collections', 'contact', 'copilot', 'customer-stories',
  'dashboard', 'enterprise', 'events', 'explore', 'features', 'issues', 'login', 'logout', 'marketplace', 'mcp', 'models', 'new',
  'notifications', 'organizations', 'orgs', 'pricing', 'pulls', 'search', 'security', 'sessions', 'settings', 'signup', 'site',
  'solutions', 'spark', 'sponsors', 'stars', 'team', 'topics', 'trending', 'users', 'watching']);

/** What a GitHub address says on its own. In rest the ref and the path are not told apart: a branch name may hold slashes. */
export interface Page {
  kind: 'root' | 'tree' | 'blob';
  owner: string;
  repo: string;
  /** "ref/path", decoded; empty on a repository's front page. */
  rest: string;
  pathname: string;
}

export function parsePage(pathname: string): Page | null {
  const match = /^\/([\w-]+)\/([\w.-]+)(?:\/(tree|blob)\/(.+?))?\/?$/.exec(pathname);
  if (!match) return null;
  const [, owner, repo, kind, rest] = match as unknown as [string, string, string, 'tree' | 'blob' | undefined, string | undefined];
  if (NOT_OWNERS.has(owner.toLowerCase()) || repo === '.' || repo === '..') return null;
  try {
    return { kind: kind ?? 'root', owner, repo, rest: rest ? decodeURIComponent(rest) : '', pathname };
  } catch {
    return null; // malformed percent-encoding
  }
}

/** A page with its ref, commit and folder settled. Everything downloads from oid, so a push midway changes nothing. */
export interface Route {
  owner: string;
  repo: string;
  ref: string;
  oid: string;
  /** Folder being viewed, empty at the top. */
  dir: string;
  /** GitHub's own ZIP of the whole repository at this ref. */
  archive: string;
}

export interface RemoteFile {
  path: string;
  /** This and the rest are unknown when only GitHub's file index was available. */
  mode: number | null;
  size: number | null;
  sha: string | null;
}

/** How file contents are reached: openly, or through the visitor's own GitHub session. */
export type Access = 'public' | 'session' | 'unknown';

export interface Listing {
  files: RemoteFile[];
  /** Their paths. They are other repositories, so nothing of theirs is in files. */
  submodules: string[];
  access: Access;
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const isOid = (value: unknown): value is string => typeof value === 'string' && /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(value);

/** An address may spell a branch out as refs/heads/main. */
const shortRef = (ref: string): string => ref.replace(/^refs\/(heads|tags)\//, '');

const repoPath = (at: { owner: string; repo: string }): string => encodeURIComponent(at.owner) + '/' + encodeURIComponent(at.repo);
const anonymous: RequestInit = { credentials: 'omit', referrerPolicy: 'no-referrer' };
const asVisitor: RequestInit = { credentials: 'same-origin', headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' } };

export async function resolve(page: Page, transfer: Transfer): Promise<Route> {
  try {
    const route = routeFromPage(page, await transfer.json(SITE + page.pathname, asVisitor));
    if (route) return route;
  } catch (error) {
    transfer.signal.throwIfAborted();
    if (error instanceof HttpError && error.status === 404) throw error;
  }
  return resolveByApi(page, transfer);
}

/** GitHub serves each code page as JSON to its own scripts; that names the ref, the folder and the commit. */
export function routeFromPage(page: Page, json: unknown): Route | null {
  const payload = isObject(json) && isObject(json['payload']) ? json['payload'] : null;
  for (const part of Object.values(payload ?? {})) {
    if (!isObject(part) || !isObject(part['refInfo'])) continue;
    const { name, currentOid, refType } = part['refInfo'];
    const path = part['path'];
    if (typeof name !== 'string' || !name || !isOid(currentOid) || typeof path !== 'string') continue;
    const short = shortRef(name);
    const kind = refType === 'tag' ? 'refs/tags/' + short : refType === 'branch' ? 'refs/heads/' + short : currentOid;
    return {
      owner: page.owner,
      repo: page.repo,
      ref: name,
      oid: currentOid,
      dir: path.replace(/^\/|\/$/g, ''),
      archive: SITE + '/' + repoPath(page) + '/archive/' + encodePath(kind) + '.zip',
    };
  }
  return null;
}

/** The documented way, for public repositories, should that page format change. */
async function resolveByApi(page: Page, transfer: Transfer): Promise<Route> {
  const repo = API + '/repos/' + repoPath(page);
  let ref = '';
  if (page.rest) {
    const first = page.rest.split('/')[0] ?? '';
    const found = await Promise.all(['heads', 'tags'].map((kind) =>
      transfer.json(repo + '/git/matching-refs/' + kind + '/' + encodeURIComponent(first), anonymous)));
    const names = found.flat().map((item) => isObject(item) ? String(item['ref']).replace(/^refs\/(heads|tags)\//, '') : '');
    ref = names.filter((name) => name && (page.rest + '/').startsWith(name + '/')).sort((a, b) => b.length - a.length)[0] ?? first;
  } else {
    const info = await transfer.json(repo, anonymous);
    if (isObject(info) && typeof info['default_branch'] === 'string') ref = info['default_branch'];
  }
  const commit = await transfer.json(repo + '/commits/' + encodeURIComponent(ref) + '?per_page=1', anonymous);
  if (!isObject(commit) || !isOid(commit['sha'])) throw new Error('GitHub answered in an unknown format');
  return {
    owner: page.owner,
    repo: page.repo,
    ref,
    oid: commit['sha'],
    dir: page.rest.slice(ref.length + 1),
    archive: SITE + '/' + repoPath(page) + '/archive/' + commit['sha'] + '.zip',
  };
}

/**
 * Every file under route.dir. GitHub's API gives sizes and checksums, but cuts
 * long lists short, cannot see private repositories without a token and allows
 * 60 calls an hour; the index behind GitHub's file finder has none of those limits.
 */
export async function list(route: Route, recursive: boolean, transfer: Transfer): Promise<Listing> {
  const prefix = route.dir ? route.dir + '/' : '';
  let access: Access = 'unknown';
  const known: RemoteFile[] = [];
  const submodules: string[] = [];
  try {
    const tree = await transfer.json(API + '/repos/' + repoPath(route) + '/git/trees/' + route.oid
      + (route.dir ? ':' + encodePath(route.dir) : '') + (recursive ? '?recursive=1' : ''), anonymous);
    if (isObject(tree) && Array.isArray(tree['tree'])) {
      access = 'public';
      for (const item of tree['tree'].filter(isObject)) {
        if (typeof item['path'] !== 'string') continue;
        if (item['type'] === 'commit') submodules.push(prefix + item['path']);
        if (item['type'] !== 'blob') continue;
        known.push({
          path: prefix + item['path'],
          mode: parseInt(String(item['mode']), 8) || null,
          size: typeof item['size'] === 'number' ? item['size'] : null,
          sha: isOid(item['sha']) ? item['sha'] : null,
        });
      }
      if (tree['truncated'] !== true) return { files: known, submodules, access };
    }
  } catch (error) {
    transfer.signal.throwIfAborted();
    if (error instanceof HttpError && error.status === 404) access = 'session';
  }

  const index = await transfer.json(SITE + '/' + repoPath(route) + '/tree-list/' + route.oid, asVisitor);
  if (!isObject(index) || !Array.isArray(index['paths'])) throw new Error('GitHub answered in an unknown format');
  const details = new Map(known.map((file) => [file.path, file]));
  const files = index['paths']
    .filter((path): path is string => typeof path === 'string' && path.startsWith(prefix)
      && (recursive || !path.slice(prefix.length).includes('/')))
    .map((path) => details.get(path) ?? { path, mode: null, size: null, sha: null });
  if (index['paths'].includes('.gitmodules')) {
    // The index leaves submodules out without a word; this file names them.
    const config = await transfer.file(...contentRequest(route, '.gitmodules', 'site'));
    for (const match of new TextDecoder().decode(config).matchAll(/^\s*path\s*=\s*(.+?)\s*$/gm)) {
      const path = match[1]!;
      if (path.startsWith(prefix) && !submodules.includes(path)) submodules.push(path);
    }
  }
  return { files, submodules, access };
}

/** Where a file's bytes are. GitHub's own link also signs private files and swaps LFS pointers for the real file. */
export function contentRequest(route: Route, path: string, through: 'raw' | 'site'): [url: string, init: RequestInit] {
  return through === 'raw'
    ? [RAW + '/' + repoPath(route) + '/' + route.oid + '/' + encodePath(path), anonymous]
    : [SITE + '/' + repoPath(route) + '/raw/' + route.oid + '/' + encodePath(path), { credentials: 'same-origin' }];
}

/** A shell command that fetches the same thing with git. Names come from the repository, so they are quoted. */
export function gitCommand(route: Pick<Route, 'owner' | 'repo' | 'ref' | 'oid' | 'dir'>): string {
  const url = SITE + '/' + route.owner + '/' + route.repo + '.git';
  const inside = ' && git -C ' + quote(route.repo);
  const commit = route.ref === route.oid; // --branch takes names only
  return 'git clone' + (route.dir ? ' --filter=blob:none --sparse' : '') + (commit ? '' : ' --branch ' + quote(shortRef(route.ref))) + ' ' + url
    + (route.dir ? inside + ' sparse-checkout set ' + quote(route.dir) : '')
    + (commit ? inside + ' checkout ' + route.oid : '');
}

function quote(text: string): string {
  // A pasted line break would run what follows it as a command.
  const line = text.replace(/[\u0000-\u001f\u007f]/g, '');
  return /^[\w./-]+$/.test(line) && !line.startsWith('-') ? line : "'" + line.replaceAll("'", "'\\''") + "'";
}
