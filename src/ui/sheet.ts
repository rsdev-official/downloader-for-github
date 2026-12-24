import css from './styles.css';

let shared: CSSStyleSheet | undefined;

/** A constructed sheet: GitHub's content security policy has no say over it. */
export function sheet(): CSSStyleSheet {
  if (!shared) {
    shared = new CSSStyleSheet();
    shared.replaceSync(css);
  }
  return shared;
}
