import test from 'node:test';
import assert from 'node:assert/strict';
import { allowIpcSource, allowWindowPermission } from '../electron/window-permissions';

test('IPC accepts only the owned frame for each independent entry', () => {
  const app = 'file:///D:/MiHome/dist/index.html';
  const tray = 'file:///D:/MiHome/dist/tray.html';
  assert.equal(allowIpcSource(app, app, true, true), true);
  assert.equal(allowIpcSource(tray, tray, true, true), true);
  assert.equal(allowIpcSource(app, tray, true, true), false);
  for (const url of [
    '',
    'not a URL',
    'https://evil.example',
    'file:///D:/other.html',
    'file://remote/D:/MiHome/dist/index.html',
    app + '?other=1',
    app + '?tray=1',
    tray,
    app + '?tray=1&other=1',
    app + '#frame',
  ])
    assert.equal(allowIpcSource(url, app, true, true), false, url);
  assert.equal(allowIpcSource(app, app, false, true), false);
  assert.equal(allowIpcSource(app, app, true, false), false);
});

test('fullscreen is allowed only for an owned app main frame', () => {
  const app = 'file:///D:/MiHome/dist/index.html';
  assert.equal(allowWindowPermission('fullscreen', app, app, true, true), true);
  const tray = 'file:///D:/MiHome/dist/tray.html';
  assert.equal(allowWindowPermission('fullscreen', tray, tray, true, true), true);
  assert.equal(allowWindowPermission('fullscreen', tray, app, true, true), false);
  for (const permission of ['media', 'notifications', 'geolocation', 'clipboard-read'])
    assert.equal(allowWindowPermission(permission, app, app, true, true), false);
  assert.equal(allowWindowPermission('fullscreen', 'https://evil.example', app, true, true), false);
  assert.equal(allowWindowPermission('fullscreen', app, app, false, true), false);
  assert.equal(allowWindowPermission('fullscreen', app, app, true, false), false);
  assert.equal(
    allowWindowPermission('fullscreen', 'file:///D:/other.html', app, true, true),
    false,
  );
});
