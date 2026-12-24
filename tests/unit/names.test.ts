import assert from 'node:assert/strict';
import { test } from 'node:test';
import { display, entryPath, fileName, leaf, linkStaysInside, Names, parent } from '../../src/core/names.ts';

test('entry paths cannot leave the folder they are unpacked into', () => {
  for (const path of ['../x', 'a/../../x', '/etc/passwd', 'a//b', './a', 'a/.', '', 'a/..\\..\\x', '.git/hooks/post-checkout', 'sub/.GIT/config', 'a\0b']) {
    assert.equal(entryPath(path), null, JSON.stringify(path));
  }
  assert.equal(entryPath('src/a b/ż…😀.ts'), 'src/a b/ż…😀.ts');
  assert.equal(entryPath('.github/..config'), '.github/..config');
  assert.equal(entryPath('win\\name'), 'win_name');
});

test('links are kept only while they point inside the download', () => {
  assert.ok(linkStaysInside('a/b/link', '../c'));
  assert.ok(linkStaysInside('a/link', './..'));
  assert.ok(linkStaysInside('link', '.'));
  for (const [entry, target] of [['link', '../x'], ['a/link', '../../x'], ['link', '/etc/passwd'], ['a/link', 'b/../../../x'], ['key', 'a/a/a/../../../x'], ['link', 'a/../b'], ['link', ''], ['link', '..\\x']] as const) {
    assert.equal(linkStaysInside(entry, target), false, entry + ' -> ' + target);
  }
});

test('download names keep their language and lose what could mislead', () => {
  assert.equal(fileName('zażółć 日本.md'), 'zażółć 日本.md');
  assert.equal(fileName('photo\u202egpj.exe'), 'photogpj.exe');
  assert.equal(fileName('a/b:c\\d'), 'a-b-c-d');
  for (const name of ['', '..', '.', '\u0000']) assert.equal(fileName(name), 'download');
  assert.equal(display('a\u202eb\nc'), 'a\ufffdb\ufffdc');
});

test('a second file with the same name on a Mac gets its own', () => {
  const names = new Names();
  assert.deepEqual(['a/B.txt', 'a/b.txt', 'a/b (2).txt', 'A/.env', 'a/.ENV', 'dir.d/x', 'dir.d/X'].map((name) => names.claim(name)),
    ['a/B.txt', 'a/b (2).txt', 'a/b (2) (2).txt', 'A/.env', 'a/.ENV (2)', 'dir.d/x', 'dir.d/X (2)']);
});

test('leaf and parent', () => {
  assert.deepEqual([leaf('a/b/c'), leaf('a'), parent('a/b/c'), parent('a')], ['c', 'a', 'a/b', '']);
});
