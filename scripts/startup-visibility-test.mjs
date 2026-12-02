import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { _electron } from 'playwright';
import { waitForSnapshot } from './snapshot-test-utils.mjs';

export async function testStartupVisibility(options, testData) {
  const parent = path.join(testData, 'startup-visibility');
  await mkdir(parent, { recursive: true });
  for (const scenario of [
    { name: 'legacy-visible', settings: { autoStart: true }, args: [], visible: true },
    {
      name: 'silent',
      settings: { autoStart: false, silentStart: true },
      args: ['--tray'],
      visible: false,
    },
    {
      name: 'legacy-minimized',
      settings: { autoStart: false, silentStart: false },
      args: ['--start-minimized', '--tray'],
      visible: false,
    },
  ]) {
    const directory = await mkdtemp(path.join(parent, `${scenario.name}-`));
    await writeFile(
      path.join(directory, 'settings.json'),
      JSON.stringify({ ...scenario.settings, trayShortcut: '' }),
    );
    const application = await _electron.launch({
      ...options,
      args: [
        ...options.args.filter((arg) => !['--tray', '--start-minimized'].includes(arg)),
        ...scenario.args,
      ],
      env: { ...options.env, MIHOME_TEST_DATA_DIR: directory },
    });
    try {
      const page = await application.firstWindow();
      await waitForSnapshot(page, (snapshot) => snapshot.mode === 'demo', scenario.name);
      const state = await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((window) => ({
          visible: window.isVisible(),
          url: window.webContents.getURL(),
        })),
      );
      assert.equal(state.length, 1, `${scenario.name}: no unsolicited tray panel`);
      assert.equal(state[0].visible, scenario.visible, `${scenario.name}: main visibility`);
      const snapshot = await page.evaluate(() => window.mihome.bootstrap());
      assert.equal(snapshot.settings.autoStart, scenario.settings.autoStart);
      assert.equal(snapshot.settings.silentStart, scenario.settings.silentStart ?? false);

      await page.evaluate(() => window.mihome.showMain());
      assert.equal(
        await application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().some((window) => window.isVisible()),
        ),
        true,
        `${scenario.name}: the loaded main window can be opened from the tray`,
      );
    } finally {
      await application.close();
    }
  }
}
