import test from 'node:test';
import assert from 'node:assert/strict';
import { allowIpcSource, allowWindowPermission } from '../electron/window-permissions';

test('IPC accepts only the owned app main frame and its explicit tray query', () => {
  const app = 'file:///D:/MiHome/dist/index.html';
  for (const url of [app, app + '?tray=1'])
    assert.equal(allowIpcSource(url, app, true, true), true);
  for (const url of [
    '',
    'not a URL',
    'https://evil.example',
    'file:///D:/other.html',
    'file://remote/D:/MiHome/dist/index.html',
    app + '?other=1',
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
  assert.equal(allowWindowPermission('fullscreen', app + '?tray=1', app, true, true), true);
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
