import assert from 'node:assert/strict';
import test from 'node:test';
import { validateSettings, recoverSettings } from '../electron/validation';
import { mergeSettingsDraft, settingsEqual } from '../shared/settings-draft';
import { captureSettings, selectSettings } from '../shared/scoped-settings';

test('camera home return defaults on and preserves either choice through settings and backup', () => {
  assert.equal(validateSettings({}).returnHomeAfterCamera, true);
  for (const enabled of [true, false]) {
    const saved = validateSettings({ returnHomeAfterCamera: enabled });
    const restored = recoverSettings(JSON.parse(JSON.stringify(saved)));
    assert.equal(restored.settings.returnHomeAfterCamera, enabled);
    assert.deepEqual(restored.warnings, []);
    assert.equal(selectSettings(saved, 'account-b', 'home-b').returnHomeAfterCamera, enabled);
  }
  for (const invalid of [0, 1, 'false', null, [], {}])
    assert.throws(() => validateSettings({ returnHomeAfterCamera: invalid }));
  const recovered = recoverSettings({ returnHomeAfterCamera: 'false', zoom: 1.25 });
  assert.equal(recovered.settings.returnHomeAfterCamera, true);
  assert.equal(recovered.settings.zoom, 1.25);
  assert.equal(recovered.warnings.length, 1);
});

test('camera home return draft survives remote changes and becomes clean after save', () => {
  const base = validateSettings({});
  const local = { ...base, returnHomeAfterCamera: false };
  const remote = { ...base, refreshSeconds: 180 };
  const merged = mergeSettingsDraft(base, local, remote);
  assert.equal(merged.settings.returnHomeAfterCamera, false);
  assert.equal(merged.settings.refreshSeconds, 180);
  const saved = captureSettings(validateSettings(merged.settings), 'account', 'home');
  assert.ok(settingsEqual(mergeSettingsDraft(base, merged.settings, saved).settings, saved));
});
