import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const builder = require.resolve('electron-builder');
const library = require.resolve('app-builder-lib', { paths: [path.dirname(builder)] });
const { getConfig, validateConfiguration } = require(
  path.join(path.dirname(library), 'util/config/config.js'),
);
const config = await getConfig(project, 'electron-builder.portable.cjs', null);
await validateConfiguration(config, { isEnabled: false });
assert.equal(config.extends, null);
assert.equal(config.publish, null);
assert.deepEqual(config.extraResources, []);
assert.ok(!config.win, 'Experimental configuration must not inherit Windows build settings.');
assert.deepEqual(config.mac.target, ['dmg']);
assert.deepEqual(config.linux.target, ['AppImage']);
assert.ok(JSON.stringify(config.files).includes('!**/*.exe'));
console.log(
  JSON.stringify({
    passed: true,
    config: 'experimental macOS/Linux',
    nativeBuildAndHardwareTested: false,
  }),
);
