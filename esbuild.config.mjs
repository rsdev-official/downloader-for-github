import { build, context } from 'esbuild';
import { rmSync } from 'node:fs';

const shared = {
  outdir: 'GHDownloader Extension/Resources',
  target: 'safari17.5',
  charset: 'utf8',
  // Shipped readable: the code people install is the code they can inspect.
  minify: false,
  legalComments: 'none',
  logLevel: 'info',
};

const configs = [
  {
    ...shared,
    entryPoints: { content: 'src/content.ts', popup: 'src/popup/popup.ts' },
    bundle: true,
    format: 'iife',
    loader: { '.css': 'text' },
  },
  {
    ...shared,
    entryPoints: [
      { in: 'src/ui/rows.css', out: 'content' },
      { in: 'src/popup/popup.css', out: 'popup' },
      { in: 'src/popup/popup.html', out: 'popup' },
    ],
    loader: { '.html': 'copy' },
  },
];

rmSync(shared.outdir + '/background.js', { force: true }); // left behind by v1
if (process.argv.includes('--watch')) {
  for (const config of configs) await (await context(config)).watch();
} else {
  await Promise.all(configs.map((config) => build(config)));
}
