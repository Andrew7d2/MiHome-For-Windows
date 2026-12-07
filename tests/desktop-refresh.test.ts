import assert from 'node:assert/strict';
import test from 'node:test';
import { DesktopRefresh } from '../electron/desktop-refresh';

test('wake and network recovery coalesce while an automatic refresh is in flight', async () => {
  let online = false;
  let runs = 0;
  let finish!: () => void;
  const refresh = new DesktopRefresh({
    scope: () => ['live', 'account', 'home', 1],
    online: () => online,
    refresh: () => {
      runs++;
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    },
    report: () => {},
  });
  const pending = refresh.tick();
  online = true;
  refresh.observeNetwork();
  refresh.resume();
  assert.equal(runs, 1);
  finish();
  await pending;
  assert.equal(runs, 2);
  refresh.resume();
  refresh.stop();
  finish();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(runs, 2);
});

test('an actual offline failure backs off; reconnect bypasses backoff and the network hint alone does not block a request', async () => {
  let online = false;
  let now = 1000;
  let calls = 0;
  const failure = Object.assign(new Error('offline'), { kind: 'network' });
  const reported: unknown[] = [];
  const refresh = new DesktopRefresh({
    scope: () => ['live', 'account', 'home', 1],
    online: () => online,
    now: () => now,
    refresh: async () => {
      calls++;
      if (calls === 1) throw failure;
    },
    report: (error) => reported.push(error),
  });
  await refresh.tick();
  now += 5000;
  await refresh.tick();
  assert.equal(calls, 1);
  online = true;
  refresh.observeNetwork();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 2);
  assert.deepEqual(reported, [failure, undefined]);
});

test('background refresh does not overlap and drops reports across session or home generations', async () => {
  let finish!: () => void;
  const reports: unknown[] = [];
  let calls = 0;
  let generation = 1;
  const refresh = new DesktopRefresh({
    scope: () => ['live', 'account', 'home', generation],
    online: () => true,
    refresh: () => {
      calls++;
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    },
    report: (error) => reports.push(error),
  });
  const first = refresh.tick();
  await refresh.tick();
  assert.equal(calls, 1);
  generation++;
  finish();
  await first;
  assert.deepEqual(reports, []);
  refresh.suspend();
  await refresh.tick();
  assert.equal(calls, 1);
  refresh.resume();
  assert.equal(calls, 2);
  refresh.stop();
  finish();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(reports, []);
});
