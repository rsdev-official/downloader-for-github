import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { lfsPointer, matchesBlob, matchesPointer } from '../../src/core/integrity.ts';

const bytes = new TextEncoder().encode('some content\n');

test('checksums agree with git', async () => {
  const id = execFileSync('git', ['hash-object', '--stdin'], { input: bytes, encoding: 'utf8' }).trim();
  assert.ok(await matchesBlob(bytes, id));
  assert.equal(await matchesBlob(bytes.slice(1), id), false);
  const id256 = createHash('sha256').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
  assert.ok(await matchesBlob(bytes, id256));
});

test('LFS pointers are recognised and checked', async () => {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const pointer = lfsPointer(new TextEncoder().encode('version https://git-lfs.github.com/spec/v1\noid sha256:' + sha256 + '\nsize ' + bytes.length + '\n'));
  assert.deepEqual(pointer, { sha256, size: bytes.length });
  assert.ok(await matchesPointer(bytes, pointer!));
  assert.equal(await matchesPointer(bytes.slice(1), pointer!), false);
  assert.equal(lfsPointer(bytes), null);
  assert.equal(lfsPointer(new TextEncoder().encode('version https://git-lfs.github.com/spec/v1\noid sha256:nope\nsize 3\n')), null);
});
