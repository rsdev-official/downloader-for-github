import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HttpError, Transfer, type Net, type Pause } from '../../src/core/transfer.ts';

type Step = Response | Error | (() => Response | Promise<Response>);

function net(steps: Step[]): Net & { calls: RequestInit[]; slept: number[]; offline: boolean } {
  const fake = {
    calls: [] as RequestInit[],
    slept: [] as number[],
    offline: false,
    fetch: async (_url: string, init: RequestInit) => {
      fake.calls.push(init);
      const step = steps.length > 1 ? steps.shift()! : steps[0]!;
      if (step instanceof Error) throw step;
      return typeof step === 'function' ? step() : step.clone();
    },
    sleep: async (ms: number, signal: AbortSignal) => { signal.throwIfAborted(); fake.slept.push(ms); },
    online: () => fake.offline ? Promise.resolve().then(() => { fake.offline = false; }) : null,
  };
  return fake;
}

const run = (fake: Net, signal = new AbortController().signal, pauses: Pause[] = []) => {
  let bytes = 0;
  const transfer = new Transfer(fake, signal, (delta) => { bytes += delta; }, (pause) => pauses.push(pause));
  return { transfer, bytes: () => bytes };
};
const ok = () => new Response('data');

test('a dropped connection and a server error are retried', async () => {
  const fake = net([new TypeError('Load failed'), new Response('', { status: 502 }), ok()]);
  const { transfer, bytes } = run(fake);
  assert.equal(new TextDecoder().decode(await transfer.file('u')), 'data');
  assert.equal(fake.calls.length, 3);
  assert.equal(bytes(), 4, 'progress counts the attempt that worked, once');
});

test('a missing file is not retried', async () => {
  const fake = net([new Response('', { status: 404 })]);
  await assert.rejects(run(fake).transfer.file('u'), (error) => error instanceof HttpError && error.status === 404);
  assert.equal(fake.calls.length, 1);
});

test('gives up after five attempts', async () => {
  const fake = net([new Response('', { status: 500 })]);
  await assert.rejects(run(fake).transfer.file('u'), HttpError);
  assert.equal(fake.calls.length, 5);
});

test('damaged content is fetched again, past the cache', async () => {
  const fake = net([new Response('dama'), ok()]);
  const { transfer, bytes } = run(fake);
  await transfer.file('u', {}, async (data) => new TextDecoder().decode(data) === 'data');
  assert.equal(fake.calls[1]!.cache, 'reload');
  assert.equal(bytes(), 4);
});

test('one rate limit answer pauses every request for as long as asked', async () => {
  const pauses: Pause[] = [];
  const fake = net([new Response('', { status: 429, headers: { 'Retry-After': '30' } }), ok()]);
  const { transfer } = run(fake, undefined, pauses);
  await transfer.file('u');
  await transfer.file('u');
  assert.equal(fake.slept.length, 2, 'the request that was refused, and the next one');
  assert.ok(fake.slept.every((ms) => ms > 25_000 && ms <= 30_000), String(fake.slept));
  assert.ok(pauses[0] && typeof pauses[0] === 'object');
  assert.equal(pauses.at(-1), null);
});

test('waits out a lost connection', async () => {
  const pauses: Pause[] = [];
  const fake = net([ok()]);
  fake.offline = true;
  await run(fake, undefined, pauses).transfer.file('u');
  assert.deepEqual(pauses, ['offline', null]);
});

test('cancelling stops at once and is not retried', async () => {
  const abort = new AbortController();
  const fake = net([() => { abort.abort(new Error('cancelled')); throw new TypeError('Load failed'); }]);
  await assert.rejects(run(fake, abort.signal).transfer.file('u'), /cancelled/);
  assert.equal(fake.calls.length, 1);
});

test('a connection that stops sending is dropped and retried', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let first = true;
  const fake = net([ok()]);
  fake.fetch = async (_url, init) => {
    fake.calls.push(init);
    if (!first) return ok();
    first = false;
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(3));
        init.signal!.addEventListener('abort', () => controller.error(init.signal!.reason));
      },
    }));
  };
  const { transfer, bytes } = run(fake);
  const result = transfer.file('u');
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(30_001);
  assert.equal((await result).length, 4);
  assert.equal(bytes(), 4);
});
