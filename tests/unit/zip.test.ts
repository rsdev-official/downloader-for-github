import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { randomFillSync } from 'node:crypto';
import { assemble, EXECUTABLE, pack, SYMLINK } from '../../src/core/zip.ts';

const text = (value: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(value);

test('other tools read the archive back exactly', async () => {
  const noise = new Uint8Array(700_000);
  for (let at = 0; at < noise.length; at += 65_536) randomFillSync(noise, at, Math.min(65_536, noise.length - at));
  const files: [string, Uint8Array<ArrayBuffer>, number?][] = [
    ['folder/empty', new Uint8Array(0)],
    ['folder/readme.md', text('hello '.repeat(10_000))],
    ['folder/noise.bin', noise],
    ['folder/run.sh', text('#!/bin/sh\necho ok\n'), EXECUTABLE],
    ['folder/zażółć/日本 😀.txt', text('unicode')],
    ['folder/link', text('readme.md'), SYMLINK],
  ];
  const entries = await Promise.all(files.map(([path, bytes, mode]) => pack(path, bytes, mode)));
  assert.equal(entries[1]!.deflated, true);
  assert.equal(entries[2]!.deflated, false, 'what does not shrink is stored');
  assert.equal(entries[2]!.data instanceof Blob, true, 'large data leaves the heap');

  const dir = mkdtempSync(join(tmpdir(), 'ghd-zip-'));
  const archive = join(dir, 'a.zip');
  writeFileSync(archive, new Uint8Array(await assemble(entries, new Date(2026, 11, 23, 10, 20, 30)).arrayBuffer()));

  const listing = execFileSync('python3', ['-I', '-c', 'import json,sys,zipfile\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint(json.dumps([[i.filename,i.file_size,i.external_attr>>16,list(i.date_time)] for i in z.infolist()]))', archive], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(listing), files.map(([path, bytes, mode]) => [path, bytes.length, mode === SYMLINK ? 0o120777 : mode ?? 0o100644, [2026, 12, 23, 10, 20, 30]]));

  // ditto is what Finder's Archive Utility uses.
  const tools: [string, string[]][] = [['unzip', ['-q', archive, '-d', join(dir, 'unzip')]]];
  if (process.platform === 'darwin') tools.push(['ditto', ['-x', '-k', archive, join(dir, 'ditto')]]);
  for (const [tool, args] of tools) {
    execFileSync(tool, args);
    const out = join(dir, tool);
    for (const [path, bytes, mode] of files) {
      if (mode === SYMLINK) assert.equal(readlinkSync(join(out, path)), 'readme.md');
      else assert.deepEqual(new Uint8Array(readFileSync(join(out, path))), bytes, tool + ' ' + path);
    }
    assert.ok(lstatSync(join(out, 'folder/run.sh')).mode & 0o100, tool + ' keeps the executable bit');
  }
});

test('a broken compressor still leaves a valid archive', async (t) => {
  const native = await pack('x', text('hello '.repeat(100)));
  t.mock.method(globalThis, 'CompressionStream', function () { throw new TypeError('Invalid type'); });
  const stored = await pack('x', text('hello '.repeat(100)));
  assert.equal(stored.deflated, false);
  assert.equal(stored.crc, native.crc);
});

test('ten thousand files stay a valid archive', async () => {
  const one = await pack('x', text('x'));
  const blob = assemble(Array.from({ length: 10_000 }, (_, i) => ({ ...one, path: 'many/' + i })));
  const archive = join(mkdtempSync(join(tmpdir(), 'ghd-zip-')), 'many.zip');
  writeFileSync(archive, new Uint8Array(await blob.arrayBuffer()));
  assert.match(execFileSync('unzip', ['-tq', archive], { encoding: 'utf8' }), /No errors/);
});
