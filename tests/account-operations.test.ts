import test from 'node:test';
import assert from 'node:assert/strict';
import { forgetAccountAfterPersistence } from '../electron/account-operations';

test('removing an old account waits for its delayed active-session save and cannot be resurrected by remember', async () => {
  let release!: () => void;
  const atomic = new Promise<void>((resolve) => {
    release = resolve;
  });
  const saved = new Set(['account-a', 'account-b']);
  const order: string[] = [];
  const authPersistence = atomic.then(() => {
    order.push('remember-a');
    saved.add('account-a');
  });
  const removed = forgetAccountAfterPersistence(
    {
      forget: async (id) => {
        order.push('forget-a');
        saved.delete(id);
      },
    },
    'account-a',
    authPersistence,
  );
  await Promise.resolve();
  assert.deepEqual(order, []);
  release();
  await removed;
  assert.deepEqual(order, ['remember-a', 'forget-a']);
  assert.deepEqual([...saved], ['account-b']);
});

test('a failed active-session write does not prevent removing its saved account', async () => {
  let forgotten = '';
  await forgetAccountAfterPersistence(
    {
      forget: async (id) => {
        forgotten = id;
      },
    },
    'account-a',
    Promise.reject(new Error('atomic failed')),
  );
  assert.equal(forgotten, 'account-a');
});
