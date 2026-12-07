import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const screenshots =
  process.env.MIHOME_SCREENSHOTS_DIR ?? path.join(process.cwd(), 'test-results/tray-speaker');
await mkdir(screenshots, { recursive: true });
const fixture = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { bridge } from '/src/bridge.ts';
import { demoSnapshot } from '/shared/demo.ts';
import { demoSpeakerMusic } from '/shared/demo-speaker-music.ts';
import '/src/styles.css';
import '/src/controls.css';
import '/src/dashboard.css';
import '/src/tray.css';
import '/src/layout-refinements.css';
import '/src/shell-polish.css';
import '/src/theme.css';
import '/src/desktop-layout.css';
const current = demoSnapshot();
current.mode = 'live';
current.account = {id:'tray-account-a',name:'测试家庭'};
current.homeId = 'home-a';
current.homes = ['home-a','home-b'].map(id=>({id,name:id,rooms:[]}));
current.settings = {...current.settings,theme:'light',favoriteIds:[],traySpeakerTargets:{},...JSON.parse(localStorage.getItem('tray-speaker-ui-settings') || '{}')};
const original = current.devices.find(d=>d.kind==='speaker');
const speaker = (did,name,roomName,homeId='home-a',online=true)=>({...structuredClone(original),did,name,roomName,homeId,online,
  nowPlaying:{id:did+'-song',title:name+'的歌曲',artist:'测试歌手',stale:false,updatedAt:Date.now()},
  actions:['previous','play','pause','next'].map((name,index)=>({siid:3,aiid:index+1,name,description:name,in:[],out:[]}))});
current.devices = [speaker('speaker-a','客厅音箱','客厅'),speaker('speaker-b','卧室音箱','卧室'),speaker('speaker-offline','书房音箱','书房','home-a',false),speaker('speaker-other','另一家庭音箱','庭院','home-b'),{...speaker('fake-camera','摄像头','走廊'),model:'chuangmi.camera.test'}];
const listeners = new Set();
const emit = ()=> {listeners.forEach(fn=>fn(structuredClone(current)));return structuredClone(current);};
const state = window.fixture = {current,actions:[],writes:[],reads:[],saved:[],music:[],holdMusic:false,pendingMusic:[],
  patch:patch=>{Object.assign(current,patch);emit();},
  target:did=>{const scope=JSON.stringify([current.account.id,current.homeId]);current.settings.traySpeakerTargets={...current.settings.traySpeakerTargets,[scope]:did};localStorage.setItem('tray-speaker-ui-settings',JSON.stringify(current.settings));emit();}};
Object.assign(bridge,{
 bootstrap:async()=>structuredClone(current),onSnapshot:fn=>{listeners.add(fn);return()=>listeners.delete(fn);},refresh:async()=>emit(),
 history:async()=>[],energyHistory:async()=>[],messages:async()=>[],weather:async()=>({status:'unavailable'}),
 getDevice:async did=>{state.reads.push(did);return structuredClone(current.devices.find(d=>d.did===did));},
 saveSettings:async settings=>{state.saved.push(structuredClone(settings));current.settings=structuredClone(settings);localStorage.setItem('tray-speaker-ui-settings',JSON.stringify(settings));return emit();},
 invokeAction:async(did,siid,aiid,input)=>{state.actions.push({did,siid,aiid,input});return structuredClone(current.devices.find(d=>d.did===did));},
 setProperty:async request=>{state.writes.push(request);return structuredClone(current.devices.find(d=>d.did===request.did));},
 speakerMusic:async(did,listId,offset)=>{state.music.push(did);if(state.holdMusic)await new Promise(resolve=>state.pendingMusic.push(resolve));return {...demoSpeakerMusic(listId,offset),tracks:[{id:did+'-song',title:did+'的歌单',artist:'歌手',index:0}]};},
 setTrayExpanded:async()=>{},markMessagesRead:async()=>[],minimize:()=>{},close:()=>{},showMain:()=>{},
});
window.mihome=bridge;
const root=createRoot(document.getElementById('root'));
const {TrayContent}=await import('/src/components/TrayContent.tsx');
if(location.search.includes('spacing-only=1')) {
 if(location.search.includes('speaker-target=')) current.settings.traySpeakerTargets[JSON.stringify([current.account.id,current.homeId])]=new URLSearchParams(location.search).get('speaker-target');
 const {selectTraySpeaker}=await import('/shared/tray-speaker.ts');
 root.render(React.createElement('div',{className:'app-shell tray-mode'},React.createElement('div',{className:'main-shell'},
  React.createElement('header',{className:'topbar'},React.createElement('h1',{},'托盘快捷面板')),
  React.createElement('main',{className:'page-content'},React.createElement(TrayContent,{connected:true,devices:current.devices,speakerSelection:selectTraySpeaker(current,current.settings.traySpeakerTargets),busy:false,
   onWrite:async()=>true,onAction:()=>{},onVoice:async()=>true,onOpenMusic:()=>{},favorites:[],favoriteOrder:[],scenes:[],cards:()=>null,loginCTA:null,runScene:()=>{}})))));
} else {
 const {default:App}=await import('/src/App.tsx');
 const trayMode=new URLSearchParams(location.search).get('tray')==='1';
 if(trayMode) root.render(React.createElement(App,{trayMode:true,TrayPanel:TrayContent}));
 else {
  const {PageContent}=await import('/src/pages/PageContent.tsx');
  root.render(React.createElement(App,{MainPages:PageContent}));
 }
}
`;
const server = await createServer({
  server: { port: 0, host: '127.0.0.1' },
  plugins: [
    {
      name: 'tray-speaker-fixture',
      configureServer(server) {
        server.middlewares.use('/tray-speaker-fixture.html', async (_request, response) => {
          response.setHeader('Content-Type', 'text/html');
          response.end(
            await server.transformIndexHtml(
              '/tray-speaker-fixture.html',
              '<div id="root"></div><script type="module">import "virtual:tray-speaker-fixture";</script>',
            ),
          );
        });
      },
      resolveId(id) {
        if (id === 'virtual:tray-speaker-fixture') return '\0' + id;
      },
      load(id) {
        if (id === '\0virtual:tray-speaker-fixture') return fixture;
      },
    },
  ],
});
await server.listen();
let browser;
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 600, height: 780 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const base = server.resolvedUrls.local[0] + 'tray-speaker-fixture.html';
  const tray =
    base +
    '?tray=1' +
    (process.argv.includes('--spacing-only') || process.argv.includes('--selection-only')
      ? '&spacing-only=1'
      : '') +
    (process.argv.includes('--selection-only') ? '&speaker-target=speaker-b' : '');
  const scope = '["tray-account-a","home-a"]';
  const choose = async (label, name) => {
    await page.getByRole('combobox', { name: label, exact: true }).click();
    await page.getByRole('option', { name, exact: true }).click();
  };
  await page.goto(tray);
  await page.locator('.tray-speakers').waitFor();
  const gap = await page
    .locator('.tray-speakers')
    .evaluate(
      (element) =>
        element.getBoundingClientRect().top -
        document.querySelector('.topbar').getBoundingClientRect().bottom,
    );
  if (process.argv.includes('--selection-only')) {
    assert.match(
      await page.locator('.tray-speakers .speaker-track-text').innerText(),
      /卧室音箱的歌曲/,
    );
    console.log(JSON.stringify({ preferredSpeaker: true }));
  } else if (process.argv.includes('--spacing-only')) {
    assert.ok(
      gap >= 16 && gap <= 20,
      'the first tray panel needs16–20px separation from the header divider; actual=' + gap,
    );
    console.log(JSON.stringify({ trayHeaderGap: gap }));
  } else {
    assert.ok(
      gap >= 16 && gap <= 20,
      'the first tray panel needs16–20px separation from the header divider; actual=' + gap,
    );
    await page.goto(base);
    await page
      .locator('.sidebar .nav-item')
      .filter({ hasText: /^设置$/ })
      .click();
    await choose('托盘音乐控制音箱', '卧室音箱 · 卧室');
    assert.equal(
      await page.evaluate(
        (scope) => window.fixture.current.settings.traySpeakerTargets[scope] ?? '',
        scope,
      ),
      '',
    );
    assert.equal(await page.evaluate(() => window.fixture.saved.length), 0);
    await page.getByRole('button', { name: '取消修改', exact: true }).click();
    assert.match(
      await page.getByRole('combobox', { name: '托盘音乐控制音箱', exact: true }).innerText(),
      /自动选择/,
    );
    await choose('托盘音乐控制音箱', '卧室音箱 · 卧室');
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.waitForFunction(
      (scope) => window.fixture.current.settings.traySpeakerTargets[scope] === 'speaker-b',
      scope,
    );
    await page.reload();
    await page
      .locator('.sidebar .nav-item')
      .filter({ hasText: /^设置$/ })
      .click();
    assert.match(
      await page.getByRole('combobox', { name: '托盘音乐控制音箱', exact: true }).innerText(),
      /卧室音箱/,
    );
    await page.goto(tray);
    await page.locator('.tray-speakers').waitFor();
    assert.equal(
      await page.getByRole('combobox', { name: '切换托盘音箱', exact: true }).count(),
      0,
    );
    await page.locator('.tray-speakers').getByText('卧室音箱的歌曲').waitFor();
    await page.locator('.tray-speakers').getByRole('button', { name: '播放', exact: true }).click();
    await page.waitForFunction(() => window.fixture.actions.length === 1);
    assert.equal(await page.evaluate(() => window.fixture.actions[0].did), 'speaker-b');
    const volume = page
      .locator('.tray-speakers')
      .getByRole('slider', { name: '音量', exact: true });
    await volume.fill('42');
    await page.evaluate(() => {
      const property = window.fixture.current.devices
        .find((device) => device.did === 'speaker-b')
        .properties.find((property) => property.name === 'volume');
      property.value = 23;
      property.updatedAt = Date.now();
      window.fixture.patch({});
    });
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    assert.equal(
      await volume.inputValue(),
      '42',
      'Polling must preserve an unfinished volume edit',
    );
    assert.equal(await page.evaluate(() => window.fixture.writes.length), 0);
    await volume.press('Tab');
    await page.waitForFunction(() => window.fixture.writes.length === 1);
    assert.equal(await page.evaluate(() => window.fixture.writes[0].did), 'speaker-b');
    assert.equal(await page.evaluate(() => window.fixture.writes[0].value), 42);
    await page.evaluate(() => {
      const property = window.fixture.current.devices
        .find((device) => device.did === 'speaker-b')
        .properties.find((property) => property.name === 'volume');
      property.value = 31;
      property.updatedAt = Date.now();
      window.fixture.patch({});
    });
    await page.waitForFunction(
      () => document.querySelector('.tray-speakers input[aria-label="音量"]').value === '31',
    );
    assert.equal(
      await page.evaluate(() => window.fixture.writes.length),
      1,
      'Readback must not send another volume command',
    );
    await page.evaluate(() => {
      window.fixture.current.devices.find((d) => d.did === 'speaker-b').online = false;
      window.fixture.patch({});
    });
    await page.getByText('已选音箱离线，暂不能控制。', { exact: true }).waitFor();
    assert.ok(
      await page
        .locator('.tray-speakers .speaker-transport button')
        .evaluateAll((buttons) => buttons.every((button) => button.disabled)),
    );
    assert.equal(
      await page
        .locator('.tray-speakers')
        .getByRole('button', { name: '打开音乐与歌单' })
        .isDisabled(),
      true,
    );
    assert.equal(await page.evaluate(() => window.fixture.actions.length), 1);
    await page.evaluate(() => window.fixture.target('speaker-removed'));
    await page
      .getByText('已选音箱不在当前家庭或暂未同步，请到设置中选择控制音箱。', { exact: true })
      .waitFor();
    assert.equal(await page.locator('.tray-speakers .speaker-controls').count(), 0);
    await page.evaluate(() => window.fixture.target(''));
    await page.locator('.tray-speakers').getByText('客厅音箱的歌曲').waitFor();
    await page.evaluate(() => {
      window.fixture.holdMusic = true;
    });
    await page.locator('.tray-speakers').getByRole('button', { name: '打开音乐与歌单' }).click();
    await page.waitForFunction(() => window.fixture.pendingMusic.length === 1);
    await page.evaluate(() => {
      window.fixture.current.devices.find((d) => d.did === 'speaker-b').online = true;
      window.fixture.target('speaker-b');
    });
    await page.locator('.speaker-music-drawer').waitFor({ state: 'hidden' });
    await page.evaluate(() => {
      window.fixture.holdMusic = false;
      window.fixture.pendingMusic.splice(0).forEach((resolve) => resolve());
    });
    await page.locator('.tray-speakers').getByRole('button', { name: '打开音乐与歌单' }).click();
    await page.getByText('speaker-b的歌单', { exact: true }).waitFor();
    assert.equal(await page.getByText('speaker-a的歌单', { exact: true }).count(), 0);
    await page.getByRole('button', { name: '关闭音乐菜单', exact: true }).click();
    await page.evaluate(() => {
      window.fixture.current.settings.traySpeakerTargets['["tray-account-a","home-b"]'] =
        'speaker-other';
      window.fixture.patch({ homeId: 'home-b' });
    });
    await page.locator('.tray-speakers').getByText('另一家庭音箱的歌曲').waitFor();
    await page.locator('.tray-speakers').getByRole('button', { name: '播放', exact: true }).click();
    await page.waitForFunction(() => window.fixture.actions.at(-1)?.did === 'speaker-other');
    await page.evaluate(() => {
      window.fixture.current.settings.traySpeakerTargets['["tray-account-b","home-a"]'] =
        'speaker-a';
      window.fixture.patch({
        homeId: 'home-a',
        account: { id: 'tray-account-b', name: '另一账号' },
      });
    });
    await page.locator('.tray-speakers').getByText('客厅音箱的歌曲').waitFor();
    await page.locator('.tray-speakers').getByRole('button', { name: '播放', exact: true }).click();
    await page.waitForFunction(() => window.fixture.actions.at(-1)?.did === 'speaker-a');
    await page.evaluate(() =>
      window.fixture.patch({ account: { id: 'tray-account-a', name: '测试家庭' } }),
    );
    await page.locator('.tray-speakers').getByText('卧室音箱的歌曲').waitFor();
    const dismiss = page.getByRole('button', { name: '关闭提示', exact: true });
    if (await dismiss.count()) await dismiss.click();
    const measurements = [];
    for (const width of [600, 320]) {
      await page.setViewportSize({ width, height: 780 });
      for (const theme of ['light', 'dark']) {
        await page.evaluate((theme) => {
          window.fixture.current.settings.theme = theme;
          window.fixture.patch({});
        }, theme);
        await page.waitForFunction(
          (theme) => document.documentElement.dataset.theme === theme,
          theme,
        );
        await page.locator('.page-content').evaluate((element) => {
          element.scrollTop = 0;
        });
        const geometry = await page.locator('.tray-speakers').evaluate((element) => ({
          gap:
            element.getBoundingClientRect().top -
            document.querySelector('.topbar').getBoundingClientRect().bottom,
          overflow: document.documentElement.scrollWidth > innerWidth,
        }));
        assert.ok(geometry.gap >= 16 && geometry.gap <= 20);
        assert.equal(geometry.overflow, false);
        measurements.push({ width, theme, ...geometry });
        await page.locator('.app-shell').screenshot({
          path: path.join(screenshots, `tray-speaker-${theme}-${width}.png`),
          animations: 'disabled',
        });
      }
    }
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        traySpeaker: true,
        settingsDraftCancelSave: true,
        reloadPersistence: true,
        selectedDeviceCommands: true,
        volumeSelectedDevice: true,
        accountHomeIsolation: true,
        offlineNoFallback: true,
        missingNoPlayer: true,
        staleMusicRequestCleanup: true,
        measurements,
      }),
    );
  }
} finally {
  await browser?.close();
  await server.close();
}
