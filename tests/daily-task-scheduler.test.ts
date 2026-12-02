import assert from 'node:assert/strict';
import test from 'node:test';
import { DailyTaskScheduler } from '../electron/daily-task-scheduler';
import type { DailyTask } from '../shared/daily-tasks';

const minute = (hour: number, minutes = 0, day = 27) =>
  new Date(2026, 9, day, hour, minutes).getTime();
const base: DailyTask = {
  id: 'task-a',
  accountId: 'account-a',
  homeId: 'home-a',
  did: 'device-a',
  model: 'fixture.light.v1',
  siid: 2,
  piid: 1,
  time: '10:00',
  action: 'on',
  enabled: true,
  createdAt: minute(8),
};
const turns = async () => {
  for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve));
};
function fixture() {
  let now = minute(9, 59),
    data: unknown,
    fail = false;
  let tasks = [base];
  let enabled = true;
  const writes: string[] = [],
    notices: { title: string; body: string }[] = [];
  let preparation: (() => Promise<void>) | undefined;
  const store = {
    async read<T>(_name: string, fallback: T) {
      return structuredClone((data === undefined ? fallback : data) as T);
    },
    async save(_name: string, value: unknown) {
      if (fail) throw Error('storage');
      data = structuredClone(value);
    },
  };
  const create = () =>
    new DailyTaskScheduler({
      store,
      tasks: () => tasks,
      enabled: () => enabled,
      now: () => now,
      execute: async (task, context) => {
        if (preparation) await preparation();
        context.assertDue();
        writes.push(task.id);
      },
      notify: (notice) => notices.push(notice),
    });
  return {
    create,
    setEnabled: (value: boolean) => (enabled = value),
    writes,
    notices,
    setNow: (value: number) => (now = value),
    setTasks: (value: DailyTask[]) => (tasks = value),
    fail: () => (fail = true),
    prepare: (value: () => Promise<void>) => (preparation = value),
    journal: () => data,
    corrupt: (value: unknown = { broken: true }) => (data = value),
  };
}
test('exact due minute executes once after a durable claim despite overlapping ticks and restart', async () => {
  const f = fixture(),
    engine = f.create();
  await engine.start(false);
  f.setNow(minute(10));
  await Promise.all([engine.tick(), engine.tick()]);
  await turns();
  assert.deepEqual(f.writes, ['task-a']);
  assert.ok(JSON.stringify(f.journal()).includes('receipts'));
  await engine.tick();
  engine.stop();
  const restarted = f.create();
  await restarted.start(false);
  await turns();
  assert.equal(f.writes.length, 1);
  restarted.stop();
});
test('sleep, restart and forward clock gaps only remind and never catch up', async () => {
  for (const boundary of ['sleep', 'restart', 'jump']) {
    const f = fixture();
    let engine = f.create();
    await engine.start(false);
    if (boundary === 'sleep') engine.suspend();
    if (boundary === 'restart') engine.stop();
    f.setNow(minute(10, 2));
    if (boundary === 'sleep') await engine.resume(false);
    else if (boundary === 'restart') {
      engine = f.create();
      await engine.start(false);
    } else await engine.tick();
    await turns();
    assert.deepEqual(f.writes, [], boundary);
    assert.equal(f.notices.length, 1, boundary);
    engine.stop();
  }
});
test('backward clock and repeated local dates cannot repeat an occurrence', async () => {
  const f = fixture(),
    engine = f.create();
  await engine.start(false);
  f.setNow(minute(10));
  await engine.tick();
  await turns();
  f.setNow(minute(9, 59));
  await engine.tick();
  f.setNow(minute(10));
  await engine.tick();
  await turns();
  assert.equal(f.writes.length, 1);
  f.setNow(minute(9, 59, 28));
  await engine.tick();
  f.setNow(minute(10, 0, 28));
  await engine.tick();
  await turns();
  assert.equal(f.writes.length, 2);
  engine.stop();
});
test('failed or corrupt journal never permits a write or silently resets', async () => {
  for (const corrupt of [false, true]) {
    const f = fixture();
    if (corrupt) f.corrupt();
    const engine = f.create();
    await engine.start(false);
    f.fail();
    f.setNow(minute(10));
    await engine.tick();
    await turns();
    assert.equal(f.writes.length, 0);
    assert.ok(f.notices.length);
    engine.stop();
  }
});

test('a persisted null journal is corrupt and must not be reset', async () => {
  const f = fixture();
  f.corrupt(null);
  const engine = f.create();
  await engine.start(false);
  f.setNow(minute(10));
  await engine.tick();
  await turns();
  assert.deepEqual(f.writes, []);
  assert.equal(f.journal(), null);
  assert.equal(f.notices.length, 1);
  engine.stop();
});

test('expired queued occurrences are removed before replacement tasks are claimed', async () => {
  const f = fixture(),
    releases: (() => void)[] = [];
  f.setTasks(Array.from({ length: 100 }, (_, i) => ({ ...base, id: `old-${i}` })));
  f.prepare(() => new Promise<void>((resolve) => releases.push(resolve)));
  const engine = f.create();
  await engine.start(false);
  f.setNow(minute(10));
  await engine.tick();
  await turns();
  f.setTasks(Array.from({ length: 100 }, (_, i) => ({ ...base, id: `new-${i}`, time: '10:01' })));
  await engine.tick();
  f.setNow(minute(10, 1));
  await engine.tick();
  const journal = f.journal() as { pending: string[] };
  assert.equal(journal.pending.length, 100);
  engine.stop();
  const restarted = f.create();
  await restarted.start(false);
  assert.ok(!f.notices.some((notice) => notice.title === '定时任务已暂停'));
  assert.deepEqual(f.writes, []);
  restarted.stop();
  releases.forEach((release) => release());
  await turns();
});
test('claim is persisted before execution and a slow preparation expires without a late write or retry', async () => {
  const f = fixture(),
    engine = f.create();
  let release!: () => void;
  f.prepare(async () => {
    assert.ok(JSON.stringify(f.journal()).includes('receipts'));
    await new Promise<void>((resolve) => (release = resolve));
  });
  await engine.start(false);
  f.setNow(minute(10));
  await engine.tick();
  await turns();
  f.setNow(minute(10, 1));
  release();
  await turns();
  assert.equal(f.writes.length, 0);
  await engine.tick();
  await turns();
  assert.equal(f.writes.length, 0);
  engine.stop();
});
test('new, imported and edited tasks do not backfill the current minute', async () => {
  const f = fixture(),
    engine = f.create();
  await engine.start(false);
  f.setNow(minute(10));
  f.setTasks([{ ...base, action: 'off' }]);
  await engine.tick();
  await turns();
  assert.equal(f.writes.length, 0);
  f.setNow(minute(10, 1));
  f.setTasks([{ ...base, id: 'new-import', time: '10:01' }]);
  await engine.tick();
  await turns();
  assert.equal(f.writes.length, 0);
  engine.stop();
});
test('an edit, suspension or stop while preparing prevents the outbound write', async () => {
  for (const boundary of ['edit', 'suspend', 'stop']) {
    const f = fixture(),
      engine = f.create();
    let release!: () => void;
    f.prepare(() => new Promise<void>((resolve) => (release = resolve)));
    await engine.start(false);
    f.setNow(minute(10));
    await engine.tick();
    await turns();
    if (boundary === 'edit') f.setTasks([{ ...base, action: 'off' }]);
    else if (boundary === 'suspend') engine.suspend();
    else engine.stop();
    release();
    await turns();
    assert.equal(f.writes.length, 0, boundary);
    engine.stop();
  }
});
test('an ambiguous write error consumes the occurrence and is never retried after restart', async () => {
  const f = fixture();
  let attempts = 0;
  f.prepare(async () => {
    attempts++;
    throw Error('ambiguous');
  });
  const engine = f.create();
  await engine.start(false);
  f.setNow(minute(10));
  await engine.tick();
  await turns();
  engine.stop();
  const restarted = f.create();
  await restarted.start(false);
  await restarted.tick();
  await turns();
  assert.equal(attempts, 1);
  restarted.stop();
});
test('suspend and resume during a slow claim save cannot revive the pending execution', async () => {
  let now = minute(9, 59),
    data: unknown,
    writes = 0,
    release!: () => void,
    entered!: () => void,
    held = false;
  const notices: unknown[] = [];
  const enteredPromise = new Promise<void>((resolve) => (entered = resolve));
  const engine = new DailyTaskScheduler({
    now: () => now,
    tasks: () => [base],
    notify: (notice) => notices.push(notice),
    store: {
      async read<T>(_n: string, fallback: T) {
        return (data ?? fallback) as T;
      },
      async save(_n: string, value: unknown) {
        data = structuredClone(value);
        if (now === minute(10) && !held) {
          held = true;
          entered();
          await new Promise<void>((resolve) => (release = resolve));
        }
      },
    },
    execute: async (_task, context) => {
      context.assertDue();
      writes++;
    },
  });
  await engine.start(false);
  now = minute(10);
  const tick = engine.tick();
  await enteredPromise;
  engine.suspend();
  const resumed = engine.resume(false);
  release();
  await Promise.all([tick, resumed]);
  await turns();
  assert.equal(writes, 0);
  assert.equal(notices.length, 1);
  engine.stop();
});
test('only three preparations run together and queued tasks expire without starting later', async () => {
  const f = fixture();
  f.setTasks(Array.from({ length: 5 }, (_, i) => ({ ...base, id: `task-${i}` })));
  let active = 0,
    peak = 0;
  const releases: (() => void)[] = [];
  f.prepare(async () => {
    peak = Math.max(peak, ++active);
    await new Promise<void>((resolve) => releases.push(resolve));
    active--;
  });
  const engine = f.create();
  await engine.start(false);
  f.setNow(minute(10));
  await engine.tick();
  await turns();
  assert.equal(peak, 3);
  f.setNow(minute(10, 1));
  releases.forEach((release) => release());
  await turns();
  assert.equal(peak, 3);
  assert.equal(f.writes.length, 0);
  engine.stop();
});

test('a late previous-day completion cannot consume the next day pending receipt', async () => {
  const f = fixture(),
    releases: (() => void)[] = [];
  f.prepare(() => new Promise<void>((resolve) => releases.push(resolve)));
  const engine = f.create();
  await engine.start(false);
  f.setNow(minute(10));
  await engine.tick();
  await turns();
  f.setNow(minute(9, 59, 28));
  await engine.tick();
  f.setNow(minute(10, 0, 28));
  await engine.tick();
  await turns();
  assert.equal(releases.length, 2);
  releases[0]();
  await turns();
  assert.equal((f.journal() as { pending: string[] }).pending.length, 1);
  assert.deepEqual(f.writes, []);
  releases[1]();
  await turns();
  assert.deepEqual(f.writes, ['task-a']);
  assert.deepEqual((f.journal() as { pending: string[] }).pending, []);
  engine.stop();
});

test('completion and minute journal saves serialize without losing claims or the newest cursor', async () => {
  let now = minute(9, 59),
    data: unknown,
    active = 0,
    peak = 0,
    hold = false,
    release!: () => void,
    entered!: () => void;
  const ready = new Promise<void>((resolve) => (entered = resolve));
  const tasks = Array.from({ length: 3 }, (_, index) => ({ ...base, id: `parallel-${index}` }));
  const engine = new DailyTaskScheduler({
    now: () => now,
    tasks: () => tasks,
    notify: () => {},
    store: {
      async read<T>(_name: string, fallback: T) {
        return structuredClone((data ?? fallback) as T);
      },
      async save(_name: string, value: unknown) {
        active++;
        peak = Math.max(peak, active);
        try {
          if (hold) {
            hold = false;
            entered();
            await new Promise<void>((resolve) => (release = resolve));
          }
          data = structuredClone(value);
        } finally {
          active--;
        }
      },
    },
    execute: async () => {
      hold = true;
    },
  });
  await engine.start(false);
  now = minute(10);
  await engine.tick();
  await ready;
  now = minute(10, 1);
  const later = engine.tick();
  release();
  // Only the first completion save is delayed.
  hold = false;
  await later;
  await turns();
  const journal = data as { cursor: number; receipts: string[]; pending: string[] };
  assert.equal(peak, 1);
  assert.equal(journal.cursor, Math.floor(now / 60000));
  assert.equal(journal.receipts.length, 3);
  assert.deepEqual(journal.pending, []);
  engine.stop();
});

test('global disable preserves tasks and blocks due, preparing and queued writes', async () => {
  for (const preparing of [false, true]) {
    const f = fixture();
    const releases: (() => void)[] = [];
    f.setTasks(Array.from({ length: 5 }, (_, i) => ({ ...base, id: `task-${i}` })));
    if (preparing) f.prepare(() => new Promise<void>((resolve) => releases.push(resolve)));
    const engine = f.create();
    await engine.start(false);
    if (!preparing) f.setEnabled(false);
    f.setNow(minute(10));
    await engine.tick();
    await turns();
    f.setEnabled(false);
    releases.forEach((release) => release());
    await turns();
    assert.deepEqual(f.writes, []);
    f.setEnabled(true);
    await engine.tick();
    await turns();
    assert.deepEqual(f.writes, [], 'enabling does not backfill the disabled occurrence');
    engine.stop();
  }
});
