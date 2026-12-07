import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createServer } from 'vite';
const fixture = `
import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
import '/src/styles.css';import '/src/controls.css';import '/src/tray.css';import '/src/scene-cards.css';import '/src/theme.css';import '/src/desktop-layout.css';
import {ScenesPage} from '/src/pages/HouseholdPages.tsx';import {demoSnapshot} from '/shared/demo.ts';
const initial=demoSnapshot();initial.mode='live';initial.account={id:'owner',name:'测试'};initial.homeId='home';initial.homes=[{id:'home',name:'家庭',rooms:[]}];initial.settings.dailyTasks=[];
const persisted=localStorage.getItem('daily-fixture-settings');if(persisted)initial.settings=JSON.parse(persisted);
initial.devices=[{did:'light-1',homeId:'home',name:'客厅灯',roomName:'客厅',model:'fixture.light.v1',kind:'light',online:true,actions:[],specLoaded:true,properties:[{key:'2.1',siid:2,piid:1,name:'on',service:'light',description:'电源',format:'bool',access:['read','write'],status:'ok',value:false}]}];
window.dailyFixture={saved:[],controls:0};
function Harness(){const [snapshot,setSnapshot]=useState(initial);Object.assign(window.dailyFixture,{snapshot,changeAccount:id=>setSnapshot(s=>({...s,account:{id,name:id}}))});return React.createElement(ScenesPage,{snapshot,connected:true,busy:false,onScene:()=>{},onHomeAction:()=>{},onTrayScenes:()=>{},saveDailyTasks:async settings=>{window.dailyFixture.saved.push(structuredClone(settings));localStorage.setItem('daily-fixture-settings',JSON.stringify(settings));setSnapshot(s=>({...s,settings}));},backup:()=>{},restore:()=>{},login:()=>{},logout:()=>{}});}
createRoot(document.getElementById('root')).render(React.createElement(Harness));`;
const server = await createServer({
  server: { host: '127.0.0.1', port: 0, watch: null },
  plugins: [
    {
      name: 'daily-fixture',
      configureServer(server) {
        server.middlewares.use('/daily-fixture.html', async (_request, response) => {
          response.setHeader('Content-Type', 'text/html');
          response.end(
            await server.transformIndexHtml(
              '/daily-fixture.html',
              '<div id="root"></div><script type="module">import "virtual:daily-fixture";</script>',
            ),
          );
        });
      },
      resolveId(id) {
        if (id === 'virtual:daily-fixture') return '\0' + id;
      },
      load(id) {
        if (id === '\0virtual:daily-fixture') return fixture;
      },
    },
  ],
});
await server.listen();
let browser;
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(server.resolvedUrls.local[0] + 'daily-fixture.html');
  const section = page.getByRole('region', { name: '每日任务', exact: true });
  await section.waitFor();
  const beforeScenes = await page.locator('.scene-card h3').allTextContents();
  await page.getByRole('button', { name: '手动排序', exact: true }).click();
  await page.getByRole('button', { name: `下移 ${beforeScenes[0]}`, exact: true }).click();
  assert.equal((await page.locator('.scene-card h3').allTextContents())[1], beforeScenes[0]);
  await page.getByRole('button', { name: '完成排序', exact: true }).click();
  const savedBeforeTasks = await page.evaluate(() => window.dailyFixture.saved.length);
  assert.equal(await section.getByRole('switch', { name: '启用每日任务', exact: true }).count(), 0);
  await section.getByRole('button', { name: '新增每日任务', exact: true }).click();
  await section.getByLabel('每日执行时间', { exact: true }).fill('08:30');
  await section.getByRole('button', { name: '添加每日任务', exact: true }).click();
  assert.equal(await page.evaluate(() => window.dailyFixture.saved.length), savedBeforeTasks);
  await page.getByRole('button', { name: '保存每日任务', exact: true }).click();
  await page.waitForFunction(() => window.dailyFixture.snapshot.settings.dailyTasks.length === 1);
  await section.getByRole('button', { name: '修改', exact: true }).click();
  await section.getByLabel('每日执行时间', { exact: true }).fill('09:45');
  await section.getByRole('button', { name: '确认修改', exact: true }).click();
  await page.getByRole('button', { name: '保存每日任务', exact: true }).click();
  await page.waitForFunction(
    () => window.dailyFixture.snapshot.settings.dailyTasks[0].time === '09:45',
  );
  await page.reload();
  await section.waitFor();
  assert.equal(await section.getByText('每天 09:45 · 打开电源').count(), 1);
  await section.getByRole('button', { name: /删除每日任务/ }).click();
  await page.getByRole('button', { name: '取消修改', exact: true }).click();
  assert.equal(await section.getByRole('checkbox').count(), 1);
  await section.getByRole('button', { name: /删除每日任务/ }).click();
  await page.getByRole('button', { name: '保存每日任务', exact: true }).click();
  await page.waitForFunction(() => window.dailyFixture.snapshot.settings.dailyTasks.length === 0);
  await page.reload();
  await section.waitFor();
  assert.equal(await section.getByRole('checkbox').count(), 0);
  const automation = page.getByRole('region', { name: 'Windows 本地自动化', exact: true });
  assert.equal(
    await automation.getByRole('checkbox', { name: '启用 Windows 本地自动化' }).isChecked(),
    false,
  );
  await automation.getByRole('button', { name: '新增自动化' }).click();
  await automation.getByLabel('规则名称').fill('锁屏时关灯');
  await automation.getByRole('button', { name: '保存规则' }).click();
  await automation.getByText('请填写名称并添加至少一个动作。').waitFor();
  await automation.getByLabel('执行动作').selectOption({ label: '全关灯' });
  await automation.getByRole('button', { name: '添加动作' }).click();
  await automation.getByRole('button', { name: '保存规则' }).click();
  await automation.getByText('锁屏时关灯').waitFor();
  await automation.getByRole('button', { name: '编辑' }).click();
  await automation.getByLabel('规则名称').fill('放弃这次改动');
  await automation.getByRole('button', { name: '取消编辑' }).click();
  await automation.getByText('锁屏时关灯').waitFor();
  const expanded = page.getByRole('region', { name: '扩展定时任务', exact: true });
  await expanded.getByRole('button', { name: '新增扩展定时任务' }).click();
  await expanded.getByLabel('规则名称').fill('周末定时动作');
  await expanded.getByLabel('重复方式').selectOption('weekends');
  await expanded.getByRole('button', { name: '添加动作' }).click();
  await expanded.getByRole('button', { name: '保存规则' }).click();
  await expanded.getByText('周末定时动作').waitFor();
  assert.equal(
    await page.evaluate(() => window.dailyFixture.snapshot.settings.dailyTasks[0].repeat),
    'weekends',
  );
  assert.deepEqual(errors, []);
  console.log('daily tasks explicit save, edit, cancel and deletion passed');
} finally {
  await browser?.close();
  await server.close();
}
