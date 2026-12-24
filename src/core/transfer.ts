/** The browser's edges, replaceable in tests. */
export interface Net {
  fetch(url: string, init: RequestInit): Promise<Response>;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  /** Resolves once there is a connection; null when there already is one. */
  online(signal: AbortSignal): Promise<void> | null;
}

export const browserNet: Net = {
  fetch: (url, init) => fetch(url, init),
  sleep: (ms, signal) => new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const stop = (): void => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
    signal.addEventListener('abort', stop, { once: true });
  }),
  online: (signal) => navigator.onLine ? null : new Promise((resolve, reject) => {
    addEventListener('online', () => resolve(), { once: true, signal });
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }),
};

export class HttpError extends Error {
  readonly status: number;
  readonly retryAfter: number | null;
  constructor(status: number, retryAfter: number | null = null) {
    super('HTTP ' + status);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

/** Damaged in transit: worth asking for again. */
export class CorruptError extends Error {}

export type Pause = { until: number } | 'offline' | null;

const ATTEMPTS = 5;
const STALL_MS = 30_000;
const LONGEST_WAIT_S = 120;

function isTransient(error: unknown): boolean {
  if (error instanceof HttpError) {
    return error.status === 408 || error.status === 425 || error.status === 429 || error.status >= 500
      || (error.status === 403 && error.retryAfter !== null);
  }
  // fetch reports every network failure as a TypeError; a stall aborts with TimeoutError.
  return error instanceof TypeError || error instanceof CorruptError
    || (error instanceof DOMException && error.name === 'TimeoutError');
}

/** Requests that survive a dropped connection, a stall, a busy server and a rate limit. */
export class Transfer {
  readonly signal: AbortSignal;
  readonly #net: Net;
  readonly #onBytes: (delta: number) => void;
  readonly #onPause: (pause: Pause) => void;
  /** Shared by every request: when GitHub says slow down, all of them do. */
  #resumeAt = 0;

  constructor(net: Net, signal: AbortSignal, onBytes: (delta: number) => void = () => {}, onPause: (pause: Pause) => void = () => {}) {
    this.#net = net;
    this.signal = signal;
    this.#onBytes = onBytes;
    this.#onPause = onPause;
  }

  /** One attempt, for calls that have a fallback. */
  async json(url: string, init: RequestInit = {}): Promise<unknown> {
    const bytes = await this.#once(url, init, () => {});
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  /** Retries until check accepts the bytes. */
  async file(url: string, init: RequestInit = {}, check: (bytes: Uint8Array<ArrayBuffer>) => Promise<boolean> = async () => true): Promise<Uint8Array<ArrayBuffer>> {
    for (let attempt = 1; ; attempt++) {
      await this.#hold();
      let received = 0;
      try {
        const bytes = await this.#once(url, init, (delta) => { received += delta; this.#onBytes(delta); });
        if (!await check(bytes)) throw new CorruptError('Content does not match its checksum');
        this.signal.throwIfAborted();
        return bytes;
      } catch (error) {
        this.signal.throwIfAborted();
        this.#onBytes(-received);
        if (attempt >= ATTEMPTS || !isTransient(error)) throw error;
        // A damaged copy may sit in the HTTP cache; ask past it.
        if (error instanceof CorruptError) init = { ...init, cache: 'reload' };
        await this.#backOff(attempt, error);
      }
    }
  }

  async #once(url: string, init: RequestInit, onBytes: (delta: number) => void): Promise<Uint8Array<ArrayBuffer>> {
    const stall = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const alive = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => stall.abort(new DOMException('No data', 'TimeoutError')), STALL_MS);
    };
    alive();
    try {
      const response = await this.#net.fetch(url, { ...init, signal: AbortSignal.any([this.signal, stall.signal]) });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw new HttpError(response.status, retryAfter(response));
      }
      if (!response.body) return new Uint8Array(await response.arrayBuffer());
      const chunks: Uint8Array[] = [];
      let length = 0;
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        alive();
        chunks.push(value);
        length += value.length;
        onBytes(value.length);
      }
      const bytes = new Uint8Array(length);
      let at = 0;
      for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
      return bytes;
    } catch (error) {
      if (stall.signal.aborted && !this.signal.aborted) throw stall.signal.reason;
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async #hold(): Promise<void> {
    const back = this.#net.online(this.signal);
    if (back) {
      this.#onPause('offline');
      await back;
      this.#onPause(null);
    }
    const wait = this.#resumeAt - Date.now();
    if (wait > 0) {
      this.#onPause({ until: this.#resumeAt });
      await this.#net.sleep(wait, this.signal);
      this.#onPause(null);
    }
  }

  async #backOff(attempt: number, error: unknown): Promise<void> {
    if (error instanceof HttpError && (error.status === 429 || error.status === 403)) {
      const seconds = Math.min(error.retryAfter ?? 5 * 2 ** (attempt - 1), LONGEST_WAIT_S);
      this.#resumeAt = Math.max(this.#resumeAt, Date.now() + seconds * 1000);
      return; // #hold waits, together with every other request
    }
    // Spread out, so parallel requests do not all come back at once.
    await this.#net.sleep(400 * 2 ** (attempt - 1) * (0.5 + Math.random()), this.signal);
  }
}

function retryAfter(response: Response): number | null {
  const value = Number(response.headers.get('Retry-After') ?? NaN);
  return Number.isFinite(value) && value >= 0 ? value : null;
}
