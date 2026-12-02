import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { demoSnapshot } from '../shared/demo';

test('sidebar uses saved page order, retains hidden-page positions, and keeps settings visible last', async () => {
  const require = createRequire(import.meta.url);
  const imageLoader = require.extensions['.png'];
  require.extensions['.png'] = (module, filename) => {
    module.exports = filename;
  };
  const { Sidebar } = await import('../src/components/AppShell');
  if (imageLoader) require.extensions['.png'] = imageLoader;
  else delete require.extensions['.png'];
  const snapshot = demoSnapshot();
  snapshot.settings = {
    ...snapshot.settings,
    pageOrder: ['dashboard', 'settings', 'energy', 'security', 'home', 'energy', 'missing'],
    hiddenPages: ['security', 'settings'],
  };
  const render = () =>
    renderToStaticMarkup(
      createElement(Sidebar, {
        snapshot,
        page: 'settings',
        busy: '',
        now: 0,
        modeLabel: '演示',
        connected: false,
        setPage: () => {},
        setQuery: () => {},
        startLogin: async () => {},
        onSelectHome: () => {},
        unreadCount: 0,
        onWeather: () => {},
      }),
    );
  const labels = (html: string) =>
    [...html.matchAll(/class="nav-item [^"]*"[\s\S]*?<span>([^<]+)<\/span>/g)].map(
      (match) => match[1],
    );
  assert.deepEqual(labels(render()), [
    '电量',
    '首页',
    '房间',
    '设备',
    '扫地机',
    '智能',
    '环境',
    '耗材',
    '设置',
  ]);
  snapshot.settings.hiddenPages = [];
  assert.deepEqual(labels(render()), [
    '电量',
    '安防',
    '首页',
    '房间',
    '设备',
    '扫地机',
    '智能',
    '环境',
    '耗材',
    '设置',
  ]);
});
