import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const html = `<!doctype html><html><body><div id="root"></div><script type="module">
import React from 'react';
import { createRoot } from 'react-dom/client';
import '/src/components/device-history.css';
window.historyRequests = [];
window.mihome = { deviceHistory(did,days) { return new Promise((resolve,reject) => window.historyRequests.push({did,days,resolve,reject})); } };
const { DeviceHistory } = await import('/src/components/DeviceHistory.tsx');
const device = {did:'fixture-door',name:'门磁',model:'fixture.magnet.one',homeId:'home-a',kind:'sensor',online:false,roomName:'客厅',properties:[],actions:[]};
createRoot(document.getElementById('root')).render(React.createElement(DeviceHistory,{device,mode:'live'}));
</script></body></html>`;
const server = await createServer({
  server: { port: 0, host: '127.0.0.1' },
  plugins: [
    {
      name: 'device-history-test-page',
      configureServer(vite) {
        vite.middlewares.use('/__history_test', async (request, response, next) => {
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
  await page.goto(`${server.resolvedUrls.local[0]}__history_test`);
  await page.getByText('设备记录', { exact: true }).click();
  await page.getByText('正在读取云端记录…', { exact: true }).waitFor();
  await page.getByRole('button', { name: '近7天', exact: true }).click();
  await page.waitForFunction(() => window.historyRequests.length === 2);
  await page.evaluate(() =>
    window.historyRequests[1].resolve({
      status: 'available',
      partial: true,
      records: [
        { id: 'event:2.1:1', at: 1800000000000, label: '双击', detail: '客厅开关', kind: 'event' },
        { id: 'prop:2.1:1', at: 1799999999000, label: '门窗已关闭', detail: '门磁', kind: 'state' },
      ],
    }),
  );
  await page.getByText('双击', { exact: true }).waitFor();
  assert.deepEqual(await page.locator('.device-history-list strong').allTextContents(), [
    '双击',
    '门窗已关闭',
  ]);
  assert.match(await page.locator('.device-history').innerText(), /云端事件/);
  assert.match(await page.locator('.device-history').innerText(), /部分记录/);
  await page.evaluate(() =>
    window.historyRequests[0].resolve({
      status: 'available',
      partial: false,
      records: [{ id: 'old', at: 1700000000000, label: '旧请求结果', detail: '', kind: 'event' }],
    }),
  );
  await page.waitForTimeout(30);
  assert.equal(await page.getByText('旧请求结果', { exact: true }).count(), 0);
  await page.getByRole('button', { name: '近30天', exact: true }).click();
  await page.waitForFunction(() => window.historyRequests.length === 3);
  await page.evaluate(() => window.historyRequests[2].reject(new Error('网络暂不可用')));
  await page.getByRole('alert').waitFor();
  await page.getByRole('button', { name: '刷新记录', exact: true }).click();
  await page.waitForFunction(() => window.historyRequests.length === 4);
  await page.evaluate(() =>
    window.historyRequests[3].resolve({ status: 'available', records: [], partial: false }),
  );
  await page.getByText('所选时段没有可读取的云端记录。', { exact: true }).waitFor();
  console.log(
    'Device history UI passed: offline access, ranges, loading, latest-first/source labels, partial, stale reply, error, retry, empty.',
  );
} finally {
  await browser?.close();
  await server.close();
}
