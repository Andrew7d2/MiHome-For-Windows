import test from 'node:test';
import assert from 'node:assert/strict';
import { startupVisibility } from '../electron/startup-visibility';
import { validateSettings } from '../electron/validation';

test('old configurations retain a visible normal startup and silent startup remains independent of auto-start', () => {
  assert.equal(validateSettings({}).silentStart, false);
  for (const autoStart of [true, false]) {
    const settings = validateSettings({ autoStart });
    assert.deepEqual(startupVisibility(settings, []), { main: true, trayPanel: false });
    assert.deepEqual(startupVisibility({ ...settings, silentStart: true }, []), {
      main: false,
      trayPanel: false,
    });
  }
});

test('silent startup and legacy minimized commands also suppress the tray shortcut panel', () => {
  for (const silentStart of [true, false]) {
    const settings = { silentStart };
    assert.deepEqual(startupVisibility(settings, ['--start-minimized', '--tray']), {
      main: false,
      trayPanel: false,
    });
  }
  assert.deepEqual(startupVisibility({ silentStart: true }, ['--tray']), {
    main: false,
    trayPanel: false,
  });
  assert.deepEqual(startupVisibility({ silentStart: false }, ['--tray']), {
    main: true,
    trayPanel: true,
  });
});

test('the silent startup switch round-trips through the validated backup settings and rejects non-booleans', () => {
  const settings = validateSettings({ autoStart: false, silentStart: true });
  assert.equal(validateSettings(JSON.parse(JSON.stringify(settings))).silentStart, true);
  assert.equal(validateSettings({ silentStart: false }).silentStart, false);
  for (const silentStart of ['true', 'false', 1, 0, null, {}, []])
    assert.throws(() => validateSettings({ silentStart }), /设置开关无效/);
});
