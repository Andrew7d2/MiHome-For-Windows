import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { buildIcons } from './build-icons.mjs';
const { releaseVersion: version } = JSON.parse(await readFile('package.json', 'utf8'));
await build({
  entryPoints: ['electron/main.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: 'dist-electron/main.cjs',
  external: ['electron'],
});
await build({
  entryPoints: ['electron/preload.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: 'dist-electron/preload.cjs',
  external: ['electron'],
});
await buildIcons(version);
