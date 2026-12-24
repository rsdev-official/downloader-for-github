// The built extension, in WebKit's extension runtime, on the real github.com.
// Public repositories only; needs a network and about ten of GitHub's 60 API calls an hour.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { after, before, beforeEach, test } from 'node:test';
import { launch, withFetch } from './browser.mjs';

const BUTTON = "[...document.querySelectorAll('[data-ghd=button]')].find((host) => host.offsetWidth)?.shadowRoot";
const CARD = "document.querySelector('[data-ghd=card]')?.shadowRoot.querySelector('.card:popover-open')";

let main;
let tab;
before(async () => { tab = main = await launch(); });
after(() => main.close());
/** Runs a test in a tab whose requests are tampered with. */
const tampered = (wrap, body) => async () => {
  tab = await launch({ extension: withFetch(wrap) });
  try { await body(); } finally { tab.close(); tab = main; }
};
const settle = (ms) => new Promise((done) => setTimeout(done, ms));
beforeEach(() => tab.send('clearDownloads'));

const ready = () => tab.waitFor('return !!' + BUTTON + " && !!document.querySelector('.ghd-pick')");
const open = async (path) => { await tab.goto('https://github.com' + path); await ready(); };
const press = (selector) => tab.eval(BUTTON + '.querySelector(' + JSON.stringify(selector) + ').click()');
const LABEL = BUTTON + ".querySelector('.download').innerText.replace(/\\s+/g, ' ')";
const label = () => tab.eval('return ' + LABEL);
const names = (path) => execFileSync('unzip', ['-Z1', path], { encoding: 'utf8', maxBuffer: 2 ** 26 }).trim().split('\n');
const boxes = () => tab.eval("return [...document.querySelectorAll('.ghd-pick input')].filter((box) => box.offsetParent).map((box) => { const r = box.getBoundingClientRect(); return { name: box.ariaLabel, x: r.x + 8, y: r.y + 8 }; })");
const sound = (path) => assert.match(execFileSync('unzip', ['-tq', path], { encoding: 'utf8' }), /No errors/);

test('asks for github.com and nothing else', async () => {
  const manifest = await tab.send('manifest');
  assert.deepEqual([manifest.errors, manifest.permissions, manifest.hosts, manifest.background], [[], [], ['https://github.com/*'], false]);
});

test('downloads a folder', async () => {
  await open('/twbs/bootstrap/tree/v5.3.3/js/src');
  assert.equal(await tab.eval("return document.querySelectorAll('[data-ghd=button]').length <= 2"), true);
  await press('.download');
  const saved = await tab.waitForDownload();
  assert.equal(saved.name, 'src.zip');
  sound(saved.path);
  const list = names(saved.path);
  assert.ok(list.includes('src/dom/event-handler.js') && list.every((name) => name.startsWith('src/')), String(list));
  await tab.waitFor('return ' + LABEL + " === 'Downloaded'", { timeout: 3000 });
});

test('selects with the mouse, a range with Shift, and downloads just that', async () => {
  await open('/twbs/bootstrap/tree/v5.3.3/js/src');
  const rows = await boxes();
  await tab.send('mouse', { type: 'move', x: rows[2].x + 80, y: rows[2].y });
  await tab.waitFor("return getComputedStyle(document.querySelector('tr:hover .react-directory-row-name-cell-large-screen .ghd-pick')).opacity === '1'");
  await tab.send('mouse', { type: 'click', x: rows[2].x, y: rows[2].y });
  await tab.send('mouse', { type: 'click', x: rows[4].x, y: rows[4].y, shift: true });
  await tab.waitFor('return ' + LABEL + " === 'Download 3'");
  assert.equal(await tab.eval('return location.pathname'), '/twbs/bootstrap/tree/v5.3.3/js/src', 'a click on the box does not open the row');
  await press('.download');
  const saved = await tab.waitForDownload();
  const chosen = rows.slice(2, 5).map((row) => row.name.replace('Select ', ''));
  assert.deepEqual([...new Set(names(saved.path).map((name) => name.split('/')[1]))].sort(), chosen.sort());
  await tab.waitFor("return document.querySelectorAll('.ghd-pick :checked').length === 0");
});

test('a single file keeps its name, a joined folder row its contents', async () => {
  await open('/twbs/bootstrap');
  await tab.eval("[...document.querySelectorAll('.ghd-pick input')].find((box) => box.offsetParent && box.ariaLabel === 'Select LICENSE').click()");
  await press('.download');
  assert.equal((await tab.waitForDownload()).name, 'LICENSE');
  await tab.send('clearDownloads');
  await open('/twbs/bootstrap/tree/main');
  const joined = (await boxes()).find((box) => box.name === 'Select bootstrap-release');
  assert.ok(joined, 'the row .cursor/skills/bootstrap-release');
  await tab.send('mouse', { type: 'click', x: joined.x, y: joined.y });
  await tab.waitFor('return ' + LABEL + " === 'Download 1'");
  await press('.download');
  const saved = await tab.waitForDownload();
  assert.equal(saved.name, 'bootstrap-release.zip');
  assert.ok(names(saved.path).includes('bootstrap-release/SKILL.md'));
});

test('the front page hands over GitHub\'s own archive', async () => {
  await open('/twbs/bootstrap');
  await press('.download');
  const saved = await tab.waitForDownload();
  assert.match(saved.url, /^https:\/\/codeload\.github\.com\/twbs\/bootstrap\/zip\//);
});

test('follows GitHub from page to page without a reload', async () => {
  await open('/twbs/bootstrap/tree/v5.3.3');
  await tab.eval("[...document.querySelectorAll('.ghd-pick input')].find((box) => box.offsetParent).click()");
  await tab.eval("[...document.querySelectorAll('a[title=\"build\"]')].find((link) => link.offsetWidth).click()");
  await tab.waitFor("return location.pathname.endsWith('/build') && [...document.querySelectorAll('.ghd-pick input')].some((box) => box.offsetParent && box.dataset.rest.includes('/build/'))");
  await ready();
  assert.equal(await label(), 'Download', 'a selection does not follow to another folder');
  await tab.eval('history.back()');
  await tab.waitFor("return location.pathname.endsWith('/v5.3.3')");
  await ready();
  await tab.eval("[...document.querySelectorAll('a[href$=\"/build/build-plugins.mjs\"], a[title=\"LICENSE\"]')].find((link) => link.offsetWidth).click()");
  await tab.waitFor("return location.pathname.includes('/blob/')");
  await settle(1000);
  assert.equal(await tab.eval("return document.querySelectorAll('[data-ghd], .ghd-pick').length"), 0);
});

// In a tab of its own: after an update the harness, unlike Safari, sometimes loses the popup's messages for good.
test('an update of the extension replaces the old button in open tabs', tampered('(fetch) => fetch', async () => {
  await open('/twbs/bootstrap/tree/v5.3.3/js/src');
  const buttons = () => tab.eval("return [...document.querySelectorAll('[data-ghd=button]')].filter((host) => host.offsetWidth).length");
  assert.equal(await buttons(), 1);
  await tab.eval('document.querySelector("[data-ghd=button]").id = "old"');
  await tab.send('update');
  await tab.waitFor("return !document.getElementById('old') && [...document.querySelectorAll('[data-ghd=button]')].some((host) => host.offsetWidth)");
  await new Promise((done) => setTimeout(done, 500));
  assert.equal(await buttons(), 1);
  await press('.download');
  assert.equal((await tab.waitForDownload()).name, 'src.zip');
}));

test('the menu works from the keyboard', async () => {
  await open('/twbs/bootstrap/tree/v5.3.3/build');
  await press('.caret');
  const focused = (name) => tab.waitFor('return ' + BUTTON + '.activeElement?.innerText === ' + JSON.stringify(name));
  await focused('Select all');
  const ends = await tab.eval("return ['.menu', '.group'].map((part) => " + BUTTON + '.querySelector(part).getBoundingClientRect().right)');
  assert.ok(Math.abs(ends[0] - ends[1]) < 1, 'the menu ends where the button does: ' + ends);
  await tab.send('key', { chars: '\uF701', code: 125 });
  await focused('Copy git command for this folder');
  await tab.send('key', { chars: '\u001b', code: 53 });
  await tab.waitFor('return !' + BUTTON + ".querySelector('.menu').matches(':popover-open')");
  await press('.menu button');
  assert.equal(await label(), 'Download All');
  await press('.menu button');
  assert.equal(await label(), 'Download');
});

test('never takes room from GitHub\'s own buttons', async () => {
  try {
    await tab.send('size', { width: 1100, height: 800 });
    await open('/twbs/bootstrap');
    await tab.eval("[...document.querySelectorAll('.ghd-pick input')].filter((box) => box.offsetParent).slice(0, 3).forEach((box) => box.click())");
    for (const width of [1100, 1280, 1240, 1200, 1160, 1120, 1060, 1020, 780, 560]) {
      await tab.send('size', { width, height: 800 });
      await tab.waitFor('return innerWidth === ' + width);
      await settle(250);
      const [code, table, ours, theirs] = await tab.eval(`const seen = (selector) => [...document.querySelectorAll(selector)].find((element) => element.offsetWidth);
        const branch = seen('button:has(.octicon-git-branch):has(.octicon-triangle-down)');
        const right = [seen('button[data-variant=primary]:has(.octicon-code)'), seen('table[aria-labelledby=folders-and-files]')].map((element) => element.getBoundingClientRect().right);
        const hosts = [...document.querySelectorAll('[data-ghd=button]')];
        const ours = branch.offsetWidth;
        for (const host of hosts) host.style.display = 'none';
        const theirs = branch.offsetWidth;
        for (const host of hosts) host.style.display = '';
        return [...right, ours, theirs]`);
      assert.ok(code <= table + 1, width + 'px: Code ends at ' + code + ', the table at ' + table);
      assert.equal(ours, theirs, width + 'px: the branch name keeps its room');
      assert.equal(await tab.eval('return ' + BUTTON + ".querySelector('.download').ariaLabel"), 'Download 3 selected');
    }
  } finally {
    await tab.send('size', { width: 1280, height: 860 });
  }
});

test('a huge folder is refused with its size and a git command', async () => {
  await open('/torvalds/linux/tree/v6.12/drivers');
  await press('.download');
  const text = await tab.waitFor('return ' + CARD + "?.innerText.includes('Too large') && " + CARD + '.innerText', { timeout: 40_000 });
  assert.match(text, /[\d,]+ files, .+\. The limit is 10,000 files or 2\u00a0GB\./);
  assert.match(text, /Copy git command/);
});

test('"Select all" means the folder, not the 1,000 rows GitHub draws', async () => {
  await open('/DefinitelyTyped/DefinitelyTyped/tree/master/types');
  await press('.caret');
  await press('.menu button');
  assert.equal(await label(), 'Download All');
  // GitHub draws the first 100 rows at once and the others when it gets to them.
  await tab.waitFor("return document.querySelectorAll('.react-directory-row').length > 900");
  await settle(500);
  assert.equal(await label(), 'Download All');
  const untick = () => tab.eval("[...document.querySelectorAll('.ghd-pick input')].find((box) => box.offsetParent).click()");
  await untick();
  assert.equal(await label(), 'Download 999');
  await untick();
  assert.equal(await label(), 'Download All');
  await press('.download');
  const text = await tab.waitFor('return ' + CARD + "?.innerText.includes('Too large') && " + CARD + '.innerText', { timeout: 40_000 });
  assert.ok(Number(/([\d,]+) files/.exec(text)[1].replaceAll(',', '')) > 10_000, text);
});

test('a download can be hidden, brought back and cancelled', async () => {
  await open('/torvalds/linux/tree/v6.12/fs');
  await tab.eval('performance.setResourceTimingBufferSize(20000)');
  await press('.download');
  await tab.waitFor('return ' + CARD + "?.innerText.includes('Download fs?')", { timeout: 40_000 });
  await tab.eval(CARD + ".querySelector('.primary').click()");
  await tab.waitFor('return ' + CARD + "?.innerText.includes('Downloading fs')");
  await tab.eval(CARD + ".querySelector('.close').click()");
  await tab.waitFor('return !(' + CARD + ')');
  assert.equal(await label(), 'Downloading', 'hiding the card does not stop the download');
  await press('.download');
  await tab.waitFor('return ' + CARD + "?.innerText.includes('Downloading fs')");
  await tab.waitFor("return performance.getEntriesByType('resource').filter((entry) => entry.name.startsWith('https://raw.')).length > 50");
  const cancelled = await tab.eval(CARD + ".querySelector('footer button').click(); return performance.now()");
  await tab.waitFor('return !(' + CARD + ')');
  assert.equal(await label(), 'Download');
  await settle(2000);
  // By when they start: those already on their way are listed only once they end, which can be later.
  assert.equal(await tab.eval("return performance.getEntriesByType('resource').filter((entry) => entry.name.startsWith('https://raw.') && entry.startTime > " + cancelled + ').length'), 0, 'no request starts after Cancel');
  assert.deepEqual(await tab.send('downloads'), []);
});

test('a question survives a hidden card, and leaves with its answer', tampered('(fetch) => async (...args) => { await new Promise((done) => setTimeout(done, 1200)); return fetch(...args); }', async () => {
  await open('/torvalds/linux/tree/v6.12/fs');
  await press('.download');
  await tab.waitFor('return ' + CARD + "?.innerText.includes('Reading fs')");
  await tab.eval(CARD + ".querySelector('.close').click()");
  await tab.waitFor('return ' + CARD + "?.innerText.includes('Download fs?')", { timeout: 40_000 });
  await tab.eval(CARD + ".querySelector('.primary').click()");
  await tab.waitFor('return !(' + CARD + ')', { timeout: 1000 });
  assert.equal(await label(), 'Downloading');
}));

test('failed files are named, and the rest can be saved', tampered("(fetch) => (url, init) => /(modal|tab)\\.js$/.test(url) ? Promise.resolve(new Response('', { status: 404 })) : fetch(url, init)", async () => {
  await open('/twbs/bootstrap/tree/v5.3.3/js/src');
  await press('.download');
  const text = await tab.waitFor('return ' + CARD + "?.innerText.includes('could not be downloaded') && " + CARD + '.innerText');
  assert.match(text, /^2 of 26 files could not be downloaded\s+modal\.js\s+tab\.js/);
  assert.ok(await tab.eval('const card = ' + CARD + '; return card.scrollWidth <= card.clientWidth'), 'everything fits the card');
  assert.deepEqual(await tab.send('downloads'), [], 'nothing is saved before the answer');
  await tab.eval('[...' + CARD + ".querySelectorAll('footer button')].find((button) => button.innerText === 'Save the rest').click()");
  assert.equal(names((await tab.waitForDownload()).path).filter((name) => !name.endsWith('/')).length, 24);
}));

test('the keyboard is never dropped', async () => {
  await open('/torvalds/linux/tree/v6.12/fs');
  const enter = () => tab.send('key', { chars: '\r', code: 36 });
  await tab.eval(BUTTON + ".querySelector('.download').focus()");
  await enter();
  await tab.waitFor('return ' + CARD + "?.getRootNode().activeElement?.innerText === 'Download'", { timeout: 40_000 });
  await enter();
  await tab.waitFor('return ' + CARD + "?.innerText.includes('Downloading fs')");
  assert.equal(await tab.eval("return document.activeElement.dataset.ghd"), 'card');
  await tab.send('key', { chars: '\u001b', code: 53 });
  await tab.waitFor('return !(' + CARD + ')');
  assert.equal(await tab.eval("return document.activeElement.dataset.ghd"), 'button', 'hiding the card returns the keyboard to the button');
  await press('.download');
  await tab.eval(CARD + ".querySelector('footer button').click()");
});

test('the toolbar popup downloads a file page', async () => {
  await tab.goto('https://github.com/twbs/bootstrap/blob/v5.3.3/package.json');
  await tab.send('popup');
  await tab.waitFor("return document.querySelector('h1')?.innerText === 'package.json'", { target: 'popup' });
  await tab.popupEval("document.querySelector('button').click()");
  assert.equal((await tab.waitForDownload()).name, 'package.json');
});

test('a popup left open does not put the button in before GitHub is ready', async () => {
  await tab.goto('https://github.com/twbs/bootstrap/tree/v5.3.3/js/src');
  await tab.send('popup');
  for (let round = 0; round < 6; round++) {
    await tab.goto('https://github.com/twbs/bootstrap/tree/v5.3.3/' + (round % 2 ? 'js/src' : 'build'));
    const ready = await tab.waitFor('const host = [...document.querySelectorAll("[data-ghd=button]")].find((host) => host.offsetWidth); return host && [document.querySelector("react-app").classList.contains("loaded")]');
    assert.deepEqual(ready, [true]);
  }
});

test('the popup offers to reload a page it cannot reach', tampered('() => { throw new Error("no script in this page"); }', async () => {
  await tab.goto('https://github.com/twbs/bootstrap/tree/v5.3.3/js/src');
  await tab.send('popup');
  await tab.waitFor("return document.body.innerText.includes('Reload the page')", { target: 'popup' });
  await tab.eval('window.old = true');
  await tab.popupEval("document.querySelector('button').click()");
  await tab.waitFor('return !window.old && document.readyState === "complete"');
}));

test('the toolbar popup elsewhere', async () => {
  await tab.goto('https://github.com/pricing');
  await tab.send('popup');
  await tab.waitFor("return document.body.innerText.includes('Open a folder on GitHub')", { target: 'popup' });
});

test('nothing went wrong unseen', async () => {
  assert.deepEqual(await tab.send('warnings'), []);
});
