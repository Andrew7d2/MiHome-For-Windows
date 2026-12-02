import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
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

test('automatic backups overwrite the oldest slot, skip identical saves and fall back from a corrupt file', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mihome-backups-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
  const backups = new AutomaticSettingsBackups(directory);
  const id = '12345678',
    accountDirectory = path.join(directory, id);
  for (let index = 1; index <= 7; index++)
    await backups.save(id, { ...defaultSettings, refreshSeconds: 100 + index });
  await backups.save(id, { ...defaultSettings, refreshSeconds: 107 });

  const names = await readdir(accountDirectory);
  assert.equal(names.length, 5);
  const documents = await Promise.all(
    names.map(async (name) => ({
      name,
      backup: JSON.parse(await readFile(path.join(accountDirectory, name), 'utf8')),
    })),
  );
  assert.deepEqual(documents.map(({ backup }) => backup.revision).sort(), [3, 4, 5, 6, 7]);
  assert.ok(documents.every(({ backup }) => settingsBackupAccount(backup) === id));
  assert.equal((await backups.load(id))?.refreshSeconds, 107);
  const file = path.join(
    accountDirectory,
    documents.find(({ backup }) => backup.revision === 7)!.name,
  );
  await writeFile(file, '{"broken":');
  assert.equal((await backups.load(id))?.refreshSeconds, 106);
  await backups.save(id, { ...defaultSettings, refreshSeconds: 108 });
  assert.equal((await backups.load(id))?.refreshSeconds, 108);
  assert.equal((await readdir(accountDirectory)).length, 5);
  assert.equal(await backups.load('other'), undefined);
  for (const unsafe of ['../other', 'a/b', 'COM1', 'CON', 'name:stream', '__proto__'])
    await assert.rejects(backups.save(unsafe, defaultSettings), /账号标识无效/);
});
