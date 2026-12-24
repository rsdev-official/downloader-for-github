import { parsePage } from '../core/github.ts';
import { display } from '../core/names.ts';
import type { State } from '../shared/messages.ts';
import { el } from '../ui/dom.ts';
import { count } from '../ui/text.ts';

/** The way in when Safari has not been allowed on GitHub yet, or GitHub moved the place our button sits. */

const SITE = { origins: ['https://github.com/*'] };
const POLL_MS = 400;
const view = document.getElementById('view')!;
let drawn = '';
/** Polls in a row that the page left unanswered. */
let silent = 0;

function draw(key: string, ...nodes: (Node | null)[]): void {
  if (key === drawn) return;
  drawn = key;
  const focused = document.activeElement instanceof HTMLButtonElement;
  view.replaceChildren(...nodes.filter((node): node is Node => node !== null));
  if (focused) view.querySelector('button')?.focus();
}

const button = (text: string, click: () => void, primary = true): HTMLButtonElement =>
  el('button', { type: 'button', className: primary ? 'primary' : '', on: { click } }, text);

const activeTab = async (): Promise<browser.tabs.Tab | undefined> => (await browser.tabs.query({ active: true, currentWindow: true }))[0];

async function ask(ghd: 'state' | 'download' | 'cancel'): Promise<State | null> {
  const tab = await activeTab();
  if (tab?.id === undefined) return null;
  return browser.tabs.sendMessage(tab.id, { ghd }).then((state) => (state ?? null) as State | null, () => null);
}

/**
 * A page of ours that does not answer has been open since before access was given,
 * or since before an update, when Safari cuts it off from the popup. Or it is still loading.
 */
async function ours(): Promise<boolean> {
  const tab = await activeTab();
  if (!tab?.url) return false;
  if (tab.status === 'loading') silent = 0;
  const { origin, pathname } = new URL(tab.url);
  return origin === 'https://github.com' && parsePage(pathname) !== null;
}

async function reload(): Promise<void> {
  const tab = await activeTab();
  if (tab?.id === undefined) return;
  silent = 0;
  await browser.tabs.reload(tab.id);
}

async function refresh(): Promise<void> {
  if (!await browser.permissions.contains(SITE)) {
    draw('locked', el('h1', {}, 'Allow Downloader for GitHub on github.com'), button('Allow', () => {
      void browser.permissions.request(SITE).then(refresh);
    }));
    return;
  }
  const state = await ask('state');
  silent = state ? 0 : silent + 1;
  if (!state && await ours()) {
    if (silent > 1) draw('unreachable', el('h1', {}, 'Reload the page to download'), button('Reload', () => void reload()));
    return;
  }
  if (!state?.name) {
    draw('elsewhere', el('h1', {}, 'Open a folder on GitHub to download it'), button('Open GitHub', () => {
      void browser.tabs.create({ url: 'https://github.com' }).then(() => close());
    }, false));
    return;
  }
  const { status } = state;
  if (status?.step === 'large' || status?.step === 'partial') {
    close(); // the page is asking something
    return;
  }
  if (status?.step === 'reading' || status?.step === 'fetching') {
    const fetching = status.step === 'fetching' ? status : null;
    if (drawn !== 'busy') {
      draw('busy', el('h1', {}, 'Downloading ' + display(status.name)), el('progress', { max: 1, attrs: { 'aria-label': 'Downloaded' } }), el('p'),
        button('Cancel', () => void ask('cancel').then(refresh), false));
    }
    const bar = view.querySelector('progress')!;
    if (fetching) bar.value = fetching.total ? Math.min(1, fetching.bytes / fetching.total) : fetching.done / fetching.files;
    view.querySelector('p')!.textContent = fetching && fetching.files > 1 ? fetching.done.toLocaleString('en-US') + ' of ' + count(fetching.files, 'file') : '';
    return;
  }
  const title = display(state.name);
  draw('ready ' + title, el('h1', {}, title), button('Download', () => void ask('download').then(refresh)));
}

void refresh();
setInterval(() => void refresh(), POLL_MS);
