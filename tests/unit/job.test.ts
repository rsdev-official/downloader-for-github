import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LIMITS, run, type Choice, type Shell, type Status } from '../../src/core/job.ts';
import type { Net } from '../../src/core/transfer.ts';

const oid = 'c'.repeat(40);
const blobId = (text: string) => createHash('sha1').update('blob ' + Buffer.byteLength(text) + '\0' + text).digest('hex');

interface World {
  files: Record<string, string>;
  ref?: string;
  dir?: string;
  modes?: Record<string, string>;
  isPrivate?: boolean;
  rateLimited?: boolean;
  truncateAt?: number;
  submodules?: string[];
  lfs?: Record<string, string>;
  /** Answers instead of the normal one, first come first served. */
  broken?: Record<string, (() => Response)[]>;
  pageGone?: boolean;
  sizes?: Record<string, number>;
}

/** GitHub, as far as the extension can tell. */
function github(world: World): Net & { urls: string[] } {
  const { files, ref = 'main', dir = '' } = world;
  const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
  const urls: string[] = [];
  return {
    urls,
    sleep: async (_ms, signal) => signal.throwIfAborted(),
    online: () => null,
    async fetch(address, init) {
      init.signal?.throwIfAborted();
      urls.push(address);
      const url = new URL(address);
      const path = decodeURIComponent(url.pathname);
      if (url.host === 'api.github.com') {
        assert.equal(init.credentials, 'omit');
        if (world.rateLimited) return json({}, 403);
        if (world.isPrivate) return json({}, 404);
        const at = /\/git\/trees\/[0-9a-f]+(?::(.+))?$/.exec(path);
        assert.ok(at, 'unexpected API call ' + path);
        const prefix = at[1] ? at[1] + '/' : '';
        const tree = Object.entries(files).filter(([name]) => name.startsWith(prefix) && (url.searchParams.has('recursive') || !name.slice(prefix.length).includes('/')))
          .map(([name, text]) => ({ path: name.slice(prefix.length), type: 'blob', mode: world.modes?.[name] ?? '100644', size: world.sizes?.[name] ?? Buffer.byteLength(text), sha: blobId(text) }));
        const extra = (world.submodules ?? []).map((name) => ({ path: name.slice(prefix.length), type: 'commit', mode: '160000', sha: oid }));
        return json({ tree: [...tree.slice(0, world.truncateAt), ...extra], truncated: world.truncateAt !== undefined });
      }
      if (url.host === 'github.com') assert.equal(init.credentials, 'same-origin');
      if (path === '/o/r/tree-list/' + oid) return json({ paths: Object.keys(files) });
      if (path.endsWith('/.gitmodules')) return new Response(files['.gitmodules']);
      const content = /^\/o\/r\/(?:raw\/)?c{40}\/(.+)$/.exec(path);
      if (content) {
        const name = content[1]!;
        const broken = world.broken?.[name]?.shift();
        if (broken) return broken();
        if (url.host !== 'github.com' && world.isPrivate) return json({}, 404);
        if (url.host === 'github.com' && world.lfs?.[name] !== undefined) return new Response(world.lfs[name]);
        return name in files ? new Response(files[name]) : json({}, 404);
      }
      if (world.pageGone) return json({}, 404);
      return json({ payload: { codeViewTreeRoute: { path: dir || '/', refInfo: { name: ref, currentOid: oid, refType: ref === oid ? 'tree' : 'branch' } } } });
    },
  };
}

async function download(world: World, page: string, choices: Choice[] = [], answers: ('go' | 'retry' | 'save')[] = []) {
  const seen: Status[] = [];
  const asked: Status[] = [];
  const saved: { content: Blob | string; name: string }[] = [];
  const net = github(world);
  const shell: Shell = {
    show: (status) => seen.push(status),
    ask: async (status) => { asked.push(status); const next = answers.shift(); assert.ok(next, 'unexpected question ' + JSON.stringify(status)); return next; },
    save: (content, name) => saved.push({ content, name }),
  };
  await run(page, choices, shell, new AbortController().signal, net);
  return { seen, asked, saved, last: seen.at(-1)!, urls: net.urls };
}

async function unzip(content: Blob | string): Promise<Record<string, string>> {
  assert.ok(content instanceof Blob);
  const archive = join(mkdtempSync(join(tmpdir(), 'ghd-job-')), 'a.zip');
  writeFileSync(archive, new Uint8Array(await content.arrayBuffer()));
  return JSON.parse(execFileSync('python3', ['-I', '-c', 'import json,sys,zipfile\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint(json.dumps({i.filename+("@" if i.external_attr>>28==10 else "*" if (i.external_attr>>16)&0o100 else ""):z.read(i).decode() for i in z.infolist()}))', archive], { encoding: 'utf8' }));
}

const files = { 'README.md': 'top', 'src/a.ts': 'a', 'src/deep/b.ts': 'b', 'src-other/c.ts': 'c' };

test('a folder becomes a ZIP holding that folder, and nothing beside it', async () => {
  const { saved, last, urls } = await download({ files, dir: 'src' }, '/o/r/tree/main/src');
  assert.equal(saved[0]!.name, 'src.zip');
  assert.deepEqual(await unzip(saved[0]!.content), { 'src/a.ts': 'a', 'src/deep/b.ts': 'b' });
  assert.equal(last.step, 'done');
  assert.equal(urls.filter((url) => url.startsWith('https://api.')).length, 1, 'one call against the hourly limit');
});

test('a whole repository is GitHub\'s own archive', async () => {
  const { saved, urls } = await download({ files }, '/o/r');
  assert.deepEqual(saved, [{ content: 'https://github.com/o/r/archive/refs/heads/main.zip', name: 'r.zip' }]);
  assert.equal(urls.length, 1);
});

test('one chosen file is saved as it is', async () => {
  const { saved } = await download({ files }, '/o/r', [{ rest: 'main/README.md', folder: false }]);
  assert.equal(saved[0]!.name, 'README.md');
  assert.equal(await (saved[0]!.content as Blob).text(), 'top');
});

test('files and folders together, on a branch with slashes', async () => {
  const { saved } = await download({ files, ref: 'feature/x' }, '/o/r/tree/feature/x', [{ rest: 'feature/x/README.md', folder: false }, { rest: 'feature/x/src/deep', folder: true }]);
  assert.equal(saved[0]!.name, 'r.zip');
  assert.deepEqual(await unzip(saved[0]!.content), { 'r/README.md': 'top', 'r/src/deep/b.ts': 'b' });
});

test('a row that joins several folders downloads the innermost one', async () => {
  const { saved } = await download({ files: { '.a/b/c/x': '1' } }, '/o/r', [{ rest: 'main/.a/b/c', folder: true }]);
  assert.equal(saved[0]!.name, 'c.zip');
  assert.deepEqual(await unzip(saved[0]!.content), { 'c/x': '1' });
});

test('a file page saves the file', async () => {
  const { saved } = await download({ files, dir: 'src' }, '/o/r/blob/main/src/a.ts');
  assert.equal(saved[0]!.name, 'a.ts');
});

test('a private repository goes through the visitor\'s session', async () => {
  const { saved, urls } = await download({ files, dir: 'src', isPrivate: true }, '/o/r/tree/main/src');
  assert.deepEqual(await unzip(saved[0]!.content), { 'src/a.ts': 'a', 'src/deep/b.ts': 'b' });
  assert.ok(!urls.some((url) => url.startsWith('https://raw.')));
});

test('an exhausted API limit does not stop a download', async () => {
  const { saved, last } = await download({ files, dir: 'src', rateLimited: true }, '/o/r/tree/main/src');
  assert.equal(Object.keys(await unzip(saved[0]!.content)).length, 2);
  assert.equal(last.step, 'done');
});

test('a private repository downloads whole while the API limit is exhausted', async () => {
  const { asked, saved } = await download({ files: Object.fromEntries(Array.from({ length: 20 }, (_, i) => ['src/' + i, 'x'])), dir: 'src', isPrivate: true, rateLimited: true }, '/o/r/tree/main/src');
  assert.deepEqual(asked, []);
  assert.equal(Object.keys(await unzip(saved[0]!.content)).length, 20);
});

test('a list the API cuts short is completed', async () => {
  const { saved } = await download({ files, dir: 'src', truncateAt: 1 }, '/o/r/tree/main/src');
  assert.equal(Object.keys(await unzip(saved[0]!.content)).length, 2);
});

test('executables and safe links survive; a link pointing outside becomes plain text', async () => {
  const { saved } = await download({
    files: { 'src/run': '#!', 'src/in': 'run', 'src/out': '../../.ssh/id_ed25519' }, dir: 'src',
    modes: { 'src/run': '100755', 'src/in': '120000', 'src/out': '120000' },
  }, '/o/r/tree/main/src');
  assert.deepEqual(await unzip(saved[0]!.content), { 'src/run*': '#!', 'src/in@': 'run', 'src/out': '../../.ssh/id_ed25519' });
});

test('LFS files arrive as the real file', async () => {
  const real = 'the real thing';
  const pointer = 'version https://git-lfs.github.com/spec/v1\noid sha256:' + createHash('sha256').update(real).digest('hex') + '\nsize ' + real.length + '\n';
  const { saved } = await download({ files: { 'src/big.bin': pointer, 'src/a': 'a' }, dir: 'src', lfs: { 'src/big.bin': real } }, '/o/r/tree/main/src');
  assert.equal((await unzip(saved[0]!.content))['src/big.bin'], real);
});

test('tampered or cut-off content never reaches the ZIP unnoticed', async () => {
  const bad = () => new Response('tampered');
  const once = await download({ files, dir: 'src', broken: { 'src/a.ts': [bad] } }, '/o/r/tree/main/src');
  assert.equal((await unzip(once.saved[0]!.content))['src/a.ts'], 'a');
  const always = await download({ files, dir: 'src', broken: { 'src/a.ts': Array(5).fill(bad) } }, '/o/r/tree/main/src', [], ['save']);
  assert.deepEqual(always.asked, [{ step: 'partial', name: 'src', failed: ['a.ts'], files: 2 }]);
  assert.deepEqual(await unzip(always.saved[0]!.content), { 'src/deep/b.ts': 'b' });
});

test('trying again fetches only what is missing', async () => {
  const down = () => new Response('', { status: 500 });
  const { saved, urls } = await download({ files, dir: 'src', broken: { 'src/a.ts': Array(5).fill(down) } }, '/o/r/tree/main/src', [], ['retry']);
  assert.equal(Object.keys(await unzip(saved[0]!.content)).length, 2);
  assert.equal(urls.filter((url) => url.endsWith('b.ts')).length, 1);
});

test('a very large folder is asked about, then refused with a way out', async () => {
  const many = Object.fromEntries(Array.from({ length: LIMITS.askFiles + 1 }, (_, i) => ['src/' + i, '']));
  const asked = await download({ files: many, dir: 'src' }, '/o/r/tree/main/src', [], ['go']);
  assert.equal(asked.asked[0]!.step, 'large');
  assert.equal(asked.last.step, 'done');
  const huge = await download({ files, dir: 'src', sizes: { 'src/a.ts': LIMITS.maxBytes + 1 } }, '/o/r/tree/main/src');
  assert.deepEqual(huge.last, { step: 'failed', name: 'src', reason: 'too-large', files: 2, bytes: LIMITS.maxBytes + 2, command: 'git clone --filter=blob:none --sparse --branch main https://github.com/o/r.git && git -C r sparse-checkout set src' });
  assert.equal(huge.saved.length, 0);
});

test('says what went wrong', async () => {
  assert.deepEqual((await download({ files, pageGone: true }, '/o/r/tree/main/src')).last, { step: 'failed', name: 'src', reason: 'missing' });
  const only = await download({ files: {}, dir: 'vendor', submodules: ['vendor/x'] }, '/o/r/tree/main/vendor');
  assert.deepEqual(only.last, { step: 'failed', name: 'vendor', reason: 'empty' });
  const some = await download({ files, dir: 'src', submodules: ['src/lib'] }, '/o/r/tree/main/src');
  assert.deepEqual(some.last, { step: 'done', name: 'src', submodules: 1, renamed: 0 });
});

test('a path that would escape the folder is reported, not written', async () => {
  const { asked, saved } = await download({ files: { 'src/a': 'a', 'src/../../evil': 'x' }, dir: 'src' }, '/o/r/tree/main/src', [], ['save']);
  assert.equal(asked[0]!.step, 'partial');
  assert.deepEqual(await unzip(saved[0]!.content), { 'src/a': 'a' });
});

test('cancelling saves nothing and says nothing more, however late', async () => {
  const moments: [string, Choice[], (status: Status & { step: 'fetching' }) => boolean][] = [
    ['at the start', [], () => true],
    ['when the last file is in', [], (status) => status.done === status.files],
    ['when a single file is in', [{ rest: 'main/src/a.ts', folder: false }], (status) => status.bytes === 1],
  ];
  for (const [moment, choices, now] of moments) {
    const abort = new AbortController();
    const seen: Status[] = [];
    await run('/o/r/tree/main/src', choices, {
      show: (status) => { seen.push(status); if (status.step === 'fetching' && now(status)) abort.abort(new Error('cancelled')); },
      ask: async () => assert.fail(),
      save: () => assert.fail('saved after cancelling ' + moment),
    }, abort.signal, github({ files, dir: 'src' }));
    assert.ok(abort.signal.aborted, moment);
    assert.equal(seen.at(-1)!.step, 'fetching', moment);
  }
});

test('names a Mac cannot tell apart are both kept, and mentioned', async () => {
  const { saved, last } = await download({ files: { 'src/Mark.h': '1', 'src/mark.h': '2', 'src/MARK.H': '3', 'src/ż': '4', 'src/ż': '5' }, dir: 'src' }, '/o/r/tree/main/src');
  assert.deepEqual(Object.keys(await unzip(saved[0]!.content)), ['src/Mark.h', 'src/mark (2).h', 'src/MARK (3).H', 'src/ż', 'src/ż (2)']);
  assert.deepEqual(last, { step: 'done', name: 'src', submodules: 0, renamed: 3 });
});

test('an address with a short commit or HEAD finds its files', async () => {
  for (const spelling of ['ccccccc', 'HEAD']) {
    const file = await download({ files, ref: oid, dir: 'src' }, '/o/r/blob/' + spelling + '/src/a.ts');
    assert.equal(file.saved[0]?.name, 'a.ts', spelling);
    for (const inLink of [spelling, oid]) {
      const folder = await download({ files, ref: oid, dir: 'src' }, '/o/r/tree/' + spelling + '/src', [{ rest: inLink + '/src/deep', folder: true }]);
      assert.equal(folder.saved[0]?.name, 'deep.zip', spelling + ' ' + inLink);
    }
  }
});

test('LFS files are weighed before they are fetched', async () => {
  const pointer = (size: number) => 'version https://git-lfs.github.com/spec/v1\noid sha256:' + 'a'.repeat(64) + '\nsize ' + size + '\n';
  const world = (size: number): World => ({ files: { 'src/1': pointer(size), 'src/2': pointer(size), 'src/a': 'a' }, dir: 'src', lfs: { 'src/1': '', 'src/2': '' } });
  const asked: Status[] = [];
  const net = github(world(LIMITS.askBytes));
  const abort = new AbortController();
  await run('/o/r/tree/main/src', [], { show: () => {}, ask: async (status) => { asked.push(status); abort.abort(new Error('no')); throw new Error('no'); }, save: () => assert.fail() }, abort.signal, net);
  assert.equal(asked[0]?.step, 'large');
  assert.ok(!net.urls.some((url) => url.includes('github.com/o/r/raw/')), 'nothing heavy was requested before the answer');
  const refused = await download(world(LIMITS.maxBytes), '/o/r/tree/main/src');
  assert.equal(refused.last.step === 'failed' && refused.last.reason, 'too-large');
});

test('a file that only looks like an LFS pointer is saved as it is', async () => {
  const text = 'version https://git-lfs.github.com/spec/v1\noid sha256:' + 'b'.repeat(64) + '\nsize 5\n';
  const { saved } = await download({ files: { 'src/sample': text, 'src/a': 'a' }, dir: 'src' }, '/o/r/tree/main/src');
  assert.equal((await unzip(saved[0]!.content))['src/sample'], text);
});

test('submodules are counted where they matter, also without the API', async () => {
  const modules = '[submodule "x"]\n\tpath = src/lib\n\turl = ../x\n[submodule "y"]\n\tpath = other/lib\n';
  const alone = await download({ files, submodules: ['vendor'] }, '/o/r', [{ rest: 'main/README.md', folder: false }]);
  assert.equal(alone.last.step === 'done' && alone.last.submodules, 0);
  const without = await download({ files: { ...files, '.gitmodules': modules }, dir: 'src', isPrivate: true }, '/o/r/tree/main/src');
  assert.equal(without.last.step === 'done' && without.last.submodules, 1);
});

test('scripts stay runnable when GitHub does not give file modes', async () => {
  const { saved } = await download({ files: { 'src/run': '#!/bin/sh', 'src/a': 'a' }, dir: 'src', isPrivate: true }, '/o/r/tree/main/src');
  assert.deepEqual(Object.keys(await unzip(saved[0]!.content)), ['src/run*', 'src/a']);
});

test('large files wait for room, small ones do not', async () => {
  const names = ['src/1', 'src/2', 'src/3', 'src/4'];
  const world: World = { files: Object.fromEntries(names.map((name) => [name, name])), dir: 'src', sizes: Object.fromEntries(names.map((name) => [name, 40 * 2 ** 20])) };
  const net = github(world);
  let active = 0;
  let most = 0;
  const plain = net.fetch.bind(net);
  net.fetch = async (url, init) => {
    if (!url.startsWith('https://raw.')) return plain(url, init);
    most = Math.max(most, ++active);
    await new Promise((done) => setTimeout(done, 5));
    active--;
    return plain(url, init);
  };
  const saved: unknown[] = [];
  await run('/o/r/tree/main/src', [], { show: () => {}, ask: async () => 'go', save: (content) => saved.push(content) }, new AbortController().signal, net);
  assert.equal(saved.length, 1);
  assert.equal(most, 1, 'two of these would not fit together');
});
