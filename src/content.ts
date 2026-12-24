import { gitCommand, parsePage, resolve, type Page } from './core/github.ts';
import { nameOf, run, type Choice, type Shell, type Status } from './core/job.ts';
import { fileName } from './core/names.ts';
import { browserNet, Transfer } from './core/transfer.ts';
import { isRequest, type State } from './shared/messages.ts';
import { DownloadButton } from './ui/button.ts';
import { Card } from './ui/card.ts';
import { el } from './ui/dom.ts';
import { Rows } from './ui/rows.ts';

/** Quick jobs finish before a card would be read. */
const CARD_DELAY_MS = 500;
const DONE_MS = 2_000;
/** Long enough for Safari to finish copying a large file out of the page. */
const KEEP_BLOB_MS = 10 * 60_000;

const buttons = new Map<Element, DownloadButton>();
let page: Page | null = null;
let job: { abort: AbortController; answer: ((value: 'go' | 'retry' | 'save') => void) | null; since: number } | null = null;
let status: Status | null = null;
let phase: 'idle' | 'busy' | 'done' = 'idle';
let settle: ReturnType<typeof setTimeout> | undefined;
let again: () => void = () => {};
/** The visitor put the progress card away; clicking the button brings it back. */
let hidden = false;

const rows = new Rows(() => redraw());
const card = new Card({
  answer: (value) => job?.answer?.(value),
  cancel: () => cancel(),
  hide: () => { if (job) hidden = true; putAway(); },
  restart: () => again(),
  copy: (text) => navigator.clipboard.writeText(text),
}, () => [...buttons.values()].map((button) => button.rect).find((rect) => rect.width > 0) ?? null);

// MARK: downloading

function start(byKeyboard = false): void {
  card.byKeyboard = byKeyboard;
  if (job) {
    hidden = false;
    if (status) card.render(status);
    return;
  }
  if (!page) return;
  begin(page.pathname, rows.choices, rows.everything);
}

function begin(pathname: string, ticked: Choice[], everything: boolean): void {
  const abort = new AbortController();
  const mine: NonNullable<typeof job> = { abort, answer: null, since: Date.now() };
  job = mine;
  again = () => begin(pathname, ticked, everything);
  putAway();
  hidden = false;
  clearTimeout(settle);
  phase = 'busy';
  redraw();
  addEventListener('beforeunload', warn);

  let frame = 0;
  const draw = (): void => { if (job === mine && status && !hidden) card.render(status); };
  const later = setTimeout(draw, CARD_DELAY_MS);
  const shell: Shell = {
    show(next) {
      if (abort.signal.aborted) return;
      status = next;
      if (next.step === 'failed' || (next.step === 'done' && next.submodules + next.renamed > 0)) card.render(next);
      else if (next.step === 'done') putAway();
      else if (Date.now() - mine.since >= CARD_DELAY_MS && !frame) {
        frame = requestAnimationFrame(() => { frame = 0; draw(); });
      }
    },
    ask(question) {
      status = question;
      card.render(question);
      phase = 'idle'; // nothing moves until there is an answer
      redraw();
      return new Promise((resolve, reject) => {
        mine.answer = (value) => { mine.answer = null; phase = 'busy'; redraw(); if (hidden) putAway(); resolve(value); };
        abort.signal.addEventListener('abort', () => reject(abort.signal.reason), { once: true });
      });
    },
    save,
  };
  void run(pathname, everything ? [] : ticked, shell, abort.signal).finally(() => {
    clearTimeout(later);
    if (job !== mine) return;
    const saved = status?.step === 'done';
    if (saved && everything && rows.everything && page?.pathname === pathname) rows.clear();
    else if (saved) rows.drop(ticked);
    finish(saved);
  });
}

/** Closes the card without dropping the keyboard focus it held. */
function putAway(): void {
  const back = card.focused;
  card.close();
  if (back) [...buttons.values()].find((button) => button.rect.width > 0)?.focus();
}

function finish(saved: boolean): void {
  job = null;
  removeEventListener('beforeunload', warn);
  phase = saved ? 'done' : 'idle';
  if (saved) {
    if (!card.open) card.announce('Downloaded');
    settle = setTimeout(() => { phase = 'idle'; redraw(); }, DONE_MS);
  }
  redraw();
}

function cancel(): void {
  job?.abort.abort(new DOMException('Cancelled', 'AbortError'));
  status = null;
  putAway();
  finish(false);
}

const warn = (event: BeforeUnloadEvent): void => event.preventDefault();

function save(content: Blob | string, name: string): void {
  const url = typeof content === 'string' ? content : URL.createObjectURL(content);
  const link = el('a', { href: url, hidden: true });
  if (typeof content !== 'string') link.download = fileName(name);
  // Leaving for GitHub's archive starts a download, not a navigation, but Safari asks before it knows.
  else removeEventListener('beforeunload', warn);
  document.body.append(link);
  link.click();
  link.remove();
  if (typeof content !== 'string') setTimeout(() => URL.revokeObjectURL(url), KEEP_BLOB_MS);
}

/** The branch is only certain after asking GitHub, so Safari gets a promise while the click still counts. */
async function copyCommand(): Promise<void> {
  const at = page;
  if (!at) return;
  const text = resolve(at, new Transfer(browserNet, AbortSignal.timeout(8_000)))
    .then((route) => new Blob([gitCommand(route)], { type: 'text/plain' }));
  await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text })]);
}

// MARK: GitHub's page

/**
 * GitHub's own button that ours goes to the left of: the "..." menu of a folder,
 * or "Code" on the front page. The address does not say which: the top of any
 * branch or tag looks like the front page. Narrow and wide layouts each have one.
 */
function anchors(): Element[] {
  const app = document.querySelector('react-app[app-name="code-view"]') ?? document.querySelector('main');
  for (const selector of [
    '[data-testid="tree-overflow-menu-anchor"]',
    'button[data-variant="primary"]:has(.octicon-code)',
    'button:has(.octicon-code):has(.octicon-triangle-down)',
    'button[aria-haspopup]:has(.octicon-kebab-horizontal)',
  ]) {
    const found = [...app?.querySelectorAll(selector) ?? []];
    if (found.length) return found.slice(0, 2);
  }
  return [];
}

let width = 0;
function redraw(): void {
  const resized = width !== innerWidth;
  width = innerWidth;
  for (const [anchor, button] of buttons) {
    const changed = button.update({
      selected: rows.choices.length,
      everything: rows.everything,
      phase,
      folder: page?.kind === 'tree' && page.rest.includes('/'),
      besidePrimary: anchor.matches('[data-variant="primary"]'),
    });
    if (changed || resized) button.fit();
  }
}

function locate(): void {
  const next = parsePage(location.pathname);
  if (next?.pathname === page?.pathname) return;
  page = next;
  rows.clear();
  if (!job && phase === 'idle') card.close();
}

function sync(): void {
  locate();
  const listing = page !== null && page.kind !== 'blob';
  const wanted = new Set(listing ? anchors() : []);
  for (const [anchor, button] of buttons) {
    if (wanted.has(anchor) && anchor.isConnected) continue;
    button.host.remove();
    buttons.delete(anchor);
  }
  for (const anchor of wanted) {
    let button = buttons.get(anchor);
    if (!button) {
      button = new DownloadButton({
        download: start,
        selectAll: () => rows.selectAll(),
        clearSelection: () => rows.clear(),
        copyCommand,
      });
      buttons.set(anchor, button);
    }
    if (anchor.previousElementSibling !== button.host) {
      anchor.before(button.host);
      button.fit();
    }
  }
  if (listing && wanted.size) rows.sync();
  else rows.remove();
  redraw();
  card.reposition();
}

// MARK: start

/** Touching the page before GitHub's scripts take it over would make them redraw it. */
async function hydrated(): Promise<void> {
  for (let tries = 0; tries < 40; tries++) {
    const app = document.querySelector('react-app[app-name="code-view"]');
    if (!app || app.classList.contains('loaded')) return;
    await new Promise((done) => setTimeout(done, 50));
  }
}

/**
 * When the extension updates, Safari runs the new script in tabs where the old
 * one is still alive. The DOM is all they share, so that is where the new one
 * says it has taken over. A download the old one is running still finishes.
 */
const TAKEOVER = 'ghd:takeover';
const alive = new AbortController();
document.dispatchEvent(new Event(TAKEOVER));
for (const orphan of document.querySelectorAll('[data-ghd=button], .ghd-pick')) orphan.remove();
document.addEventListener(TAKEOVER, () => {
  alive.abort();
  observer.disconnect();
  browser.runtime.onMessage.removeListener(onMessage);
  for (const button of buttons.values()) button.host.remove();
  buttons.clear();
}, { once: true });

let queued = false;
function schedule(): void {
  if (queued || alive.signal.aborted) return;
  queued = true;
  void hydrated().then(() => requestAnimationFrame(() => { queued = false; if (!alive.signal.aborted) sync(); }));
}

function onMessage(message: unknown, sender: browser.runtime.Sender, respond: (value: unknown) => void): void {
  if (sender.id !== browser.runtime.id || !isRequest(message)) return;
  locate(); // not sync(): the popup may ask before GitHub's scripts are done
  if (message.ghd === 'download') start();
  if (message.ghd === 'cancel') cancel();
  const state: State = { name: page && nameOf(page, rows.everything ? [] : rows.choices), status: job ? status : null };
  respond(state);
}
browser.runtime.onMessage.addListener(onMessage);

// GitHub swaps pages without loading them; every swap redraws part of the document.
const observer = new MutationObserver(schedule);
observer.observe(document.documentElement, { childList: true, subtree: true });
for (const event of ['popstate', 'resize']) addEventListener(event, schedule, { signal: alive.signal });
schedule();
