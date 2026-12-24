import assert from 'node:assert/strict';
import test from 'node:test';
import type { BrowserWindow } from 'electron';
import { demoSnapshot } from '../shared/demo';
import { SnapshotPublisher } from '../electron/snapshot-publisher';
import { SnapshotWindows } from '../electron/snapshot-windows';
import { SNAPSHOT_UPDATE } from '../shared/ipc';
import {
  applySnapshotUpdate,
  type FullSnapshot,
  type SnapshotUpdate,
} from '../shared/snapshot-sync';
import { connectSnapshot } from '../src/lib/snapshot-connection';
import { dispatchIpc } from '../electron/ipc-handlers';

test('one reading delta shares untouched devices, metadata and settings; duplicates are suppressed', () => {
  const publisher = new SnapshotPublisher();
  const source = demoSnapshot();
  const full = publisher.publish(source, 1);
  assert.equal(full?.kind, 'full');
  if (full?.kind !== 'full') return assert.fail();
  assert.equal(publisher.publish(source, 1), undefined);
  const [device] = source.devices;
  device.properties[0].value = 908;
  source.scenesError = '测试失败';
  const patch = publisher.publish(source, 1);
  assert.equal(patch?.kind, 'patch');
  if (patch?.kind !== 'patch') return assert.fail();
  assert.ok(patch.devices && 'changes' in patch.devices);
  assert.equal(patch.devices.changes.length, 1);
  const properties = patch.devices.changes[0].properties;
  assert.ok(properties && 'changes' in properties);
  assert.deepEqual(properties.changes[0].state.set, { value: 908 });
  const state = applySnapshotUpdate(full, structuredClone(patch))!;
  assert.deepEqual(state.snapshot, source);
  assert.equal(applySnapshotUpdate(state, patch), state);
  assert.equal(state.snapshot.devices[1], full.snapshot.devices[1]);
  assert.equal(state.snapshot.devices[0].actions, full.snapshot.devices[0].actions);
  assert.equal(state.snapshot.settings, full.snapshot.settings);
  device.properties[0].value = 42;
  assert.equal(state.snapshot.devices[0].properties[0].value, 908);

  delete source.scenesError;
  source.devices.reverse();
  const directory = publisher.publish(source, 1)!;
  const next = applySnapshotUpdate(state, directory)!;
  assert.deepEqual(next.snapshot, source);
  const change = publisher.publish({ ...source, homeId: 'other' }, 2)!;
  assert.equal(change.kind, 'full');
  assert.equal(applySnapshotUpdate(change, patch), change);
});

test('renderer automatically recovers missing or out-of-order revisions and rejects stale replies', async () => {
  const pub = new SnapshotPublisher();
  const snapshot = demoSnapshot();
  const first = pub.publish(snapshot, 1) as FullSnapshot;
  snapshot.lastSync = 1;
  const second = pub.publish(snapshot, 1)!;
  snapshot.lastSync = 2;
  const third = pub.publish(snapshot, 1)!;
  assert.equal(applySnapshotUpdate(first, third), undefined);
  let listen!: (update: SnapshotUpdate) => void;
  let reply!: (frame: FullSnapshot) => void;
  let calls = 0;
  const published: number[] = [];
  const closed = connectSnapshot(
    {
      readSnapshot() {
        calls++;
        return new Promise((resolve) => {
          reply = resolve;
        });
      },
      onSnapshotUpdate(fn) {
        listen = fn;
        return () => {};
      },
    },
    (state) => published.push(state.lastSync ?? -1),
    (error) => assert.fail(String(error)),
    () => {},
  );
  listen(first);
  listen(third);
  reply(first);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 2);
  reply(pub.full(snapshot, 1));
  await new Promise((resolve) => setImmediate(resolve));
  listen(second);
  assert.deepEqual(published, [first.snapshot.lastSync ?? -1, 2]);
  closed();
  listen({ ...first, revision: 20 });
  assert.equal(published.length, 2);
});

test('hidden windows skip patches and receive one current full state when visible', () => {
  const pub = new SnapshotPublisher();
  const old = demoSnapshot();
  const first = pub.publish(old, 1)!;
  const delivery = new SnapshotWindows();
  let visible = true,
    contentsDestroyed = false;
  const frames: SnapshotUpdate[] = [];
  const window = {
    isVisible: () => visible,
    isDestroyed: () => false,
    isMinimized: () => false,
    webContents: {
      isDestroyed: () => contentsDestroyed,
      send: (channel: string, update: SnapshotUpdate) => {
        assert.equal(channel, SNAPSHOT_UPDATE);
        frames.push(update);
      },
    },
  } as unknown as BrowserWindow;
  const read = () => pub.full(old, 1);
  delivery.send(window, read, first);
  visible = false;
  old.lastSync = 10;
  delivery.send(window, read, pub.publish(old, 1));
  visible = true;
  delivery.send(window, read);
  delivery.send(window, read);
  contentsDestroyed = true;
  old.lastSync = 11;
  delivery.send(window, read, pub.publish(old, 1));
  assert.deepEqual(
    frames.map((item) => [item.kind, item.revision]),
    [
      ['full', 1],
      ['full', 2],
    ],
  );
});

test('IPC rejects unauthorized methods, unowned frames, invalid parameters, and redacts unexpected errors', async () => {
  const url = 'file:///C:/app/dist/index.html';
  const context = {
    url,
    expectedUrl: url,
    owned: true,
    mainFrame: true,
    role: 'main' as const,
    visible: true,
  };
  let actions = 0;
  const handlers = {
    setTrayExpanded: () => {
      actions++;
    },
    configureCameraNetwork: () => {
      actions++;
    },
    sendVoice: () => {
      throw new Error('失败 Token=private');
    },
    minimize: () => {
      actions++;
    },
  };
  await assert.rejects(dispatchIpc(handlers, context, 'setTrayExpanded', [true]), /功能不可用/);
  await assert.rejects(dispatchIpc(handlers, context, '__proto__', []), /功能不可用/);
  await assert.rejects(
    dispatchIpc(handlers, { ...context, mainFrame: false }, 'minimize', []),
    /请求无效/,
  );
  await assert.rejects(
    dispatchIpc(handlers, { ...context, url: 'https://example.org/' }, 'minimize', []),
    /请求无效/,
  );
  await assert.rejects(
    dispatchIpc(handlers, { ...context, visible: false }, 'configureCameraNetwork', ['d', 'allow']),
    /授权请求无效/,
  );
  await assert.rejects(dispatchIpc(handlers, context, 'sendVoice', ['d', {}]), /请求参数无效/);
  await assert.rejects(
    dispatchIpc(handlers, context, 'sendVoice', ['d', 'text']),
    /^Error: 操作失败，请刷新后重试。$/,
  );
  assert.equal(actions, 0);
  await dispatchIpc(handlers, context, 'minimize', []);
  assert.equal(actions, 1);
});
