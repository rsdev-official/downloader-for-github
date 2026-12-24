import type { Status } from '../core/job.ts';

/** What the toolbar popup asks the page. */
export type Request = { ghd: 'state' } | { ghd: 'download' } | { ghd: 'cancel' };

export interface State {
  /** Null on GitHub pages with nothing to download. */
  name: string | null;
  status: Status | null;
}

export const isRequest = (value: unknown): value is Request =>
  typeof value === 'object' && value !== null && 'ghd' in value && ['state', 'download', 'cancel'].includes(String(value.ghd));
