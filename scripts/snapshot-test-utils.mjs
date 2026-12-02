import assert from 'node:assert/strict';

export async function waitForSnapshot(page, predicate, description, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const state = await page.evaluate(() => window.mihome.bootstrap());
    if (await predicate(state)) return state;
    await page.waitForTimeout(Math.min(100, Math.max(0, deadline - Date.now())));
  }
  assert.fail(`Snapshot condition timed out: ${description}`);
}
