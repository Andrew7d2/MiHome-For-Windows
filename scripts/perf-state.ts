import assert from 'node:assert/strict';
import { readdir, stat, mkdtemp, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { serialize } from 'node:v8';
import type { Device, HistoryPoint, Snapshot } from '../shared/types';
import type { SnapshotUpdate } from '../shared/snapshot-sync';

const source = path.resolve(process.argv[2] ?? '.');
const from = (file: string) => pathToFileURL(path.join(source, file)).href;

async function run() {
  const { HomeService } = (await import(
    from('electron/service.ts')
  )) as typeof import('../electron/service');
  const { Store } = (await import(from('electron/store.ts'))) as typeof import('../electron/store');
  const { retention } = (await import(
    from('shared/analytics.ts')
  )) as typeof import('../shared/analytics');
  const { localDailyEnergy, energyDashboard } = (await import(
    from('shared/energy.ts')
  )) as typeof import('../shared/energy');
  const scratch = process.env.MIHOME_PERF_DIR ?? os.tmpdir();
  await mkdir(scratch, { recursive: true });
  const root = await mkdtemp(path.join(scratch, 'mihome-state-perf-'));
  const originalClone = globalThis.structuredClone;
  const times = (items: number[]) => {
    const sorted = [...items].sort((a, b) => a - b);
    return {
      medianMs: sorted[Math.floor(sorted.length / 2)],
      p95Ms: sorted[Math.floor(sorted.length * 0.95)],
    };
  };
  const snapshots = [];
  for (const count of [10, 50, 100, 200]) {
    const packets: (Snapshot | SnapshotUpdate)[] = [];
    const service = new HomeService(
      new Store(root),
      (state, update) => {
        packets.push(update ?? state);
      },
      async () => {},
    );
    await service.setDemo(true);
    const template = service.snapshot.devices.find((d) => d.did === 'demo-light-1');
    assert.ok(template);
    service.snapshot.devices = Array.from({ length: count }, (_, i): Device => ({
      ...originalClone(template),
      did: i === 0 ? template.did : 'fixture-light-' + i,
    }));
    service.send();
    for (let i = 0; i < 8; i++)
      await service.setProperty({ did: template.did, siid: 2, piid: 2, value: 30 + i });
    packets.length = 0;
    let clones = 0;
    let cloneMs = 0;
    const elapsed = [];
    globalThis.structuredClone = (value, options) => {
      const started = performance.now();
      try {
        return originalClone(value, options);
      } finally {
        clones++;
        cloneMs += performance.now() - started;
      }
    };
    try {
      for (let i = 0; i < 40; i++) {
        const started = performance.now();
        await service.setProperty({ did: template.did, siid: 2, piid: 2, value: 40 + i });
        elapsed.push(performance.now() - started);
      }
    } finally {
      globalThis.structuredClone = originalClone;
    }
    const writes = packets.length;
    const bytes = packets.reduce((sum, value) => sum + serialize(value).byteLength, 0);
    for (let i = 0; i < 20; i++) service.send();
    snapshots.push({
      devices: count,
      fullSnapshotBytes: serialize(service.snapshot).byteLength,
      writes,
      simulatedV8WireBytes: bytes,
      unchangedBroadcasts: packets.length - writes,
      clones,
      cloneMs,
      ...times(elapsed),
    });
    packets.length = 0;
  }

  class MeasuredStore extends Store {
    readBytes = 0;
    writeBytes = 0;
    writes = 0;
    override async atomic(name: string, data: string | Buffer) {
      await super.atomic(name, data);
      this.writeBytes += Buffer.byteLength(data);
      this.writes++;
    }
    override async read<T>(name: string, fallback: T, options: { strict?: boolean } = {}) {
      this.readBytes += await stat(path.join(this.directory, name)).then(
        (info) => info.size,
        () => 0,
      );
      return super.read(name, fallback, options);
    }
  }
  const store = new MeasuredStore(root);
  const scope = store.scope('fixture', 'home');
  const legacy = 'history-' + scope + '.json';
  const now = new Date(2026, 8, 20, 14).getTime();
  const hourMs = 3_600_000;
  const fixture = Array.from({ length: 90 * 24 * 64 }, (_, i): HistoryPoint => ({
    at: now - Math.floor(i / 64) * hourMs,
    did: 'meter-' + (i % 64),
    key: i % 4 === 0 && i < 30 * 24 * 64 ? 'temperature' : 'energy-cumulative:4.1',
    value: 2200 - Math.floor(i / 64),
    source: 'local',
  }));
  await store.save(legacy, fixture);
  const startMigration = performance.now();
  const read = () =>
    store.history
      ? store.history.readSamples(scope, now - 24 * hourMs)
      : store
          .read<HistoryPoint[]>(legacy, [], { strict: true })
          .then((rows) => rows.filter((row) => row.at >= now - 24 * hourMs));
  await read();
  const initializedMs = performance.now() - startMigration;
  store.readBytes = store.writeBytes = store.writes = 0;
  const reads = [];
  const appends = [];
  const calculations = [];
  const service = new HomeService(
    new Store(root),
    () => {},
    async () => {},
  );
  await service.setDemo(true);
  const plug = service.snapshot.devices.find((device) => device.kind === 'plug');
  assert.ok(plug);
  const devices = Array.from({ length: 64 }, (_, index) => ({ ...plug, did: 'meter-' + index }));
  for (let i = 0; i < 8; i++) {
    let start = performance.now();
    const records = await read();
    reads.push(performance.now() - start);
    assert.equal(records.length >= 24 * 64, true);
    start = performance.now();
    energyDashboard(
      devices,
      localDailyEnergy(records, devices, now),
      0.55,
      now,
      undefined,
      records,
    );
    calculations.push(performance.now() - start);
    const sample: HistoryPoint = { ...fixture[0], at: now - 60_000 + i };
    start = performance.now();
    if (store.history) await store.history.appendSamples(scope, [sample], now);
    else
      await store.update<HistoryPoint[]>(legacy, [], (rows) => retention([...rows, sample], now));
    appends.push(performance.now() - start);
  }
  console.log(
    JSON.stringify({
      snapshots,
      history: {
        fixtureRows: fixture.length,
        initializedMs,
        read: times(reads),
        append: times(appends),
        statistics: times(calculations),
        readBytes: store.readBytes,
        writeBytes: store.writeBytes,
        writes: store.writes,
        files: (await readdir(root)).length,
      },
    }),
  );
}
void run().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
