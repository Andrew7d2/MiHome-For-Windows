import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright';

const [baseline, candidate] = process.argv.slice(2);
assert.ok(baseline && candidate, 'Usage: node scripts/upgrade-profile.mjs <baseline> <candidate>');
const profile = await mkdtemp(
  path.join(process.env.MIHOME_PERF_DIR ?? os.tmpdir(), 'mihome-upgrade-'),
);
const env = { ...process.env, MIHOME_TEST_DATA_DIR: profile };
delete env.ELECTRON_RUN_AS_NODE;

async function run(executable, verify) {
  const app = await _electron.launch({
    executablePath: path.resolve(executable),
    args: ['--demo'],
    env,
  });
  try {
    const page = await app.firstWindow();
    await page.getByRole('heading', { name: '家庭概览', level: 1 }).waitFor();
    await verify(page);
    return await app.evaluate(({ app }) => app.getVersion());
  } finally {
    await app.close();
  }
}

const from = await run(baseline, async (page) => {
  await page.evaluate(async () => {
    const previous = await window.mihome.bootstrap();
    await window.mihome.saveSettings({
      ...previous.settings,
      theme: 'dark',
      trayColumns: 1,
      favoriteIds: ['demo-light-1'],
    });
  });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
});
const to = await run(candidate, async (page) => {
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  const settings = await page.evaluate(async () => (await window.mihome.bootstrap()).settings);
  assert.equal(settings.trayColumns, 1);
  assert.deepEqual(settings.favoriteIds, ['demo-light-1']);
});
assert.notEqual(from, to);
console.log(
  JSON.stringify({
    from,
    to,
    isolatedProfile: true,
    themeAndFavoritesAndTrayColumnsPreserved: true,
  }),
);
