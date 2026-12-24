import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { Store } from '../electron/store';
import { historyArchive, restoreHistoryArchive } from '../electron/history-archive';
import type { DailyEnergyPoint, HistoryPoint } from '../shared/types';

const day = 86_400_000;
const now = Date.UTC(2026, 7, 1, 12);
const point = (at: number, value: number, key = 'temperature'): HistoryPoint => ({
  at,
  did: 'sensor',
  key,
  value,
  source: 'local',
});
const daily = (at: number, kwh: number): DailyEnergyPoint => ({
  at,
  did: 'meter',
  kwh,
  source: 'cloud',
});

async function fixture(t: TestContext) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mihome-history-upgrade-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
  return directory;
}

test('legacy files migrate once, retain all valid records and can export and restore the existing format', async (t) => {
  const directory = await fixture(t);
  const old = new Store(directory);
  const scope = old.scope('account', 'home');
  const samples = [
    point(now - day * 40, 23, 'energy-cumulative:2.1'),
    point(now - day, 0),
    point(now, 18),
  ];
  const months = [daily(now - 31 * day, 3), daily(now, 0)];
  const legacySampleFile = 'history-' + scope + '.json';
  await old.save(legacySampleFile, [...samples, null]);
  await old.save('daily-energy-' + scope + '.json', months);
  const upgraded = new Store(directory);
  const archive = await historyArchive(upgraded, scope);
  assert.deepEqual(archive.history, samples);
  assert.deepEqual(archive.daily, months);
  assert.deepEqual(await upgraded.read('quarantine-' + legacySampleFile, []), [null]);
  assert.equal(await upgraded.bytes(legacySampleFile), null);
  assert.deepEqual(await upgraded.history.readSamples(scope, now - day, now), samples.slice(1));
  assert.deepEqual(await upgraded.history.readDaily(scope, now - day, now), months.slice(1));
  assert.deepEqual(await upgraded.history.readSamples(upgraded.scope('account', 'other')), []);
  const second = new Store(directory);
  await restoreHistoryArchive(second, scope, archive, () => {}, now);
  await restoreHistoryArchive(second, scope, archive, () => {}, now);
  assert.deepEqual(await second.history.readSamples(scope), samples);
  assert.deepEqual(await second.history.readDaily(scope), months);
});

test('a failed migration before manifest commit leaves the legacy bytes and can restart without loss', async (t) => {
  const directory = await fixture(t);
  class FailingStore extends Store {
    override async save(name: string, data: unknown): Promise<void> {
      if (name.endsWith('-v2.json')) throw new Error('simulated manifest write failure');
      await super.save(name, data);
    }
  }
  const store = new FailingStore(directory);
  const scope = store.scope('account', 'home');
  const original = 'history-' + scope + '.json';
  const samples = [point(now - day, 1), point(now, 2)];
  await store.save(original, samples);
  const bytes = await readFile(path.join(directory, original));
  await assert.rejects(store.history.readSamples(scope), /write failure/);
  assert.deepEqual(await readdir(directory), [original]);
  assert.deepEqual(await readFile(path.join(directory, original)), bytes);
  const recovered = new Store(directory);
  assert.deepEqual(await recovered.history.readSamples(scope), samples);
});

test('interrupted updates leave the committed index intact and cannot resurrect trimmed or orphaned samples', async (t) => {
  const directory = await fixture(t);
  const store = new Store(directory);
  const scope = store.scope('account', 'home');
  await store.history.appendSamples(scope, [point(now - 34 * day, 18), point(now, 19)], now);
  const initialFiles = await readdir(directory);
  const orphan = 'history-' + scope + '-v2-2026-08-01-00000000-0000-0000-0000-000000000000.json';
  await writeFile(path.join(directory, orphan), JSON.stringify([point(now, 102)]));
  await writeFile(path.join(directory, orphan + '.00000000-0000-0000-0000-000000000001.tmp'), '[');
  await writeFile(
    path.join(directory, 'history-' + scope + '-v2.json.00000000-0000-0000-0000-000000000002.tmp'),
    '{',
  );
  const reopened = new Store(directory);
  assert.deepEqual(await reopened.history.readSamples(scope), [
    point(now - 34 * day, 18),
    point(now, 19),
  ]);
  assert.deepEqual(await readdir(directory), initialFiles);
  const response = await Promise.allSettled([
    reopened.history.appendSamples(scope, [point(now + day, 20)], now + day, () => {
      throw new Error('family changed');
    }),
    reopened.history.appendSamples(scope, [point(now + day * 2, 21)], now + day * 2),
  ]);
  assert.equal(response[0].status, 'rejected');
  assert.equal(response[1].status, 'fulfilled');
  assert.deepEqual(await reopened.history.readSamples(scope), [
    point(now, 19),
    point(now + day * 2, 21),
  ]);
});

test('a damaged locked shard in the requested range fails without overwriting the shard or the index', async (t) => {
  const directory = await fixture(t);
  const store = new Store(directory);
  const scope = store.scope('account', 'home');
  await store.history.appendSamples(scope, [point(now - day, 18), point(now, 19)], now);
  const files = await readdir(directory);
  const latest = files.find((file) => file.includes('-2026-08-01-'));
  assert.ok(latest);
  const damaged = '[{';
  await writeFile(path.join(directory, latest), damaged);
  assert.deepEqual(await store.history.readSamples(scope, now - day, now - day), [
    point(now - day, 18),
  ]);
  await assert.rejects(
    store.history.appendSamples(scope, [point(now + 1, 20)], now + 1),
    /原文件已保留/,
  );
  assert.equal(await readFile(path.join(directory, latest), 'utf8'), damaged);
  assert.deepEqual(await readdir(directory), files);
});

test('a V2 shard with matching count and date but modified contents fails intact', async (t) => {
  const directory = await fixture(t);
  const store = new Store(directory);
  const scope = store.scope('account', 'home');
  await store.history.appendSamples(scope, [point(now, 19)], now);
  const name = (await readdir(directory)).find((file) => file.includes('-2026-08-01-'))!;
  const original = JSON.stringify([point(now, 20)]);
  await writeFile(path.join(directory, name), original);
  await assert.rejects(store.history.readSamples(scope), /原文件已保留/);
  assert.equal(await readFile(path.join(directory, name), 'utf8'), original);
  assert.ok(!(await readdir(directory)).some((file) => file.startsWith('quarantine-')));
});
