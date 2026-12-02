import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { Store } from '../electron/store';

test('invalid storage names are rejected and failed replacements leave no temporary data', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mihome-atomic-integrity-'));
  const store = new Store(directory);
  try {
    for (const name of ['.', '..', '../other.json', 'data.', 'NUL', 'CON.json', 'LPT1'])
      await assert.rejects(store.save(name, { value: 1 }), /存储名称无效/);
    assert.deepEqual(await readdir(directory), []);
    await mkdir(path.join(directory, 'blocked.json'));
    await assert.rejects(store.save('blocked.json', { value: 2 }));
    assert.deepEqual(await readdir(directory), ['blocked.json']);
    await store.save('settings.json', { value: 3 });
    assert.deepEqual(await store.read('settings.json', {}), { value: 3 });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('strict history reads accept absence but reject damaged existing data without replacing it', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mihome-history-integrity-'));
  const store = new Store(directory),
    name = 'history-fixture.json',
    file = path.join(directory, name);
  try {
    assert.deepEqual(await store.read(name, [], { strict: true }), []);
    for (const content of ['{"broken":', '{"unexpected":"shape"}', 'null']) {
      await writeFile(file, content);
      await assert.rejects(store.read(name, [], { strict: true }), /原文件已保留/);
      assert.equal(await readFile(file, 'utf8'), content);
    }
    await store.save(name, [{ at: 1, value: 2 }]);
    assert.deepEqual(await store.read(name, [], { strict: true }), []);
    assert.deepEqual(
      JSON.parse(await readFile(path.join(directory, `quarantine-${name}`), 'utf8')),
      [{ at: 1, value: 2 }],
    );
    await writeFile(file, 'broken');
    assert.deepEqual(await store.read(name, []), []);
    await assert.rejects(store.read('../history.json', [], { strict: true }));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
