import { build } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import { buildIcons } from './build-icons.mjs';
import { brandConfig } from './brand-config.cjs';
const { releaseVersion, name, version, productName, main } = JSON.parse(
  await readFile('package.json', 'utf8'),
);
const brand = brandConfig();
await build({
  entryPoints: ['electron/main.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: `${brand.electron}/main.cjs`,
  external: ['electron'],
});
await build({
  entryPoints: ['electron/preload.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: `${brand.electron}/preload.cjs`,
  external: ['electron'],
});
await buildIcons(releaseVersion);
if (brand.mode === 'private') {
  await writeFile(
    `${brand.appRoot}package.json`,
    JSON.stringify({ name, productName, version, main }),
  );
  const notices = (await readFile('THIRD-PARTY-NOTICES.md', 'utf8'))
    .replace(/ 应用图标由项目维护者[^\r\n]*/, '')
    .replace(/^原创应用图标替代了此前的米家官方图标。/m, '');
  const privateNotice = await readFile('private-brand/NOTICE.md', 'utf8');
  await writeFile(`${brand.electron}/THIRD-PARTY-NOTICES.md`, `${notices}\n${privateNotice}`);
}
