import { brandConfig } from './brand-config.cjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { renderIcon } from './build-icons.mjs';
import { PNG } from 'pngjs';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const [target, arch = process.arch] = process.argv.slice(2);
if (!['mac', 'linux'].includes(target) || !['x64', 'arm64'].includes(arch))
  throw new Error('Usage: node scripts/package-portable.mjs <mac|linux> [x64|arm64]');
if (process.platform !== (target === 'mac' ? 'darwin' : 'linux'))
  throw new Error('Experimental packages must be built on their target operating system.');

const source = PNG.sync.read(await readFile(path.join(project, brandConfig().png)));
const directory = path.join(project, brandConfig().electron, 'portable-icons');
await mkdir(directory, { recursive: true });
for (const size of [16, 32, 48, 64, 128, 256, 512])
  await writeFile(
    path.join(directory, `${size}x${size}.png`),
    PNG.sync.write(renderIcon(source, size)),
  );

const result = spawnSync(
  process.execPath,
  [
    require.resolve('electron-builder/cli.js'),
    '--config',
    'electron-builder.portable.cjs',
    `--${target}`,
    `--${arch}`,
    '--publish',
    'never',
  ],
  {
    cwd: project,
    stdio: 'inherit',
    env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' },
  },
);
if (result.error) throw new Error('Unable to start the experimental package builder.');
process.exitCode = result.status ?? 1;
