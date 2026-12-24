// The built script in the WebKit of early 2024, on the real github.com: the oldest Safari we support.
// It runs in Docker with no Safari around it, so the extension API is a stub and the popup is not covered.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { webkit } from 'playwright';

const BUTTON = "[...document.querySelectorAll('[data-ghd=button]')].find((host) => host.offsetWidth)?.shadowRoot";
const CARD = "document.querySelector('[data-ghd=card]')?.shadowRoot.querySelector('.card:popover-open')";
const [script, style] = ['content.js', 'content.css'].map((name) => readFileSync('/ext/' + name, 'utf8'));

let browser;
let page;
before(async () => {
  browser = await webkit.launch();
  console.log('WebKit ' + browser.version());
  page = await (await browser.newContext({ bypassCSP: true, viewport: { width: 1280, height: 900 } })).newPage();
});
after(() => browser.close());

// Not waitForFunction: GitHub's content security policy refuses it.
async function until(js, ms = 25_000) {
  for (const end = Date.now() + ms; ; await page.waitForTimeout(150)) {
    if (await page.evaluate(js).catch(() => false)) return;
    assert.ok(Date.now() < end, 'never true: ' + js);
  }
}
async function open(path) {
  await page.goto('https://github.com' + path);
  await page.addStyleTag({ content: style });
  await page.evaluate("globalThis.browser = { runtime: { id: 'test', onMessage: { addListener() {}, removeListener() {} } } }");
  await page.addScriptTag({ content: script });
  await until('!!(' + BUTTON + ") && !!document.querySelector('.ghd-pick')");
}
const press = (selector) => page.evaluate(BUTTON + ".querySelector('" + selector + "').click()");
const label = () => page.evaluate(BUTTON + ".querySelector('.download').innerText.replace(/\\s+/g, ' ').trim()");
async function download() {
  const [file] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), press('.download')]);
  const list = "import sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print('\\n'.join(z.namelist()))";
  return execFileSync('python3', ['-c', list, await file.path()], { encoding: 'utf8' }).trim().split('\n');
}

test('downloads a folder', async () => {
  await open('/twbs/bootstrap/tree/v5.3.3/js/src');
  const names = await download();
  assert.ok(names.includes('src/dom/event-handler.js') && names.every((name) => name.startsWith('src/')), String(names));
});

test('downloads just the ticked rows', async () => {
  await open('/twbs/bootstrap/tree/v5.3.3/js/src');
  await page.evaluate("[...document.querySelectorAll('.ghd-pick input')].filter((box) => box.offsetParent && /alert|button/.test(box.ariaLabel)).forEach((box) => box.click())");
  await until(BUTTON + ".querySelector('.download').innerText.includes('2')");
  assert.equal(await label(), 'Download 2');
  assert.deepEqual((await download()).filter((name) => !name.endsWith('/')).sort(), ['src/alert.js', 'src/button.js']);
});

test('the menu opens, and its colours resolve in light and dark', async () => {
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    await open('/twbs/bootstrap/tree/v5.3.3/js/src');
    await press('.caret');
    await until(BUTTON + ".querySelector('.menu').matches(':popover-open')");
    const fill = await page.evaluate('getComputedStyle(' + BUTTON + ".querySelector('.menu')).backgroundColor");
    assert.notEqual(fill, 'rgba(0, 0, 0, 0)', colorScheme);
  }
});

test('refuses a folder that is too large, with a git command', async () => {
  await open('/torvalds/linux/tree/v6.6/drivers');
  await press('.download');
  await until('/too large/i.test(' + CARD + '?.innerText) && /git command/i.test(' + CARD + '.innerText)', 90_000);
});
