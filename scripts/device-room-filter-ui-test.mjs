import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const html = `<!doctype html><html><body><div id="root"></div><script type="module">
import React from 'react';
import { createRoot } from 'react-dom/client';
import { demoSnapshot } from '/shared/demo.ts';
import { bridge } from '/src/bridge.ts';
import App from '/src/App.tsx';
import { PageContent } from '/src/pages/PageContent.tsx';
const snapshot = demoSnapshot();
snapshot.devices = snapshot.devices.slice(0, 2);
snapshot.devices[0].roomName = '';
snapshot.devices[0].name = '未分配测试设备';
snapshot.devices[1].roomName = '客厅';
snapshot.devices[1].name = '客厅测试设备';
Object.assign(bridge, {
  bootstrap: async () => structuredClone(snapshot),
  getDevice: async did => structuredClone(snapshot.devices.find(device => device.did === did)),
});
createRoot(document.getElementById('root')).render(React.createElement(App,{ MainPages: PageContent }));
</script></body></html>`;
const server = await createServer({
  server: { port: 0, host: '127.0.0.1' },
  plugins: [
    {
      name: 'device-room-filter-test',
      configureServer(vite) {
        vite.middlewares.use('/__room_filter_test', async (request, response, next) => {
          try {
            response.setHeader('Content-Type', 'text/html');
            response.end(await vite.transformIndexHtml(request.originalUrl, html));
          } catch (error) {
            next(error);
          }
        });
      },
    },
  ],
});
await server.listen();
let browser;
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${server.resolvedUrls.local[0]}__room_filter_test`);
  await page.locator('.sidebar .nav-item').filter({ hasText: /^设备/ }).click();
  const cards = page.locator('.devices-grid .device-card h3');
  assert.equal(await cards.count(), 2);
  await page.getByRole('combobox', { name: '按房间筛选' }).click();
  await page.getByRole('option', { name: '未分配房间', exact: true }).click();
  assert.deepEqual(await cards.allTextContents(), ['未分配测试设备']);
  await page.getByRole('combobox', { name: '按房间筛选' }).click();
  await page.getByRole('option', { name: '客厅', exact: true }).click();
  assert.deepEqual(await cards.allTextContents(), ['客厅测试设备']);
  await page.getByRole('combobox', { name: '按房间筛选' }).click();
  await page.getByRole('option', { name: '全部房间', exact: true }).click();
  assert.equal(await cards.count(), 2);
  await page.locator('.sidebar .nav-item').filter({ hasText: /^房间/ }).click();
  await page
    .locator('.room-card')
    .filter({ hasText: '未分配房间' })
    .locator('button')
    .first()
    .click();
  await page.locator('.drawer-device-row').filter({ hasText: '未分配测试设备' }).click();
  await page.getByRole('complementary', { name: '设备控制详情' }).waitFor();
  assert.equal(await page.getByRole('button', { name: '房间设备', exact: true }).count(), 1);
  await page.getByRole('button', { name: '房间设备', exact: true }).click();
  await page.getByRole('complementary', { name: '房间概览详情' }).waitFor();
  assert.equal(await page.locator('.drawer-header h2').innerText(), '未分配房间');
  assert.deepEqual(await page.locator('.drawer-device-row b').allTextContents(), [
    '未分配测试设备',
  ]);
  assert.deepEqual(errors, []);
  console.log(
    'Device room UI passed: unassigned/named/all filters and unassigned room back navigation.',
  );
} finally {
  await browser?.close();
  await server.close();
}
