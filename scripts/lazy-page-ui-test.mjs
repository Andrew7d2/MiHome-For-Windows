import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const server = await createServer({ server: { port: 0, host: '127.0.0.1' } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage();
  const address = server.resolvedUrls.local[0];
  const go = (name) =>
    page
      .locator('.sidebar .nav-item')
      .filter({ hasText: new RegExp('^' + name + '$') })
      .click();
  const settingsModule = '**/src/components/SettingsPage.tsx*';
  await page.route(settingsModule, (route) => route.abort());
  await page.goto(address + '?demo=1');
  await page.getByRole('heading', { level: 1, name: '家庭概览' }).waitFor();
  await go('设置');
  await page.getByText('暂时无法加载此页面。', { exact: true }).waitFor();
  await go('首页');
  await page.locator('.hero-card').waitFor();

  await page.unroute(settingsModule);
  await page.reload();
  await go('设置');
  await page.getByRole('searchbox', { name: '搜索设置' }).waitFor();
  const tray = await browser.newPage();
  const requested = [];
  tray.on('request', (request) => requested.push(new URL(request.url()).pathname));
  await tray.goto(new URL('tray.html?demo=1', address).href);
  await tray.getByRole('heading', { level: 1, name: '托盘快捷面板' }).waitFor();
  assert.ok(requested.includes('/src/tray.tsx'));
  assert.ok(
    !requested.some((name) =>
      /\/(?:main\.tsx|PageContent\.tsx|SettingsPage\.tsx|EnergyPage\.tsx)$/.test(name),
    ),
  );
  console.log(JSON.stringify({ lazyFailureRecovered: true, trayUsesIndependentEntry: true }));
} finally {
  await browser?.close();
  await server.close();
}
