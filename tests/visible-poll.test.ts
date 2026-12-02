import test from 'node:test';
import assert from 'node:assert/strict';
import { visiblePoll } from '../src/lib/visible-poll';
import { errorMessage } from '../shared/errors';

function host() {
  const state = { hidden: false, timer: () => {}, event: () => {}, timers: 0, listeners: 0 };
  return {
    state,
    platform: {
      hidden: () => state.hidden,
      schedule: (run: () => void, _interval: number) => {
        state.timer = run;
        state.timers++;
        return () => {
          state.timers--;
        };
      },
      subscribe: (run: () => void) => {
        state.event = run;
        state.listeners++;
        return () => {
          state.listeners--;
        };
      },
    },
  };
}

test('visible polling coalesces focus and timer requests, pauses while hidden and honors force', async () => {
  const { state, platform } = host();
  let release!: (value: number) => void;
  const calls: boolean[] = [],
    values: number[] = [];
  const polling = visiblePoll(
    {
      interval: 5000,
      read: (force) => {
        calls.push(force);
        return new Promise<number>((resolve) => {
          release = resolve;
        });
      },
      onValue: (value) => values.push(value),
    },
    platform,
  );
  try {
    state.timer();
    state.event();
    await polling.refresh(true);
    assert.deepEqual(calls, [false]);
    release(1);
    await Promise.resolve();
    assert.deepEqual(values, [1]);
    state.hidden = true;
    await polling.refresh(true);
    state.event();
    assert.equal(calls.length, 1);
    state.hidden = false;
    const forced = polling.refresh(true);
    release(2);
    await forced;
    assert.deepEqual(calls, [false, true]);
  } finally {
    polling.stop();
  }
  assert.equal(state.timers, 0);
  assert.equal(state.listeners, 0);
});

for (const reject of [false, true])
  test(`stopping polling discards delayed ${reject ? 'errors' : 'results'} and releases listeners`, async () => {
    const { state, platform } = host();
    let complete!: () => void;
    const callbacks: string[] = [];
    const polling = visiblePoll(
      {
        interval: 5000,
        immediate: false,
        read: () =>
          new Promise((resolve, fail) => {
            complete = () => (reject ? fail(Error('old account')) : resolve('old account'));
          }),
        onValue: () => callbacks.push('value'),
        onError: () => callbacks.push('error'),
        onSettled: () => callbacks.push('settled'),
      },
      platform,
    );
    const pending = polling.refresh();
    polling.stop();
    complete();
    await pending;
    await polling.refresh();
    state.timer();
    state.event();
    assert.deepEqual(callbacks, []);
    assert.equal(state.listeners, 0);
    assert.equal(state.timers, 0);
  });

test('paused polling advances its clock without reading and recovers after a failed read', async () => {
  const { platform } = host();
  let paused = true,
    ticks = 0,
    reads = 0,
    errors = 0,
    settled = 0;
  const values: number[] = [];
  const polling = visiblePoll(
    {
      interval: 15000,
      immediate: false,
      paused: () => paused,
      onTick: () => ticks++,
      read: async () => {
        if (++reads === 1) throw Error('offline');
        return reads;
      },
      onError: () => errors++,
      onValue: (value) => values.push(value),
      onSettled: () => settled++,
    },
    platform,
  );
  try {
    await polling.refresh();
    assert.equal(ticks, 1);
    assert.equal(reads, 0);
    paused = false;
    await polling.refresh();
    await polling.refresh();
    assert.equal(errors, 1);
    assert.equal(settled, 2);
    assert.deepEqual(values, [2]);
  } finally {
    polling.stop();
  }
});

test('error messages normalize IPC wrappers and safely handle empty or non-error rejections', () => {
  assert.equal(
    errorMessage(new Error("Error invoking remote method 'mihome': Error: 设备离线")),
    '设备离线',
  );
  assert.equal(errorMessage('  请求失败  '), '请求失败');
  for (const value of [undefined, null, {}, 0, '', new Error('')])
    assert.equal(errorMessage(value, '请重试'), '请重试');
});
