// Client for tests/e2e/harness: one real WebKit tab with the extension loaded.
import { spawn, execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const root = resolve(here, '../..');
export const extensionDir = join(root, 'GHDownloader Extension/Resources');

function harnessBinary() {
  const source = join(here, 'harness/main.swift');
  const out = join(root, 'build/e2e/harness');
  if (!existsSync(out) || statSync(out).mtimeMs < statSync(source).mtimeMs) {
    mkdirSync(dirname(out), { recursive: true });
    execFileSync('swiftc', ['-O', '-swift-version', '5', '-suppress-warnings', source, '-o', out], { stdio: 'inherit' });
  }
  return out;
}

/** A copy of the extension whose requests go through wrap, a function from fetch to fetch. */
export function withFetch(wrap) {
  const dir = mkdtempSync(join(tmpdir(), 'ghd-ext-'));
  cpSync(extensionDir, dir, { recursive: true });
  const script = join(dir, 'content.js');
  writeFileSync(script, 'globalThis.fetch = (' + wrap + ')(globalThis.fetch.bind(globalThis));\n' + readFileSync(script, 'utf8'));
  return dir;
}

export async function launch({ extension = extensionDir, width = 1280, height = 860 } = {}) {
  const downloads = mkdtempSync(join(tmpdir(), 'ghd-e2e-'));
  const child = spawn(harnessBinary(), { stdio: ['pipe', 'pipe', 'ignore'] });
  const waiting = new Map();
  let next = 1;
  createInterface({ input: child.stdout }).on('line', (line) => {
    const { id, result, error } = JSON.parse(line);
    const w = waiting.get(id);
    if (!w) return;
    waiting.delete(id);
    error === undefined ? w.resolve(result) : w.reject(new Error(error));
  });
  child.on('exit', () => { for (const w of waiting.values()) w.reject(new Error('harness exited')); });

  const send = (cmd, args = {}, timeout = 60_000) => new Promise((resolve, reject) => {
    const id = next++;
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error(cmd + ' timed out')); }, timeout).unref();
    waiting.set(id, {
      resolve: (v) => { clearTimeout(timer); resolve(v); },
      reject: (e) => { clearTimeout(timer); reject(e); },
    });
    child.stdin.write(JSON.stringify({ id, cmd, ...args }) + '\n');
  });

  await send('start', { extension: extension ?? undefined, downloads, width, height });

  const page = {
    send,
    goto: (url) => send('goto', { url }),
    html: (url, html) => send('html', { url, html }),
    /** Runs a function body in the page's own world. */
    eval: (js, args) => send('eval', { js, args }),
    popupEval: (js, args) => send('eval', { js, args, target: 'popup' }),
    shot: (path, target) => send('shot', { path, target }),
    async waitFor(js, { timeout = 20_000, args, target } = {}) {
      const end = Date.now() + timeout;
      for (;;) {
        let last;
        const v = await send('eval', { js, args, target }).catch((error) => { last = error; return null; });
        if (v) return v;
        if (Date.now() > end) {
          const seen = target ? await send('eval', { js: 'return document.body.innerText', target }).catch((error) => error) : last;
          throw new Error('waitFor timed out: ' + js + (seen ? '\nlast seen: ' + seen : ''));
        }
        await new Promise((r) => setTimeout(r, 100));
      }
    },
    async waitForDownload({ timeout = 60_000, count = 1 } = {}) {
      const end = Date.now() + timeout;
      for (;;) {
        const list = await send('downloads');
        if (list.length >= count) return list[count - 1];
        if (Date.now() > end) throw new Error('no download arrived');
        await new Promise((r) => setTimeout(r, 100));
      }
    },
    close: () => { child.stdin.end(); child.kill(); },
  };
  return page;
}
