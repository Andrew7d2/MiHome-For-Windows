import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire, builtinModules } from 'node:module';
import { readFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { brandConfig } from './brand-config.cjs';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const builder = require.resolve('electron-builder');
const builderLib = require.resolve('app-builder-lib', { paths: [path.dirname(builder)] });
const asar = require(require.resolve('@electron/asar', { paths: [path.dirname(builderLib)] }));
const brand = brandConfig();
const archive = path.join(project, `${brand.release}/win-unpacked/resources/app.asar`);
const entries = asar.listPackage(archive).map((entry) => entry.replaceAll('\\', '/'));
assert.ok(
  !entries.some((file) => file.includes('/node_modules/')),
  'Bundled dependencies must not be duplicated',
);
assert.ok(
  !entries.some((file) => /\.(py|pyc|pyd)$/i.test(file) || file.includes('__pycache__')),
  'No Python runtime',
);
for (const file of [
  'dist/index.html',
  'dist/tray.html',
  'dist-electron/main.cjs',
  'dist-electron/preload.cjs',
  'LICENSE',
  'THIRD-PARTY-NOTICES.md',
  'licenses/react-LICENSE.txt',
  'licenses/react-dom-LICENSE.txt',
  'licenses/lucide-react-LICENSE.txt',
  'licenses/qrcode-generator-LICENSE.txt',
  'licenses/pngjs-LICENSE.txt',
  'licenses/go2rtc-LICENSE.txt',
  'licenses/scheduler-LICENSE.txt',
  'licenses/MiService-LICENSE.txt',
  'licenses/hass-xiaomi-miot-LICENSE.txt',
  'licenses/mijia-api-LICENSE.txt',
  'licenses/inno-setup-LICENSE.txt',
  'licenses/REFERENCE-SOURCES.md',
  'licenses/go2rtc-dependencies/manifest.json',
]) {
  assert.ok(entries.includes('/' + file), `Missing packaged file ${file}`);
}
const manifest = JSON.parse(asar.extractFile(archive, 'package.json').toString());
const entryScript = (html) => {
  const text = asar.extractFile(archive, html).toString();
  assert.ok(
    !/rel="stylesheet"[^>]+href="data:/.test(text),
    'Styles must be readable under the app CSP',
  );
  return text.match(/<script type="module"[^>]+src="\.\/assets\/([^"]+)"/)?.[1];
};
const mainEntry = entryScript('dist/index.html');
const trayEntry = entryScript('dist/tray.html');
assert.ok(mainEntry && trayEntry && mainEntry !== trayEntry && trayEntry.startsWith('tray-'));
for (const script of [mainEntry, trayEntry]) assert.ok(entries.includes('/dist/assets/' + script));
assert.deepEqual(
  asar.extractFile(archive, 'LICENSE'),
  await readFile(path.join(project, 'LICENSE')),
);
const notices = 'THIRD-PARTY-NOTICES.md';
assert.deepEqual(
  asar.extractFile(archive, notices),
  await readFile(path.join(project, brand.mode === 'private' ? brand.electron : '.', notices)),
);
const source = JSON.parse(await readFile(path.join(project, 'package.json'), 'utf8'));
const cameraRuntime = await readFile(
  path.join(project, `${brand.release}/win-unpacked/resources/camera/go2rtc.exe`),
);
assert.deepEqual(
  await readFile(path.join(project, `${brand.release}/win-unpacked/resources/camera/network.ps1`)),
  await readFile(path.join(project, 'installer/camera-network.ps1')),
  'Packaged network setup must match the validated installer script',
);
assert.equal(
  createHash('sha256').update(cameraRuntime).digest('hex'),
  '6320f5e76d6a3d023464739a2a10470e4ad3e13c333f938be53a75e8dd6d513b',
  'Camera runtime must match the pinned official executable',
);
assert.equal(manifest.version, source.version);
assert.equal(manifest.productName, 'MiHome-Windows');
assert.equal(manifest.name, 'mihome-windows');
const iconFile = path.join(
  project,
  `${brand.release}/win-unpacked/resources/app-icon-${source.releaseVersion}.ico`,
);
const packagedIcon = await readFile(iconFile);
const originalIcon = await readFile(
  path.join(project, `${brand.electron}/app-icon-${source.releaseVersion}.ico`),
);
assert.equal(
  createHash('sha256').update(packagedIcon).digest('hex'),
  createHash('sha256').update(originalIcon).digest('hex'),
  'Packaged taskbar/shortcut icon must be the selected brand icon',
);
assert.equal(packagedIcon.readUInt16LE(2), 1);
const selectedPng = await readFile(brand.png);
assert.deepEqual(asar.extractFile(archive, 'dist-electron/icon.png'), selectedPng);
for (const page of ['index.html', 'tray.html']) {
  const html = asar.extractFile(archive, `dist/${page}`).toString();
  const favicon = html.match(/rel="icon"[^>]+href="\.\/([^\"]+)"/)?.[1];
  assert.ok(favicon, `${page} must link to the bundled icon`);
  assert.deepEqual(asar.extractFile(archive, path.join('dist', favicon)), selectedPng);
  assert.ok(
    entries.some(
      (entry) =>
        entry.startsWith('/dist/assets/') &&
        entry.endsWith('.js') &&
        asar.extractFile(archive, path.normalize(entry.slice(1))).includes(path.basename(favicon)),
    ),
    'Renderer logo uses the same asset',
  );
}
const builtins = new Set([
  ...builtinModules,
  ...builtinModules.map((name) => 'node:' + name),
  'electron',
]);
for (const file of ['dist-electron/main.cjs', 'dist-electron/preload.cjs']) {
  const content = asar.extractFile(archive, file).toString();
  const imports = [...content.matchAll(/\brequire\(["']([^"']+)["']\)/g)].map((match) => match[1]);
  assert.ok(
    imports.every((name) => builtins.has(name)),
    `External runtime import in ${file}`,
  );
}
for (const entry of entries.filter(
  (file) => file.startsWith('/dist/assets/') && file.endsWith('.js'),
)) {
  const content = asar.extractFile(archive, path.normalize(entry.slice(1))).toString();
  assert.ok(
    !/serviceToken|ssecurity|api\.mijia\.tech|node:crypto/.test(content),
    'Main-process protocol leaked into renderer',
  );
}
const executable = path.join(
  project,
  `${brand.release}/MiHome-Windows-${source.releaseVersion}-Setup-x64.exe`,
);
const bytes = await readFile(executable);
assert.equal(bytes.subarray(0, 2).toString(), 'MZ');
const appExecutable = await readFile(
  path.join(project, brand.release, 'win-unpacked/MiHome-Windows.exe'),
);
for (const size of [16, 32, 48, 64, 256]) {
  const index = Array.from({ length: packagedIcon.readUInt16LE(4) }, (_, i) => 6 + 16 * i).find(
    (offset) => (packagedIcon[offset] || 256) === size,
  );
  assert.ok(index, `Missing ${size}px ICO frame`);
  const offset = packagedIcon.readUInt32LE(index + 12);
  const frame = packagedIcon.subarray(offset, offset + packagedIcon.readUInt32LE(index + 8));
  assert.ok(appExecutable.includes(frame), `Application lacks ${size}px brand frame`);
  assert.ok(bytes.includes(frame), `Setup lacks ${size}px brand frame`);
}
console.log(
  JSON.stringify({
    passed: true,
    brand: brand.mode,
    version: source.releaseVersion,
    archiveBytes: (await stat(archive)).size,
    archiveEntries: entries.length,
    executableBytes: bytes.length,
    noDuplicateDependencies: true,
    noPython: true,
  }),
);
