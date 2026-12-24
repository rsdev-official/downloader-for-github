import { display } from '../core/names.ts';
import { LIMITS, type Status } from '../core/job.ts';
import { el, icon } from './dom.ts';
import { place } from './overlay.ts';
import { sheet } from './sheet.ts';
import { NBSP, count, size } from './text.ts';

type Answer = 'go' | 'retry' | 'save';

export interface CardActions {
  answer(answer: Answer): void;
  cancel(): void;
  /** Puts the card away; a running download goes on. */
  hide(): void;
  restart(): void;
  copy(text: string): Promise<void>;
}

const NAMES_SHOWN = 4;
const amount = (files: number, bytes: number | null): string => count(files, 'file') + (bytes === null ? '' : ', ' + size(bytes));

/** Progress, questions and problems, in one place under the button. */
export class Card {
  readonly host = el('div', { attrs: { 'data-ghd': 'card' } });
  readonly #panel = el('section', { className: 'card', popover: 'manual', tabIndex: -1, attrs: { role: 'dialog', 'aria-label': 'Download' } });
  readonly #live = el('div', { attrs: { role: 'status' } });
  readonly #actions: CardActions;
  readonly #anchor: () => DOMRect | null;
  /** Started from the keyboard: the answer gets the focus ring. With a mouse the card is focused, without one. */
  byKeyboard = false;
  #step = '';
  #progress: { text: HTMLElement; bar: HTMLElement; fill: HTMLElement } | null = null;

  constructor(actions: CardActions, anchor: () => DOMRect | null) {
    this.#actions = actions;
    this.#anchor = anchor;
    const root = this.host.attachShadow({ mode: 'open' });
    root.adoptedStyleSheets = [sheet()];
    this.#live.style.cssText = 'position:fixed;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)';
    root.append(this.#panel, this.#live);
    this.#panel.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') this.#step === 'large' || this.#step === 'partial' ? this.#actions.cancel() : this.#actions.hide();
      event.stopPropagation(); // typing here must not trigger GitHub's shortcuts
    });
  }

  get open(): boolean {
    return this.#panel.matches(':popover-open');
  }

  close(): void {
    if (this.open) this.#panel.hidePopover();
    removeEventListener('scroll', this.reposition, { capture: true });
    removeEventListener('resize', this.reposition);
    this.#step = '';
    this.#progress = null;
  }

  get focused(): boolean {
    return this.host.shadowRoot!.activeElement !== null;
  }

  readonly reposition = (): void => {
    if (this.open) place(this.#panel, this.#anchor(), 8);
  };

  /** Said by a screen reader, not shown. */
  announce(text: string): void {
    if (!this.host.isConnected) document.body.append(this.host);
    this.#live.textContent = text;
  }

  render(status: Status): void {
    if (!this.host.isConnected) document.body.append(this.host);
    if (status.step === 'fetching' && this.#step === 'fetching') this.#tick(status);
    else this.#draw(status);
    if (!this.open) {
      this.#panel.showPopover();
      addEventListener('scroll', this.reposition, { capture: true, passive: true });
      addEventListener('resize', this.reposition);
    }
    this.reposition();
    this.#step = status.step;
  }

  #draw(status: Status): void {
    const name = display(status.name);
    const title = el('h2');
    const body: Node[] = [];
    const buttons: HTMLButtonElement[] = [];
    const cancel = (text = 'Cancel'): HTMLButtonElement => this.#button(text, () => this.#actions.cancel());
    /** A question is answered with its buttons, not waved away. */
    const asks = status.step === 'large' || status.step === 'partial';
    this.#progress = null;

    switch (status.step) {
      case 'reading':
        title.textContent = 'Reading ' + name;
        buttons.push(cancel());
        break;
      case 'fetching': {
        title.textContent = 'Downloading ' + name;
        const text = el('p');
        const fill = el('div');
        const bar = el('div', { className: 'bar', attrs: { role: 'progressbar', 'aria-label': 'Downloaded', 'aria-valuemin': '0', 'aria-valuemax': '100' } }, fill);
        this.#progress = { text, bar, fill };
        body.push(text, bar);
        buttons.push(cancel());
        this.#tick(status);
        break;
      }
      case 'large':
        title.textContent = 'Download ' + name + '?';
        body.push(el('p', {}, amount(status.files, status.bytes)));
        buttons.push(cancel(), this.#button('Download', () => this.#actions.answer('go'), true));
        break;
      case 'partial': {
        const more = status.failed.length - NAMES_SHOWN;
        title.textContent = status.failed.length.toLocaleString('en-US') + ' of ' + count(status.files, 'file') + ' could not be downloaded';
        body.push(el('ul', {}, ...status.failed.slice(0, NAMES_SHOWN).map((path) => el('li', { title: display(path) }, display(path))), more > 0 && el('li', {}, 'and ' + more.toLocaleString('en-US') + ' more')));
        buttons.push(cancel('Discard'), this.#button('Save the rest', () => this.#actions.answer('save')), this.#button('Try again', () => this.#actions.answer('retry'), true));
        break;
      }
      case 'done':
        title.textContent = 'Saved ' + name;
        if (status.submodules) body.push(el('p', {}, count(status.submodules, 'submodule') + ' left out: ' + (status.submodules === 1 ? 'it is a separate repository.' : 'they are separate repositories.')));
        if (status.renamed) body.push(el('p', {}, count(status.renamed, 'file') + ' renamed: a Mac cannot keep names that differ only in capitals side by side.'));
        break;
      case 'failed':
        title.textContent = {
          missing: 'GitHub cannot find ' + name,
          empty: 'Nothing to download in ' + name,
          'too-large': 'Too large to download in Safari',
          unreachable: name + ' could not be downloaded',
        }[status.reason];
        if (status.reason === 'missing') body.push(el('p', {}, 'If the repository is private, sign in to GitHub first.'));
        if (status.reason === 'too-large') {
          const { command } = status;
          body.push(el('p', {}, amount(status.files, status.bytes) + '. The limit is ' + count(LIMITS.maxFiles, 'file') + ' or ' + LIMITS.maxBytes / 2 ** 30 + NBSP + 'GB.'));
          const copy = this.#button('Copy git command', () => void this.#actions.copy(command).then(() => { copy.textContent = 'Copied'; }, () => { copy.textContent = 'Could not copy'; }), true);
          buttons.push(copy);
        } else if (status.reason !== 'empty') {
          buttons.push(this.#button('Try again', () => this.#actions.restart(), true));
        }
        break;
    }

    const close = el('button', { type: 'button', className: 'close', attrs: { 'aria-label': 'Hide' }, on: { click: () => this.#actions.hide() } }, icon('x'));
    const warns = status.step === 'partial' || status.step === 'failed';
    const held = this.focused;
    this.#panel.replaceChildren(el('header', {}, warns && icon('alert'), title, !asks && close), ...body, ...(buttons.length ? [el('footer', {}, ...buttons)] : []));
    this.#live.textContent = title.textContent;
    const main = buttons.at(-1);
    // Progress must not take the keyboard away from the page; a question or a problem may.
    if (main?.classList.contains('primary')) queueMicrotask(() => (this.byKeyboard ? main : this.#panel).focus({ preventScroll: true }));
    else if (held) this.#panel.focus({ preventScroll: true }); // the button that had it is gone
  }

  #tick(status: Extract<Status, { step: 'fetching' }>): void {
    if (!this.#progress) return;
    const { text, bar, fill } = this.#progress;
    const { done, files, bytes, total, pause } = status;
    const weight = total === null ? size(bytes) : size(Math.min(bytes, total)) + ' of ' + size(total);
    text.textContent = pause === 'offline' ? 'Offline. Continues when you are back online.'
      : pause ? 'GitHub asked to slow down. Continues at ' + new Date(pause.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + '.'
      : files === 1 ? weight : done.toLocaleString('en-US') + ' of ' + count(files, 'file') + ', ' + weight;
    // Many small files take longer than their bytes suggest, so both count.
    const byFiles = done / files;
    const part = total ? (Math.min(1, bytes / total) + (files === 1 ? Math.min(1, bytes / total) : byFiles)) / 2 : byFiles;
    fill.style.scale = part + ' 1';
    bar.setAttribute('aria-valuenow', String(Math.round(part * 100)));
  }

  #button(text: string, click: () => void, primary = false): HTMLButtonElement {
    return el('button', { type: 'button', className: primary ? 'primary' : '', on: { click } }, text);
  }
}
