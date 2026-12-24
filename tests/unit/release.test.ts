import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path: string): string => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const manifest = JSON.parse(read('GHDownloader Extension/Resources/manifest.json'));

test('one version everywhere', () => {
  const project = [...read('GHDownloader.xcodeproj/project.pbxproj').matchAll(/MARKETING_VERSION = (.+);/g)].map((match) => match[1]);
  assert.deepEqual(new Set([JSON.parse(read('package.json')).version, manifest.version, ...project]), new Set([manifest.version]));
});

test('the extension asks for github.com and nothing else', () => {
  assert.deepEqual(manifest.host_permissions, ['https://github.com/*']);
  assert.deepEqual(manifest.content_scripts[0].matches, ['https://github.com/*']);
  for (const key of ['permissions', 'optional_permissions', 'optional_host_permissions', 'background', 'externally_connectable', 'web_accessible_resources']) assert.equal(key in manifest, false, key);
  assert.match(manifest.content_security_policy.extension_pages, /^default-src 'none'; script-src 'self';/);
});

test('ships no third-party code', () => {
  assert.equal(JSON.parse(read('package.json')).dependencies, undefined);
});

test('the source never parses text as markup or code', () => {
  for (const path of ['content.ts', 'popup/popup.ts', 'ui/dom.ts', 'ui/button.ts', 'ui/card.ts', 'ui/rows.ts', 'core/job.ts', 'core/github.ts', 'core/transfer.ts']) {
    assert.doesNotMatch(read('src/' + path), /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/, path);
  }
});

test('every icon the manifest names exists', () => {
  for (const path of [...Object.values(manifest.icons), manifest.action.default_icon] as string[]) {
    assert.ok(existsSync(new URL('../../GHDownloader Extension/Resources/' + path, import.meta.url)), path);
  }
});

test('the app and the website show the same privacy policy', () => {
  const page = read('docs/privacy-policy.html').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
  const paragraphs = [...read('GHDownloader/PrivacyPolicyView.swift').matchAll(/^ {8}"(.+)",$/gm)].map((match) => match[1]!);
  assert.equal(paragraphs.length, 3);
  for (const paragraph of paragraphs) assert.ok(page.includes(paragraph), paragraph);
});
