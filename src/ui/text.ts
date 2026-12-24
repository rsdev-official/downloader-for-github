const number = new Intl.NumberFormat('en-US');
const decimal = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });

export const count = (n: number, one: string): string => number.format(n) + ' ' + one + (n === 1 ? '' : 's');

/** Keeps a number and its unit on one line. */
export const NBSP = '\u00a0';

export function size(bytes: number): string {
  if (bytes < 1000) return bytes + NBSP + 'B';
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1000;
  let unit = 0;
  // 999.95 would round up to "1,000 KB".
  while (value >= 999.95 && unit < units.length - 1) { value /= 1000; unit++; }
  return (value < 10 ? decimal.format(value) : number.format(Math.round(value))) + NBSP + units[unit];
}
