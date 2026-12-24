import { el, icon, spinner } from './dom.ts';
import { place } from './overlay.ts';
import { sheet } from './sheet.ts';

export interface ButtonState {
  selected: number;
  everything: boolean;
  phase: 'idle' | 'busy' | 'done';
  /** A folder's git command differs from a plain clone. */
  folder: boolean;
  /** Next to GitHub's green Code button ours stays grey: one green button per toolbar. */
  besidePrimary: boolean;
}

export interface ButtonActions {
  download(byKeyboard: boolean): void;
  selectAll(): void;
  clearSelection(): void;
  /** Starts from the click itself: Safari only allows copying inside one. */
  copyCommand(): Promise<void>;
}

/** "Download" with a menu, drawn with GitHub's own button colours. */
export class DownloadButton {
  readonly host = el('div', { attrs: { 'data-ghd': 'button' } });
  readonly #label = el('span');
  readonly #count = el('span', { className: 'count' });
  readonly #main: HTMLButtonElement;
  readonly #caret: HTMLButtonElement;
  readonly #menu: HTMLDivElement;
  readonly #select: HTMLButtonElement;
  readonly #copy: HTMLButtonElement;
  readonly #actions: ButtonActions;
  #state: ButtonState = { selected: 0, everything: false, phase: 'idle', folder: false, besidePrimary: false };
  #drawn = '';

  constructor(actions: ButtonActions) {
    this.#actions = actions;
    this.#main = el('button', { type: 'button', className: 'download', on: { click: (event) => actions.download((event as MouseEvent).detail === 0) } }, icon('download'), this.#label, this.#count);
    this.#caret = el('button', { type: 'button', className: 'caret', attrs: { 'aria-label': 'More download options', 'aria-haspopup': 'menu', 'aria-expanded': 'false' } }, icon('caret'));
    const item = (click: () => void): HTMLButtonElement => el('button', { type: 'button', tabIndex: -1, attrs: { role: 'menuitem' }, on: { click } });
    this.#select = item(() => {
      this.#menu.hidePopover();
      this.#state.selected ? actions.clearSelection() : actions.selectAll();
    });
    this.#copy = item(() => void this.#copyCommand());
    this.#menu = el('div', { className: 'menu', popover: 'auto', attrs: { role: 'menu', 'aria-label': 'Download options' } }, this.#select, this.#copy);
    this.#caret.popoverTargetElement = this.#menu;
    this.#menu.addEventListener('toggle', this.#onToggle);
    this.#menu.addEventListener('keydown', this.#onKey);

    const root = this.host.attachShadow({ mode: 'open' });
    root.adoptedStyleSheets = [sheet()];
    root.append(el('div', { className: 'group', attrs: { role: 'group', 'aria-label': 'Download' } }, this.#main, this.#caret), this.#menu);
    this.update(this.#state);
  }

  /** Drops the word when GitHub's own buttons would pay for it, by leaving their row or losing the branch name. */
  fit(): void {
    const group = this.host.parentElement;
    const row = group?.parentElement;
    const branch = row?.firstElementChild as HTMLElement | null | undefined;
    if (!group || !row || !branch) return;
    this.#label.hidden = false;
    // Next to "Code", the search field in the same group has room to give, so the group gives first.
    if (!this.#state.besidePrimary) {
      this.#label.hidden = row.scrollWidth > row.clientWidth;
      return;
    }
    group.style.flexShrink = '1000';
    this.host.style.display = 'none';
    const room = branch.offsetWidth;
    this.host.style.display = '';
    this.#label.hidden = row.scrollWidth > row.clientWidth || branch.offsetWidth < room;
    this.#main.classList.toggle('tight', this.#label.hidden);
  }

  /** Returns whether anything changed. */
  update(state: ButtonState): boolean {
    this.#state = state;
    const key = JSON.stringify(state);
    if (key === this.#drawn) return false;
    this.#drawn = key;
    const { selected, phase } = state;
    this.#main.replaceChild(phase === 'busy' ? spinner() : icon(phase === 'done' ? 'check' : 'download'), this.#main.firstChild!);
    this.#label.textContent = phase === 'busy' ? 'Downloading' : phase === 'done' ? 'Downloaded' : 'Download';
    this.#count.textContent = state.everything ? 'All' : String(selected);
    this.#count.hidden = phase !== 'idle' || selected === 0;
    this.#caret.disabled = phase === 'busy';
    this.#main.setAttribute('aria-label', phase !== 'idle' ? this.#label.textContent : state.everything ? 'Download all' : selected ? 'Download ' + selected + ' selected' : 'Download');
    for (const button of [this.#main, this.#caret]) button.classList.toggle('primary', phase === 'idle' && selected > 0 && !state.besidePrimary);
    this.#select.replaceChildren(icon(selected ? 'x' : 'checklist'), selected ? 'Clear selection' : 'Select all');
    this.#drawCopy('copy', state.folder ? 'Copy git command for this folder' : 'Copy git clone command');
    return true;
  }

  get rect(): DOMRect {
    return this.#main.parentElement!.getBoundingClientRect();
  }

  focus(): void {
    this.#main.focus({ preventScroll: true });
  }

  #drawCopy(name: 'copy' | 'check', text: string): void {
    this.#copy.replaceChildren(icon(name), text);
  }

  async #copyCommand(): Promise<void> {
    try {
      await this.#actions.copyCommand();
      this.#drawCopy('check', 'Copied');
    } catch {
      this.#drawCopy('copy', 'Could not copy');
    }
    setTimeout(() => {
      this.#menu.hidePopover();
      this.#drawn = '';
      this.update(this.#state);
    }, 1200);
  }

  readonly #reposition = (): void => {
    if (this.host.isConnected) place(this.#menu, this.rect);
  };

  readonly #onToggle = (event: Event): void => {
    const open = (event as ToggleEvent).newState === 'open';
    this.#caret.setAttribute('aria-expanded', String(open));
    const listen = open ? addEventListener : removeEventListener;
    listen('scroll', this.#reposition, { capture: true, passive: true });
    listen('resize', this.#reposition);
    if (open) {
      this.#reposition();
      this.#select.focus({ preventScroll: true });
    }
  };

  readonly #onKey = (event: KeyboardEvent): void => {
    const items = [this.#select, this.#copy];
    const at = items.findIndex((item) => item.matches(':focus'));
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 }[event.key];
    if (to === undefined) {
      if (event.key === 'Tab') this.#menu.hidePopover();
      return;
    }
    event.preventDefault();
    event.stopPropagation(); // GitHub binds the arrow keys too
    items.at(to % items.length)?.focus();
  };
}
