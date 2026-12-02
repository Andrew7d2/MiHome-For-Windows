import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { HomeService } from '../electron/service';
import { Store } from '../electron/store';
import { validateSettings, recoverSettings } from '../electron/validation';
import { defaultSettings } from '../shared/demo';
import { captureSettings, selectSettings } from '../shared/scoped-settings';
import { mergeSettingsDraft, settingFieldName, settingsEqual } from '../shared/settings-draft';

const reordered = [
  'energy',
  'home',
  'rooms',
  'devices',
  'vacuum',
  'scenes',
  'security',
  'environment',
  'consumables',
  'settings',
];

test('page ordering discards invalid and duplicate IDs, appends missing pages, and pins settings last', () => {
  const saved = validateSettings({
    pageOrder: ['settings', 'energy', 'energy', 'unknown', 4, 'account', 'messages', 'home'],
  });
  assert.deepEqual(saved.pageOrder, reordered);
  assert.deepEqual(validateSettings({ pageOrder: [] }).pageOrder, [
    'home',
    'rooms',
    'devices',
    'vacuum',
    'scenes',
    'security',
    'environment',
    'energy',
    'consumables',
    'settings',
  ]);
});

test('page ordering survives backup JSON, startup recovery, and account and household switches', () => {
  const saved = captureSettings(validateSettings({ pageOrder: reordered }), 'account-a', 'home-a');
  const backup = JSON.parse(JSON.stringify(saved));
  assert.deepEqual(validateSettings(backup).pageOrder, reordered);
  const recovered = recoverSettings(backup);
  assert.deepEqual(recovered.settings.pageOrder, reordered);
  assert.deepEqual(recovered.warnings, []);
  assert.deepEqual(selectSettings(saved, 'account-b', 'home-b').pageOrder, reordered);
});

test('page ordering rejects malformed containers while recovery preserves unrelated preferences', () => {
  for (const pageOrder of [null, 'energy', {}, Array(2001).fill('home')]) {
    assert.throws(() => validateSettings({ pageOrder }), /页面排序/);
    const result = recoverSettings({ pageOrder, zoom: 1.25 });
    assert.equal(result.settings.zoom, 1.25);
    assert.equal(result.settings.pageOrder, undefined);
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0], /页面排序/);
  }
});

test('a page-order draft saves cleanly and rebases independently of page visibility', () => {
  const base = structuredClone(defaultSettings);
  const draft = { ...base, pageOrder: reordered };
  const saved = validateSettings(draft);
  assert.ok(settingsEqual(mergeSettingsDraft(base, draft, saved).settings, saved));
  const latest = { ...base, hiddenPages: ['energy'] };
  const merged = mergeSettingsDraft(base, draft, latest);
  assert.deepEqual(merged.settings.pageOrder, reordered);
  assert.deepEqual(merged.settings.hiddenPages, ['energy']);
  assert.deepEqual(merged.conflicts, []);
  assert.equal(settingFieldName('pageOrder'), '页面排序');
});

test('saved page ordering persists on disk and loads after service restart', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'mihome-page-order-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const createService = () =>
    new HomeService(
      new Store(directory),
      () => {},
      async () => {},
    );
  const service = createService();
  await service.init();
  await service.saveSettings({ ...service.snapshot.settings, pageOrder: reordered });
  assert.deepEqual(
    JSON.parse(await readFile(path.join(directory, 'settings.json'), 'utf8')).pageOrder,
    reordered,
  );
  const restarted = createService();
  assert.deepEqual((await restarted.init()).settings.pageOrder, reordered);
  await restarted.saveSettings({ ...restarted.snapshot.settings, pageOrder: undefined });
  assert.equal((await createService().init()).settings.pageOrder, undefined);
});
