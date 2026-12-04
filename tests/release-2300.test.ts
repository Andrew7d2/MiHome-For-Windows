import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { checkRelease } from '../electron/release-check';
import { desktopWindowBounds } from '../electron/tray-layout';
import { WindowsAutomation } from '../electron/windows-automation';
import { Store } from '../electron/store';
import { validateWindowsRules, taskMatchesDay, validateTaskRepeat } from '../shared/automation';
import { validateSettings } from '../electron/validation';
import { defaultSettings, demoSnapshot } from '../shared/demo';
import { mergeAccountSettings } from '../electron/automatic-settings-backups';
import { energyDashboard } from '../shared/energy';
import { energyPeriods } from '../shared/energy-periods';
import { DailyTaskScheduler } from '../electron/daily-task-scheduler';

test('public release check compares four numeric parts, excludes prereleases and sends no credentials', async () => {
  const repo = 'public-owner/project';
  const request: typeof fetch = async (url, init) => {
    assert.equal(String(url), 'https://api.github.com/repos/public-owner/project/releases/latest');
    assert.equal(init?.credentials, 'omit');
    assert.equal(init?.redirect, 'manual');
    const headers = new Headers(init?.headers);
    assert.equal(headers.has('Authorization'), false);
    assert.equal(headers.has('Cookie'), false);
    return Response.json({
      tag_name: 'v2.3.0.10',
      draft: false,
      prerelease: false,
      body: 'Changes',
      html_url: 'https://invalid.test/',
    });
  };
  assert.deepEqual(await checkRelease(repo, '2.3.0.9', request), {
    version: '2.3.0.10',
    notes: 'Changes',
    url: 'https://github.com/public-owner/project/releases/tag/v2.3.0.10',
  });
  assert.equal(await checkRelease(repo, '2.3.0.11', request), undefined);
  assert.equal(
    await checkRelease(repo, '2.3.0.9', async () =>
      Response.json({ tag_name: 'v2.3.0.10', draft: false, prerelease: true }),
    ),
    undefined,
  );
});

const scene = { kind: 'scene', sceneId: 'scene' } as const;
const processRule = {
  id: 'rule',
  accountId: 'account',
  homeId: 'home',
  name: 'Game closed',
  enabled: true,
  trigger: { kind: 'process-exit', exe: 'Game.exe' },
  actions: [scene],
  cooldown: 30,
};
test('Windows rules baseline process state, reject arbitrary commands and retain cooldown across restarts', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mihome-rules-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const rules = validateWindowsRules([processRule]);
  assert.throws(() =>
    validateWindowsRules([{ ...processRule, actions: [{ kind: 'shell', command: 'exe' }] }]),
  );
  assert.throws(() =>
    validateWindowsRules([
      { ...processRule, trigger: { kind: 'process-start', exe: 'folder/game.exe' } },
    ]),
  );
  let present = true,
    elapsed = 0,
    count = 0,
    failed = false;
  const options = {
    rules: () => rules,
    processNames: async () => {
      if (failed) throw new Error('not observed');
      return new Set(present ? ['game.exe'] : []);
    },
    idle: () => 0,
    store: new Store(directory),
    execute: async () => {
      count++;
    },
    notify: () => {},
    now: () => 1_800_000_000_000 + elapsed,
  };
  const a = new WindowsAutomation(options);
  await a.poll();
  failed = true;
  await a.poll();
  failed = false;
  present = false;
  await a.poll();
  assert.equal(count, 0);
  present = true;
  await a.poll();
  present = false;
  await Promise.all([a.poll(), a.poll()]);
  assert.equal(count, 1);
  const restarted = new WindowsAutomation(options);
  present = true;
  await restarted.poll();
  present = false;
  await restarted.poll();
  assert.equal(count, 1);
  elapsed = 31000;
  present = true;
  await restarted.poll();
  present = false;
  await restarted.poll();
  assert.equal(count, 2);
});

test('time rules fire only on eligible dates using the existing scheduler and are not replayed', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mihome-calendar-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let now = new Date(2026, 11, 4, 7, 59).getTime(),
    count = 0;
  const { dailyTasks } = validateSettings({
    dailyTasks: [
      {
        id: 'schedule',
        accountId: 'account',
        homeId: 'home',
        name: 'Scene',
        action: 'operations',
        actions: [scene],
        enabled: true,
        time: '08:00',
        createdAt: now - 60000,
        repeat: { date: '2026-12-04' },
      },
    ],
  });
  assert.throws(() => validateTaskRepeat({ date: '2026-02-31' }));
  assert.equal(taskMatchesDay('weekdays', new Date(now), '2026-12-04'), true);
  assert.equal(taskMatchesDay('weekends', new Date(now), '2026-12-04'), false);
  const scheduler = new DailyTaskScheduler({
    store: new Store(directory),
    tasks: () => dailyTasks!,
    now: () => now,
    execute: async () => {
      count++;
    },
    notify: () => {},
  });
  await scheduler.start(false);
  now += 60000;
  await scheduler.tick();
  await scheduler.tick();
  assert.equal(count, 1);
  scheduler.stop();
  now += 86400000;
  await scheduler.resume(false);
  assert.equal(count, 1);
});

test('tray cameras, budget and automation inputs remain isolated in automatic backups', () => {
  const own = JSON.stringify(['account', 'home']);
  const other = JSON.stringify(['other', 'home']);
  const input = validateSettings({
    ...defaultSettings,
    trayCameraIds: { [own]: ['camera'], [other]: ['other-camera'] },
    energyBudgets: {
      [own]: { amount: 100, threshold: 80 },
      [other]: { amount: 200, threshold: 80 },
    },
    windowsRules: [processRule, { ...processRule, accountId: 'other' }],
  });
  const saved = mergeAccountSettings(defaultSettings, input, 'account', true);
  assert.deepEqual(saved.trayCameraIds, { [own]: ['camera'] });
  assert.deepEqual(saved.energyBudgets, { [own]: { amount: 100, threshold: 80 } });
  assert.equal(saved.windowsRules?.length, 1);
});

test('period estimates distinguish missing days from zero and use equal elapsed days', () => {
  const now = new Date(2026, 3, 9, 10).getTime();
  const fixture = demoSnapshot().devices[0];
  const points = Array.from({ length: 8 }, (_, i) => ({
    at: new Date(2026, 3, i + 1).getTime(),
    did: fixture.did,
    kwh: i === 0 ? 0 : 2,
    source: 'cloud' as const,
  }));
  const data = energyPeriods(energyDashboard([fixture], points, 1, now), now, 1);
  assert.equal(data.comparisonDays, 8);
  assert.equal(data.thisMonth.kwh, 14);
  assert.equal(data.previousMonth.kwh, null);
  assert.equal(data.yearToDate.partial, true);
  assert.equal(data.forecastCost, 52.5);
  const missing = energyPeriods(energyDashboard([fixture], points.slice(1), 1, now), now, 1);
  assert.equal(missing.thisMonth.partial, true);
  assert.equal(missing.forecastKwh, null);
});

test('desktop recovery clamps disconnected displays and retains valid negative coordinates', () => {
  const work = { x: 0, y: 0, width: 1280, height: 710 };
  assert.deepEqual(desktopWindowBounds({ x: -2000, y: 0, width: 1150, height: 900 }, work), {
    x: 65,
    y: 0,
    width: 1150,
    height: 710,
  });
  const left = { x: -1920, y: 0, width: 1920, height: 1040 };
  assert.deepEqual(desktopWindowBounds({ x: -1700, y: 30, width: 1150, height: 900 }, left), {
    x: -1700,
    y: 30,
    width: 1150,
    height: 900,
  });
});
