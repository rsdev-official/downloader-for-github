import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { contentRequest, gitCommand, parsePage, routeFromPage, type Route } from '../../src/core/github.ts';

const oid = 'a'.repeat(40);
const json = (path: string, refInfo: object) => ({ payload: { codeViewLayoutRoute: { x: 1 }, codeViewTreeRoute: { path, refInfo: { currentOid: oid, ...refInfo } } } });

test('addresses', () => {
  const kind = (path: string) => parsePage(path)?.kind ?? null;
  assert.equal(kind('/twbs/bootstrap'), 'root');
  assert.equal(kind('/twbs/bootstrap/'), 'root');
  assert.equal(kind('/twbs/bootstrap/tree/main'), 'tree');
  assert.equal(kind('/a/b.c/blob/main/x/y.ts'), 'blob');
  for (const path of ['/', '/twbs', '/twbs/bootstrap/issues', '/twbs/bootstrap/pull/3', '/settings/profile', '/orgs/github', '/marketplace/actions', '/a/..', '/a/b/tree/%E0%A4%A']) assert.equal(kind(path), null, path);
  assert.equal(parsePage('/a/b/tree/main/with%20space/%C5%BC')?.rest, 'main/with space/ż');
});

test('a branch with slashes is told apart from the folder', () => {
  const page = parsePage('/a/b/tree/feature/new/ui/src/x')!;
  const route = routeFromPage(page, json('src/x', { name: 'feature/new/ui', refType: 'branch' }))!;
  assert.deepEqual([route.ref, route.dir, route.oid], ['feature/new/ui', 'src/x', oid]);
  assert.equal(route.archive, 'https://github.com/a/b/archive/refs/heads/feature/new/ui.zip');
});

test('the top of a repository, tags and commits', () => {
  const page = parsePage('/a/b')!;
  assert.equal(routeFromPage(page, json('/', { name: 'main', refType: 'branch' }))!.dir, '');
  assert.match(routeFromPage(page, json('/', { name: 'v1', refType: 'tag' }))!.archive, /refs\/tags\/v1\.zip$/);
  assert.match(routeFromPage(page, json('/', { name: oid, refType: 'tree' }))!.archive, new RegExp(oid + '\\.zip$'));
});

test('a branch spelled out in full', () => {
  const route = routeFromPage(parsePage('/a/b/tree/refs/heads/main')!, json('/', { name: 'refs/heads/main', refType: 'branch' }))!;
  assert.equal(route.archive, 'https://github.com/a/b/archive/refs/heads/main.zip');
  assert.equal(gitCommand(route), 'git clone --branch main https://github.com/a/b.git');
});

test('an unfamiliar answer is refused, not guessed at', () => {
  const page = parsePage('/a/b')!;
  for (const bad of [null, [], {}, { payload: null }, json('/', { name: '' }), json('/', { name: 'main', currentOid: 'nope' }), { payload: { x: { refInfo: { name: 'main', currentOid: oid } } } }]) {
    assert.equal(routeFromPage(page, bad), null);
  }
});

test('content addresses are pinned to the commit and escaped', () => {
  const route = { owner: 'a', repo: 'b', ref: 'main', oid, dir: '', archive: '' };
  assert.equal(contentRequest(route, 'x y/#1?.txt', 'raw')[0], 'https://raw.githubusercontent.com/a/b/' + oid + '/x%20y/%231%3F.txt');
  assert.equal(contentRequest(route, 'x', 'raw')[1].credentials, 'omit');
  assert.equal(contentRequest(route, 'x', 'site')[0], 'https://github.com/a/b/raw/' + oid + '/x');
});

test('a folder name cannot smuggle a command into the copied line', () => {
  const at: Route = { owner: 'a', repo: 'b', ref: 'main', oid, dir: '', archive: '' };
  assert.equal(gitCommand(at), 'git clone --branch main https://github.com/a/b.git');
  assert.equal(gitCommand({ ...at, ref: oid }), 'git clone https://github.com/a/b.git && git -C b checkout ' + oid);
  for (const dir of ["x'; touch /tmp/owned; '", '$(touch owned)', '\x60id\x60', 'a\nrm -rf b', '"; id; "']) {
    const words = execFileSync('sh', ['-c', 'git() { printf "%s\\0" "$@"; }; ' + gitCommand({ ...at, dir })], { encoding: 'utf8' }).split('\0');
    assert.deepEqual(words.slice(-3), ['set', dir.replace('\n', ''), '']);
  }
});
