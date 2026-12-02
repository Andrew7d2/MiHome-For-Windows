import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const html = `<!doctype html><html><body><div id="root"></div><script type="module">
import React from 'react';
import { createRoot } from 'react-dom/client';
import { PropertyEditor } from '/src/components/PropertyEditor.tsx';
import { DeviceControls } from '/src/components/DeviceControls.tsx';
import { demoSnapshot } from '/shared/demo.ts';
const root = createRoot(document.getElementById('root'));
const fixture = window.fixture = {
  writes: [], outcome: 'success',
  properties: [
    {key:'2.1',siid:2,piid:1,name:'custom-text',description:'文字设置',format:'string',access:['read','write'],value:'original',status:'ok',updatedAt:1},
    {key:'2.2',siid:2,piid:2,name:'custom-number',description:'数字设置',format:'uint8',access:['read','write'],range:[0,100,1],value:10,status:'ok',updatedAt:1},
  ],
  patch(index, patch) { Object.assign(this.properties[index], patch); render(); },
  showDevice(did, value) {
    const device = demoSnapshot().devices.find(device => device.kind === 'light');
    device.did = did;
    device.properties = device.properties.filter(property => property.name === 'brightness')
      .map(property => ({...property, value, range:[1,100,1], updatedAt:Date.now()}));
    root.render(React.createElement(DeviceControls, {
      device, loading:false, busy:false, mode:'demo', controlOrder:[],
      onRefresh:()=>{}, onControlOrder:()=>{}, onAction:()=>{}, onWasher:()=>{}, onVoice:async()=>true,
      onWrite:async()=>{fixture.writes.push('device write');return true;},
    }));
  },
};
function render() {
  root.render(React.createElement('main', {}, fixture.properties.map((property, index) =>
    React.createElement('section', {key:index}, React.createElement(PropertyEditor, {
      property:{...property}, disabled:false, onSave:async value => {
        fixture.writes.push({index,value});
        if(fixture.outcome === 'throw') throw new Error('write failed');
        return fixture.outcome !== 'failure';
      }
    }))
  )));
}
render();
</script></body></html>`;
const server = await createServer({
  server: { port: 0, host: '127.0.0.1' },
  plugins: [
    {
      name: 'property-editor-test',
      configureServer(vite) {
        vite.middlewares.use('/__property_editor_test', async (request, response, next) => {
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
  await page.goto(`${server.resolvedUrls.local[0]}__property_editor_test`);
  const fields = page.locator('section');
  const poll = async (index, patch) => {
    await page.evaluate(({ index, patch }) => window.fixture.patch(index, patch), { index, patch });
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
  };
  for (const [index, draft, remote, saved] of [
    [0, 'draft text', 'polled text', 'draft text'],
    [1, '42', 20, 42],
  ]) {
    const field = fields.nth(index);
    await field.locator('input').fill(draft);
    await poll(index, { value: remote, updatedAt: 2 });
    assert.equal(
      await field.locator('input').inputValue(),
      draft,
      'Polling must preserve an unsaved input',
    );
    await field.getByRole('button', { name: '设置', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.fixture.writes.at(-1)), {
      index,
      value: saved,
    });
    await poll(index, { value: remote, updatedAt: 3 });
    assert.equal(
      await field.locator('input').inputValue(),
      String(remote),
      'Polling resumes after save',
    );
  }
  for (const outcome of ['failure', 'throw']) {
    await page.evaluate((outcome) => {
      window.fixture.outcome = outcome;
    }, outcome);
    await fields.nth(0).locator('input').fill('failed draft');
    await fields.nth(0).getByRole('button', { name: '设置', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('input').value === 'polled text');
    await poll(0, { value: outcome, updatedAt: 4 });
    assert.equal(await fields.nth(0).locator('input').inputValue(), outcome);
    await poll(0, { value: 'polled text', updatedAt: 5 });
  }
  await fields.nth(0).locator('input').fill('old property draft');
  await poll(0, { key: '3.1', value: 'replacement', updatedAt: 6 });
  assert.equal(await fields.nth(0).locator('input').inputValue(), 'replacement');
  await page.evaluate(() => window.fixture.showDevice('first-device', 10));
  const brightness = page.getByRole('slider', { name: '亮度', exact: true });
  await brightness.fill('42');
  await page.evaluate(() => window.fixture.showDevice('second-device', 19));
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  assert.equal(
    await brightness.inputValue(),
    '19',
    'Switching devices must discard the previous device draft',
  );
  assert.equal(await page.evaluate(() => window.fixture.writes.includes('device write')), false);
  assert.deepEqual(errors, []);
  console.log(
    'Property editor UI passed: text/numeric drafts survive polling; save, failure and key changes resume readback.',
  );
} finally {
  await browser?.close();
  await server.close();
}
