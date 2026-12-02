import { createSettingsBackup, parseSettingsBackup } from '../electron/settings-backup';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { validateSettings, recoverSettings } from '../electron/validation';
import { Store } from '../electron/store';
import { mergeSettingsDraft, settingsEqual } from '../shared/settings-draft';
import { captureSettings, selectSettings } from '../shared/scoped-settings';

const scope = '["owner","home"]';
const task = {
  id: 'task-1',
  accountId: 'owner',
  homeId: 'home',
  did: 'lamp-1',
  model: 'yeelink.light.demo',
  siid: 2,
  piid: 1,
  time: '08:30',
  action: 'on' as const,
  enabled: true,
  createdAt: 1_793_030_400_000,
};

test('daily tasks and tray speaker preferences have compatible defaults and survive disk/backup recovery', async () => {
  const defaults = validateSettings({});
  assert.deepEqual(defaults.dailyTasks, []);
  assert.deepEqual(defaults.traySpeakerTargets, {});
  const input = { dailyTasks: [task], traySpeakerTargets: { [scope]: 'speaker-2' } };
  const settings = validateSettings(input);
  assert.deepEqual(settings.dailyTasks, [task]);
  assert.deepEqual(settings.traySpeakerTargets, input.traySpeakerTargets);
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mihome-2205-settings-'));
  const store = new Store(directory);
  await store.save('settings.json', settings);
  const reopened = await new Store(directory).read('settings.json', {});
  const restored = recoverSettings(JSON.parse(JSON.stringify(reopened)));
  assert.deepEqual(restored.warnings, []);
  assert.ok(settingsEqual(restored.settings, settings));
});

test('deleting the last daily task remains empty after saving and reopening storage', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mihome-daily-delete-'));
  const store = new Store(directory);
  const original = validateSettings({ dailyTasks: [task] });
  await store.save('settings.json', original);
  const deleted = validateSettings({ ...original, dailyTasks: [] });
  await store.save('settings.json', deleted);
  const reopened = recoverSettings(await new Store(directory).read('settings.json', {}));
  assert.deepEqual(reopened.warnings, []);
  assert.deepEqual(reopened.settings.dailyTasks, []);
});

test('invalid task or speaker preferences recover independently without discarding valid settings', () => {
  for (const invalid of [
    null,
    {},
    '08:30',
    [{ ...task, time: '24:00' }],
    [{ ...task, action: 'toggle' }],
  ])
    assert.throws(() => validateSettings({ dailyTasks: invalid }));
  for (const invalid of [null, [], { [scope]: 1 }, { [scope]: 'speaker\n2' }])
    assert.throws(() => validateSettings({ traySpeakerTargets: invalid }));
  const recovered = recoverSettings({
    dailyTasks: [{ ...task, time: '08:99' }],
    traySpeakerTargets: { [scope]: 'speaker-2' },
    zoom: 1.25,
  });
  assert.deepEqual(recovered.settings.dailyTasks, []);
  assert.deepEqual(recovered.settings.traySpeakerTargets, { [scope]: 'speaker-2' });
  assert.equal(recovered.settings.zoom, 1.25);
  assert.equal(recovered.warnings.length, 1);
});

test('new preferences merge with independent settings and keep their explicit account/home scope', () => {
  const base = validateSettings({});
  const local = { ...base, dailyTasks: [task], traySpeakerTargets: { [scope]: 'speaker-2' } };
  const remote = { ...base, refreshSeconds: 180 };
  const merged = mergeSettingsDraft(base, local, remote);
  assert.deepEqual(merged.conflicts, []);
  assert.deepEqual(merged.settings.dailyTasks, [task]);
  assert.equal(merged.settings.traySpeakerTargets?.[scope], 'speaker-2');
  assert.equal(merged.settings.refreshSeconds, 180);
  const scoped = selectSettings(
    captureSettings(validateSettings(merged.settings), 'owner', 'home'),
    'other',
    'home',
  );
  assert.deepEqual(scoped.dailyTasks, [task]);
  assert.equal(scoped.traySpeakerTargets?.[scope], 'speaker-2');
  assert.equal(scoped.traySpeakerTargets?.['["other","home"]'], undefined);
});

test('global daily task switch defaults on and preserves task flags through validation and backup', () => {
  assert.equal(validateSettings({}).dailyTasksEnabled, true);
  const original = validateSettings({
    dailyTasksEnabled: false,
    dailyTasks: [task, { ...task, id: 'disabled', enabled: false }],
  });
  assert.equal(original.dailyTasksEnabled, false);
  assert.deepEqual(recoverSettings(original).settings, original);
  assert.deepEqual(parseSettingsBackup(createSettingsBackup(original)), original);
  for (const invalid of [null, 0, 'false'])
    assert.throws(() => validateSettings({ dailyTasksEnabled: invalid }));
  const recovered = recoverSettings({ ...original, dailyTasksEnabled: 'false' });
  assert.equal(recovered.warnings.length, 1);
  assert.deepEqual(recovered.settings.dailyTasks, original.dailyTasks);
});
