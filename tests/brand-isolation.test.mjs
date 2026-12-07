import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { brandConfig } from '../scripts/brand-config.cjs';

test('a source tree without private assets builds publicly; explicit public never uses private paths', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'mihome-brand-'));
  try {
    const publicBuild = brandConfig(root, '');
    assert.equal(publicBuild.mode, 'public');
    assert.equal(publicBuild.png, 'assets/icon.png');
    assert.throws(() => brandConfig(root, 'private'), /missing/);
    await mkdir(path.join(root, 'private-brand'));
    assert.throws(() => brandConfig(root, ''), /missing/);
    await writeFile(path.join(root, 'private-brand/icon.png'), 'synthetic fixture');
    const local = brandConfig(root, '');
    assert.equal(local.mode, 'private');
    assert.notEqual(local.png, publicBuild.png);
    for (const key of ['renderer', 'electron', 'appRoot', 'release', 'portable'])
      assert.notEqual(local[key], publicBuild[key], key);
    assert.deepEqual(brandConfig(root, 'public'), publicBuild);
    assert.throws(() => brandConfig(root, 'unknown'), /Invalid/);
  } finally {
    await rm(root, { recursive: true });
  }
});
