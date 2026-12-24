import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import '/src/styles.css';import '/src/components/energy.css';import '/src/scene-cards.css';import '/src/theme.css';
import {useSession} from '/src/hooks/useHomeData.ts';import {useHomeActions} from '/src/hooks/useHomeActions.ts';
import {ConfirmationDialog} from '/src/components/Dialogs.tsx';import {EnergyPeriods} from '/src/components/EnergyPeriods.tsx';
import {AutomationSettings} from '/src/components/AutomationSettings.tsx';
const pending = new Map(); let confirmed=0;
function Harness(){
 const session=useSession(); const actions=useHomeActions(session); const snapshot=session.snapshot;
 const start=(id,label)=>session.perform(label,()=>new Promise((resolve,reject)=>pending.set(id,{resolve,reject})));
 const save=async(settings)=>session.setSnapshot({...snapshot,settings});
 Object.assign(window,{quality:{busy:session.busy,get confirmed(){return confirmed;},start,finish:(id,fail)=>{const p=pending.get(id);if(fail)p.reject(new Error('fixture failure'));else p.resolve();},open:()=>actions.setConfirm({title:'测试确认',body:'模拟',action:async()=>{confirmed++;}}),execute:actions.executeConfirmation,change:(patch)=>session.setSnapshot({...snapshot,...patch}),snapshot}});
 if(!snapshot)return null;
 return React.createElement(React.Fragment,null,
 React.createElement('div',{id:'busy'},session.busy),
 React.createElement(EnergyPeriods,{key:snapshot.homeId,scope:'fixture',settings:snapshot.settings,devices:snapshot.devices,daily:[],history:[],save}),
 React.createElement(AutomationSettings,{snapshot,settings:snapshot.settings,busy:false,save,clock:false}),
 React.createElement(ConfirmationDialog,{confirm:actions.confirm,error:actions.confirmationError,busy:session.busy,onClose:()=>actions.setConfirm(null),onConfirm:actions.executeConfirmation}));
}
createRoot(document.getElementById('root')).render(React.createElement(Harness));`;
const server = await createServer({
  server: { host: '127.0.0.1', port: 0 },
  plugins: [
    {
      name: 'quality-2311',
      configureServer(server) {
        server.middlewares.use('/quality-2311.html', async (_request, response) => {
          response.setHeader('Content-Type', 'text/html');
          response.end(
            await server.transformIndexHtml(
              '/quality-2311.html',
              '<div id="root"></div><script type="module">import "virtual:quality-2311";</script>',
            ),
          );
        });
      },
      resolveId(id) {
        if (id === 'virtual:quality-2311') return '\0' + id;
      },
      load(id) {
        if (id === '\0virtual:quality-2311') return fixture;
      },
    },
  ],
});
await server.listen();
let browser;
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  for (const [width, scale] of [
    [640, 1],
    [1024, 1.25],
    [1280, 1.5],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      deviceScaleFactor: scale,
    });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(server.resolvedUrls.local[0] + 'quality-2311.html?demo=1');
    await page.locator('.energy-period-stat').first().waitFor();
    await page.evaluate(() =>
      window.quality.change({ mode: 'live', account: { id: 'fixture', name: 'Fixture' } }),
    );
    await page.locator('.automation-enabled-row').waitFor();
    const layout = await page.evaluate(() => {
      const label = document.querySelector('.automation-enabled-row');
      const input = label.querySelector('input').getBoundingClientRect(),
        text = label.querySelector('span').getBoundingClientRect();
      const budget = document.querySelector('.energy-budget-editor');
      return {
        aligned:
          Math.abs(input.top + input.height / 2 - text.top - text.height / 2) < 3 &&
          text.left >= input.right &&
          text.left - input.right < 25,
        budgetFits: budget.scrollWidth <= budget.clientWidth + 1,
      };
    });
    assert.deepEqual(layout, { aligned: true, budgetFits: true });
    await page.getByLabel('月度预算（元）').fill('200');
    await page.getByLabel('提醒阈值（%）').fill('75');
    await page.getByRole('button', { name: '保存预算' }).click();
    await page.waitForFunction(
      () => window.quality.snapshot.settings.energyBudgets.fixture.threshold === 75,
    );
    await page.locator('.energy-periods-panel summary').first().click();
    assert.equal(await page.locator('.energy-periods-panel details[open]').count(), 1);
    if (process.env.MIHOME_SCREENSHOTS_DIR) {
      await mkdir(process.env.MIHOME_SCREENSHOTS_DIR, { recursive: true });
      await page.locator('.energy-periods-panel').screenshot({
        path: path.join(process.env.MIHOME_SCREENSHOTS_DIR, `budget-${width}-${scale}.png`),
      });
      await page.locator('.automation-enabled-row').screenshot({
        path: path.join(process.env.MIHOME_SCREENSHOTS_DIR, `automation-${width}-${scale}.png`),
      });
    }
    await page.evaluate(() => {
      void window.quality.start('one', 'refresh');
      void window.quality.start('two', 'settings');
    });
    await page.waitForFunction(() => window.quality.busy === 'settings');
    await page.evaluate(() => window.quality.finish('two', true));
    await page.waitForFunction(() => window.quality.busy === 'refresh');
    await page.evaluate(() => window.quality.finish('one', false));
    await page.waitForFunction(() => window.quality.busy === '');
    await page.evaluate(() => window.quality.open());
    await page.getByRole('dialog').waitFor();
    await page.evaluate(() => {
      window.oldConfirm = window.quality.execute;
      window.quality.change({ homeId: 'other', scopeGeneration: 1 });
    });
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    await page.evaluate(() => window.oldConfirm());
    assert.equal(await page.evaluate(() => window.quality.confirmed), 0);
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log(
    JSON.stringify({
      budgetLayout: true,
      automationAlignment: true,
      concurrentBusy: true,
      staleConfirmationRejected: true,
      simulatedDpi: [100, 125, 150],
    }),
  );
} finally {
  await browser?.close();
  await server.close();
}
