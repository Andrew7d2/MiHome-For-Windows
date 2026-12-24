import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  AutomaticSettingsBackups,
  settingsBackupAccount,
} from '../electron/automatic-settings-backups';
import { createSettingsBackup, parseSettingsBackup } from '../electron/settings-backup';
import { defaultSettings } from '../shared/demo';

test('versioned settings backups round-trip isolated household preferences without credentials', () => {
  const settings = {
    ...defaultSettings,
    theme: 'dark' as const,
    scopedPreferences: {
      accounts: { owner: { defaultHomeId: 'home-a' } },
      homes: {
        '["owner","home-a"]': { electricityPrice: 1.5, favoriteIds: ['lamp-a'] },
        '["owner","home-b"]': { electricityPrice: 0.5, favoriteIds: ['lamp-b'] },
      },
    },
  };
  const document = createSettingsBackup({
    ...settings,
    serviceToken: 'private',
  } as typeof settings);
  assert.equal(document.format, 'MiHome-Windows-settings');
  assert.equal(document.version, 2);
  assert.ok(!JSON.stringify(document).includes('private'));
  const restored = parseSettingsBackup(JSON.parse(JSON.stringify(document)));
  assert.equal(restored.theme, 'dark');
  assert.deepEqual(restored.scopedPreferences?.homes, {
    '["owner","home-a"]': {
      electricityPrice: 1.5,
      electricityTariff: undefined,
      favoriteIds: ['lamp-a'],
    },
    '["owner","home-b"]': {
      electricityPrice: 0.5,
      electricityTariff: undefined,
      favoriteIds: ['lamp-b'],
    },
  });
  assert.deepEqual(restored.scopedPreferences?.accounts, settings.scopedPreferences.accounts);
});

test('version-one settings envelopes migrate by schema without a brand alias list', () => {
  const restored = parseSettingsBackup({
    format: 'Desktop-client-settings-v1',
    settings: { ...defaultSettings, refreshSeconds: 90 },
  });
  assert.equal(restored.refreshSeconds, 90);
});

test('early version-one backups receive defaults for optional interface settings', () => {
  const restored = parseSettingsBackup({
    format: 'Desktop-client-settings-v1',
    settings: {
      region: 'cn',
      refreshSeconds: 300,
      electricityPrice: 0.6,
      zoom: 1,
      favoriteIds: ['lamp'],
    },
  });
  assert.equal(restored.theme, 'system');
  assert.equal(restored.silentStart, false);
  assert.deepEqual(restored.favoriteIds, ['lamp']);
});

test('malformed, future, empty and invalid settings documents cannot become a backup', () => {
  for (const value of [
    null,
    [],
    {},
    { format: 'MiHome-Windows-settings', version: 3, settings: defaultSettings },
    { format: 'MiHome-Windows-settings', version: 2, settings: {} },
    { format: 'foreign-file', settings: defaultSettings },
    { format: 'Desktop-client-settings-v1', settings: { ...defaultSettings, zoom: 100 } },
    { format: 'Desktop-client-settings-v1', settings: null },
    { format: 'Desktop-client-settings-v1', settings: [] },
    { format: 'Desktop-client-settings-v1', settings: { theme: 'dark' } },
    { format: 'x'.repeat(200) + '-settings-v1', settings: defaultSettings },
  ])
    assert.throws(() => parseSettingsBackup(value));
});

test('automatic backups serialize same-minute writes, retain nine recent plus the last older backup and protect foreign files', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mihome-backups-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
  let now = new Date(2026, 11, 22, 13, 40).getTime();
  const backups = new AutomaticSettingsBackups(directory, undefined, () => now);
  const id = '12345678';
  const foreign = '备份-2026-12-23-13：40.json';
  await writeFile(
    path.join(directory, foreign),
    JSON.stringify(createSettingsBackup(defaultSettings)),
  );
  for (let index = 1; index <= 3; index++)
    await backups.save(id, { ...defaultSettings, refreshSeconds: 100 + index });
  now = new Date(2026, 11, 23, 13, 40).getTime();
  await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      backups.save(id, { ...defaultSettings, refreshSeconds: 104 + i }),
    ),
  );
  await backups.save(id, { ...defaultSettings, refreshSeconds: 115 });
  const names = (await readdir(directory)).filter((name) => name !== foreign);
  assert.equal(names.length, 10);
  assert.ok(names.every((name) => /^备份-2026-12-(22|23)-13：40(?:-\d+)?\.json$/.test(name)));
  const documents = await Promise.all(
    names.map(async (name) => ({
      name,
      backup: JSON.parse(await readFile(path.join(directory, name), 'utf8')),
    })),
  );
  assert.deepEqual(
    documents.map(({ backup }) => backup.revision).sort((a, b) => a - b),
    [3, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  );
  assert.ok(documents.every(({ backup }) => settingsBackupAccount(backup) === id));
  assert.equal((await backups.load(id))?.refreshSeconds, 115);
  assert.deepEqual(
    parseSettingsBackup(JSON.parse(await readFile(path.join(directory, foreign), 'utf8'))),
    parseSettingsBackup(createSettingsBackup(defaultSettings)),
  );
  const file = path.join(directory, documents.find(({ backup }) => backup.revision === 15)!.name);
  await writeFile(file, '{"broken":');
  assert.equal((await backups.load(id))?.refreshSeconds, 114);
  await backups.save(id, { ...defaultSettings, refreshSeconds: 116 });
  assert.equal((await backups.load(id))?.refreshSeconds, 116);
  assert.equal(await readFile(file, 'utf8'), '{"broken":');
  assert.equal(await backups.load('other'), undefined);
  for (const unsafe of ['../other', 'a/b', 'COM1', 'CON', 'name:stream', '__proto__'])
    await assert.rejects(backups.save(unsafe, defaultSettings), /账号标识无效/);
});

test('legacy account slots remain available for recovery and are never removed by rotation', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'mihome-old-backups-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const legacy = path.join(root, 'settings-backups');
  await mkdir(path.join(legacy, 'owner'), { recursive: true });
  const file = path.join(legacy, 'owner', 'settings-5.json');
  const bytes = JSON.stringify({
    ...createSettingsBackup({ ...defaultSettings, refreshSeconds: 120 }),
    accountId: 'owner',
    revision: 5,
  });
  await writeFile(file, bytes);
  const backups = new AutomaticSettingsBackups(path.join(root, 'Backup'), legacy);
  assert.equal((await backups.load('owner'))?.refreshSeconds, 120);
  await backups.save('owner', { ...defaultSettings, refreshSeconds: 121 });
  assert.equal((await backups.load('owner'))?.refreshSeconds, 121);
  assert.equal(await readFile(file, 'utf8'), bytes);
});
