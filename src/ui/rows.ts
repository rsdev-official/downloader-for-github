import { parsePage, type Page } from '../core/github.ts';
import { leaf } from '../core/names.ts';
import type { Choice } from '../core/job.ts';
import { el } from './dom.ts';

const COLUMN = 'tr.react-directory-row .react-directory-filename-column';

/** Checkboxes on GitHub's file rows. The selection lives here, not in the page, which GitHub redraws at will. */
export class Rows {
  readonly #selected = new Map<string, Choice>();
  readonly #changed: () => void;
  #last: string | null = null;
  /** "Select all" was chosen. GitHub draws a long folder in parts, so rows that arrive later are ticked too. */
  #all = false;

  constructor(changed: () => void) {
    this.#changed = changed;
  }

  get choices(): Choice[] {
    return [...this.#selected.values()];
  }

  /** Every row is ticked. GitHub draws at most 1,000 of them, so this has to mean the folder, not the rows. */
  get everything(): boolean {
    const rows = this.#visible();
    return rows.length > 1 && (this.#all || rows.every((choice) => this.#selected.has(choice.rest)));
  }

  /** Adds what is missing and corrects what is stale; safe to call at any time. */
  sync(): void {
    for (const column of document.querySelectorAll<HTMLElement>(COLUMN)) {
      const choice = choiceOf(column);
      let label = column.querySelector<HTMLLabelElement>(':scope > .ghd-pick');
      if (!choice) {
        label?.remove();
        continue;
      }
      if (!label) {
        const input = el('input', { type: 'checkbox' });
        label = el('label', { className: 'ghd-pick', on: { click: this.#onClick } }, input);
        column.prepend(label);
      }
      const input = label.firstElementChild as HTMLInputElement;
      if (input.dataset['rest'] !== choice.rest) {
        input.dataset['rest'] = choice.rest;
        input.setAttribute('aria-label', 'Select ' + leaf(choice.rest));
      }
      if (this.#all) this.#selected.set(choice.rest, choice);
      input.checked = this.#selected.has(choice.rest);
    }
  }

  selectAll(): void {
    this.#all = true;
    this.#update();
  }

  clear(): void {
    this.#last = null;
    this.#all = false;
    this.drop(this.choices);
  }

  /** Unticks these and leaves whatever was ticked since. */
  drop(choices: readonly Choice[]): void {
    if (choices.length) this.#all = false;
    const before = this.#selected.size;
    for (const choice of choices) this.#selected.delete(choice.rest);
    if (this.#selected.size !== before) this.#update();
  }

  remove(): void {
    for (const label of document.querySelectorAll('.ghd-pick')) label.remove();
  }

  #update(): void {
    this.sync();
    this.#changed();
  }

  /** Each row holds its name twice, for narrow and wide windows. */
  #visible(): Choice[] {
    const all = new Map<string, Choice>();
    for (const column of document.querySelectorAll<HTMLElement>(COLUMN)) {
      const choice = choiceOf(column);
      if (choice) all.set(choice.rest, choice);
    }
    return [...all.values()];
  }

  readonly #onClick = (event: Event): void => {
    event.stopPropagation(); // a click on the row opens the file
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return; // the label forwards its click to the input
    const rest = input.dataset['rest'];
    const rows = this.#visible();
    const to = rows.findIndex((choice) => choice.rest === rest);
    if (to < 0) return;
    const from = (event as MouseEvent).shiftKey ? rows.findIndex((choice) => choice.rest === this.#last) : -1;
    if (!input.checked) this.#all = false;
    const range = from < 0 ? [to, to] : [Math.min(from, to), Math.max(from, to)];
    for (const choice of rows.slice(range[0], range[1]! + 1)) {
      if (input.checked) this.#selected.set(choice.rest, choice);
      else this.#selected.delete(choice.rest);
    }
    this.#last = rest ?? null;
    this.#update();
  };
}

/** GitHub takes any capitals in an address and answers with its own. */
const sameRepo = (a: Page, b: Page | null): boolean =>
  b !== null && (a.owner + '/' + a.repo).toLowerCase() === (b.owner + '/' + b.repo).toLowerCase();

/** Read from the link, never the label: GitHub shortens long names and joins folders that hold a single folder. */
function choiceOf(column: HTMLElement): Choice | null {
  const link = column.querySelector<HTMLAnchorElement>('a[href]');
  if (!link || link.origin !== location.origin) return null; // a submodule may link elsewhere
  const target = parsePage(link.pathname);
  const here = parsePage(location.pathname);
  if (!target?.rest || target.kind === 'root' || !sameRepo(target, here)) return null;
  return { rest: target.rest, folder: target.kind === 'tree' };
}
