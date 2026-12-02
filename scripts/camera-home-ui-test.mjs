import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const fixture = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useHomeActions } from '/src/hooks/useHomeActions.ts';
import { demoSnapshot } from '/shared/demo.ts';
import { bridge } from '/src/bridge.ts';
const camera = (homeId) => ({ did: 'camera-' + homeId, homeId, kind: 'camera', name: homeId,
  model: 'chuangmi.camera.81ac1', online: true, properties: [], actions: [], roomName: '客厅' });
const secondCamera = () => ({...camera('b'), did:'camera-b-2'});
let cloud = demoSnapshot();
cloud.mode = 'live';
cloud.account = { id: 'account-a', name: '测试' };
cloud.homeId = 'a';
cloud.homes = ['a','b','c'].map(id => ({id, name:id, rooms:[]}));
cloud.devices = [camera('a')];
window.fixture = { selections: [], completed: [], pending: [], responses: [], hold: false, holdHomes: [], holdResponses: [], generation:0, camera, secondCamera };
Object.assign(bridge, {
  selectHome: async (id) => {
    const generation = ++window.fixture.generation;
    window.fixture.selections.push(id);
    try {
      if (window.fixture.hold || window.fixture.holdHomes.includes(id)) await new Promise(resolve => window.fixture.pending.push({id,resolve}));
      if (generation !== window.fixture.generation) return structuredClone(cloud);
      cloud = { ...cloud, homeId: id, devices: id==='b' ? [camera(id), secondCamera()] : [camera(id)] };
      window.fixture.emit?.(structuredClone(cloud));
      if (window.fixture.holdResponses.includes(id)) await new Promise(resolve => window.fixture.responses.push({id,resolve}));
      return structuredClone(cloud);
    } finally {window.fixture.completed.push(id);}
  },
  getDevice: async did => structuredClone(cloud.devices.find(d => d.did === did)),
});
function Harness() {
  const [snapshot, setSnapshot] = useState(cloud);
  const [error, setError] = useState('');
  window.fixture.emit = setSnapshot;
  const actions = useHomeActions({ snapshot, setSnapshot, setError, setToast:()=>{},
    perform: async (_label, work) => work(), startLogin: async()=>{} });
  Object.assign(window.fixture, { actions, snapshot, error,
    change: patch => {cloud={...cloud,...patch};setSnapshot(structuredClone(cloud));} });
  return React.createElement('div', {},
    React.createElement('div', {id:'home'}, snapshot.homeId),
    React.createElement('div', {id:'device'}, actions.selectedDevice?.did ?? ''),
    React.createElement('button', {onClick:()=>actions.openSecurityCamera(camera('b'))}, 'open-b'),
    React.createElement('button', {onClick:()=>actions.openSecurityCamera(camera('c'))}, 'open-c'),
    React.createElement('button', {onClick:()=>actions.closeDetails()}, 'close'));
}
createRoot(document.getElementById('root')).render(React.createElement(Harness));
`;
const server = await createServer({
  server: { port: 0, host: '127.0.0.1' },
  plugins: [
    {
      name: 'camera-home-fixture',
      configureServer(server) {
        server.middlewares.use('/camera-home-fixture.html', async (_request, response) => {
          response.setHeader('Content-Type', 'text/html');
          response.end(
            await server.transformIndexHtml(
              '/camera-home-fixture.html',
              '<div id="root"></div><script type="module">import "virtual:camera-home-fixture";</script>',
            ),
          );
        });
      },
      resolveId(id) {
        if (id === 'virtual:camera-home-fixture') return '\0' + id;
      },
      load(id) {
        if (id === '\0virtual:camera-home-fixture') return fixture;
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
  const reset = async () => {
    await page.goto(server.resolvedUrls.local[0] + 'camera-home-fixture.html');
    await page.waitForFunction(() => window.fixture?.actions);
  };
  const open = async (id) => {
    await page.getByRole('button', { name: 'open-' + id, exact: true }).click();
    await page.waitForFunction(
      (id) => document.querySelector('#device').textContent === 'camera-' + id,
      id,
    );
  };
  await reset();
  await open('b');
  await page.getByRole('button', { name: 'close', exact: true }).click();
  await page.waitForFunction(() => window.fixture.snapshot.homeId === 'a');
  assert.deepEqual(await page.evaluate(() => window.fixture.selections), ['b', 'a']);

  await reset();
  await page.evaluate(() =>
    window.fixture.change({
      settings: { ...window.fixture.snapshot.settings, returnHomeAfterCamera: false },
    }),
  );
  await open('b');
  await page.getByRole('button', { name: 'close', exact: true }).click();
  assert.equal(await page.locator('#home').innerText(), 'b');
  assert.deepEqual(await page.evaluate(() => window.fixture.selections), ['b']);

  await reset();
  await open('b');
  await open('c');
  await page.getByRole('button', { name: 'close', exact: true }).click();
  await page.waitForFunction(() => window.fixture.snapshot.homeId === 'a');
  assert.deepEqual(await page.evaluate(() => window.fixture.selections), ['b', 'c', 'a']);

  await reset();
  await open('b');
  await page.evaluate(() =>
    window.fixture.change({ account: { id: 'account-b', name: '新账号' } }),
  );
  await page.getByRole('button', { name: 'close', exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.fixture.selections), ['b']);
  assert.equal(await page.locator('#device').innerText(), '');

  await reset();
  await open('b');
  await page.evaluate(() => window.fixture.actions.selectHome('c'));
  await page.getByRole('button', { name: 'close', exact: true }).click();
  assert.equal(await page.locator('#home').innerText(), 'c');
  assert.deepEqual(await page.evaluate(() => window.fixture.selections), ['b', 'c']);

  await reset();
  await page.evaluate(() => {
    window.fixture.hold = true;
  });
  await page.getByRole('button', { name: 'open-b', exact: true }).click();
  await page.waitForFunction(() => window.fixture.pending.length === 1);
  await page.getByRole('button', { name: 'close', exact: true }).click();
  await page.evaluate(() => {
    window.fixture.hold = false;
    window.fixture.pending.shift().resolve();
  });
  await page.waitForFunction(
    () => window.fixture.selections.length === 2 && window.fixture.snapshot.homeId === 'a',
  );
  assert.equal(await page.locator('#device').innerText(), '');

  await reset();
  await open('b');
  await page.evaluate(() => {
    window.fixture.holdHomes = ['a'];
  });
  await page.getByRole('button', { name: 'close', exact: true }).click();
  await page.waitForFunction(() => window.fixture.pending.some((p) => p.id === 'a'));
  await open('b');
  await page.evaluate(() => window.fixture.pending.find((p) => p.id === 'a').resolve());
  await page.waitForFunction(() => window.fixture.completed.includes('a'));
  assert.equal(await page.locator('#home').innerText(), 'b');
  assert.equal(await page.locator('#device').innerText(), 'camera-b');

  await reset();
  await open('b');
  await page.evaluate(() => {
    window.fixture.holdHomes = ['a'];
  });
  await page.getByRole('button', { name: 'close', exact: true }).click();
  await page.waitForFunction(() => window.fixture.pending.some((p) => p.id === 'a'));
  await page.evaluate(() => window.fixture.actions.openDevice(window.fixture.camera('b')));
  await page.waitForFunction(() => document.querySelector('#device').textContent === 'camera-b');
  await page.evaluate(() => window.fixture.pending.find((p) => p.id === 'a').resolve());
  await page.waitForFunction(() => window.fixture.completed.includes('a'));
  assert.equal(await page.locator('#home').innerText(), 'b');
  assert.equal(await page.locator('#device').innerText(), 'camera-b');

  await reset();
  await page.evaluate(() => {
    window.fixture.holdResponses = ['b'];
    window.fixture.holdHomes = ['c'];
  });
  await open('b');
  await page.getByRole('button', { name: 'open-c', exact: true }).click();
  await page.waitForFunction(() => window.fixture.pending.some((p) => p.id === 'c'));
  await page.getByRole('button', { name: 'close', exact: true }).click();
  await page.evaluate(() => window.fixture.responses.find((p) => p.id === 'b').resolve());
  await page.waitForFunction(() => window.fixture.completed.includes('b'));
  await page.evaluate(() => window.fixture.pending.find((p) => p.id === 'c').resolve());
  await page.waitForFunction(() => window.fixture.completed.includes('c'));
  await page.waitForFunction(() => window.fixture.snapshot.homeId === 'a');
  assert.deepEqual(await page.evaluate(() => window.fixture.selections), ['b', 'c', 'a']);

  await reset();
  await page.evaluate(() => {
    window.fixture.holdHomes = ['b'];
  });
  await page.getByRole('button', { name: 'open-b', exact: true }).click();
  await page.waitForFunction(() => window.fixture.pending.some((p) => p.id === 'b'));
  await page.getByRole('button', { name: 'close', exact: true }).click();
  await page.getByRole('button', { name: 'close', exact: true }).click();
  await page.evaluate(() => window.fixture.pending.find((p) => p.id === 'b').resolve());
  await page.waitForFunction(
    () => window.fixture.snapshot.homeId === 'a' && window.fixture.completed.includes('a'),
  );
  assert.deepEqual(await page.evaluate(() => window.fixture.selections), ['b', 'a']);
  for (const method of ['openSecurityCamera', 'openDevice']) {
    await reset();
    await page.evaluate(() => {
      window.fixture.holdHomes = ['b'];
    });
    await page.getByRole('button', { name: 'open-b', exact: true }).click();
    await page.waitForFunction(() => window.fixture.pending.some((p) => p.id === 'b'));
    await page.evaluate(
      (method) => window.fixture.actions[method](window.fixture.camera('a')),
      method,
    );
    await page.waitForFunction(() => document.querySelector('#device').textContent === 'camera-a');
    await page.evaluate(() => window.fixture.pending.find((p) => p.id === 'b').resolve());
    await page.waitForFunction(() => window.fixture.completed.includes('b'));
    assert.equal(await page.locator('#home').innerText(), 'a');
    assert.equal(await page.locator('#device').innerText(), 'camera-a');
  }
  await reset();
  await open('b');
  await page.evaluate(() => {
    window.fixture.holdHomes = ['a'];
  });
  await page.getByRole('button', { name: 'close', exact: true }).click();
  await page.waitForFunction(() => window.fixture.pending.some((p) => p.id === 'a'));
  await page.evaluate(() => {
    window.fixture.holdResponses = ['b'];
    window.fixture.firstOpen = window.fixture.actions.openDevice(window.fixture.camera('b'));
  });
  await page.waitForFunction(() => window.fixture.responses.some((p) => p.id === 'b'));
  await page.evaluate(() => window.fixture.actions.openDevice(window.fixture.secondCamera()));
  await page.waitForFunction(() => document.querySelector('#device').textContent === 'camera-b-2');
  await page.evaluate(async () => {
    window.fixture.responses.find((p) => p.id === 'b').resolve();
    await window.fixture.firstOpen;
    window.fixture.pending.find((p) => p.id === 'a').resolve();
  });
  await page.waitForFunction(() => window.fixture.completed.includes('a'));
  assert.equal(await page.locator('#device').innerText(), 'camera-b-2');
  assert.deepEqual(errors, []);
  console.log(
    'Camera home UI passed: return on/off, original home chain, account isolation, manual selection, pending selection, repeated close, reopen and stale device responses.',
  );
} finally {
  await browser?.close();
  await server.close();
}
