import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { _electron } from 'playwright';
import { setTimeout as wait } from 'node:timers/promises';

const executable = process.argv[2];
assert.ok(
  executable,
  'Usage: node scripts/perf-desktop.mjs <packaged-executable> [sample-seconds]',
);
const seconds = Number(process.argv[3] ?? 30);
assert.ok(Number.isInteger(seconds) && seconds >= 10);
const scratch = process.env.MIHOME_PERF_DIR ?? os.tmpdir();
await mkdir(scratch, { recursive: true });
const profile = await mkdtemp(path.join(scratch, 'mihome-perf-'));
const env = { ...process.env, MIHOME_TEST_DATA_DIR: profile };
delete env.ELECTRON_RUN_AS_NODE;

const started = Date.now();
const desktop = await _electron.launch({
  executablePath: path.resolve(executable),
  args: ['--demo', '--tray'],
  env,
});
const trayUrl = (url) => /(?:[?&]tray=1|\/tray\.html(?:\?|$))/.test(url);
async function windowMatching(predicate) {
  const existing = desktop.windows().find((page) => predicate(page.url()));
  if (existing) return existing;
  const page = await desktop.waitForEvent('window', { predicate: (page) => predicate(page.url()) });
  await page.waitForLoadState();
  return page;
}

try {
  const measureReady = async (page, selector, text) => {
    await page.locator(selector).filter({ hasText: text }).first().waitFor({ state: 'attached' });
    return page.evaluate(
      () =>
        new Promise((resolve) => {
          requestAnimationFrame(() => resolve(performance.timeOrigin + performance.now()));
        }),
    );
  };
  const [main, tray] = await Promise.all([
    windowMatching((url) => url.includes('index.html') && !trayUrl(url)),
    windowMatching(trayUrl),
  ]);
  const [mainReady, trayReady] = await Promise.all([
    measureReady(main, '.device-card', '客厅主灯'),
    measureReady(tray, '.topbar h1', '托盘快捷面板'),
  ]);
  const files = await Promise.all(
    [main, tray].map((page) =>
      page.evaluate(() =>
        Array.from(
          document.querySelectorAll('script[src],link[rel=modulepreload],link[rel=stylesheet]'),
        )
          .map(
            (element) =>
              new URL(element.getAttribute('src') ?? element.getAttribute('href'), location.href),
          )
          .filter((url) => /\.(js|css)$/.test(url.pathname))
          .map((url) => url.pathname.split('/').pop()),
      ),
    ),
  );
  const originals = await desktop.evaluate(({ BrowserWindow }) => {
    const count = { messages: 0, full: 0, patch: 0, bytes: 0 };
    // JSON size is a reproducible payload proxy. This does not include Electron framing.
    for (const { webContents } of BrowserWindow.getAllWindows()) {
      const send = webContents.send.bind(webContents);
      webContents.send = (channel, ...args) => {
        if (channel === 'snapshot' || channel === 'snapshot-update') {
          count.messages++;
          if (args[0]?.kind === 'patch') count.patch++;
          else count.full++;
          count.bytes += Buffer.byteLength(JSON.stringify(args[0]));
        }
        return send(channel, ...args);
      };
    }
    Object.assign(globalThis, { mihomePerfCounts: count });
    return count;
  });
  const window = await desktop.browserWindow(tray);
  const repeated = [];
  for (let iteration = 0; iteration < 8; iteration++) {
    await window.evaluate((w) => w.hide());
    repeated.push(
      await window.evaluate(async (w) => {
        const at = Date.now();
        w.showInactive();
        const rendered = await w.webContents.executeJavaScript(
          'new Promise(resolve => requestAnimationFrame(() => resolve(Date.now())))',
        );
        return rendered - at;
      }),
    );
  }
  await window.evaluate((w) => w.hide());
  const mainWindow = await desktop.browserWindow(main);
  await mainWindow.evaluate((w) => w.showInactive());
  const writes = [];
  for (let iteration = 0; iteration < 12; iteration++) {
    writes.push(
      await main.evaluate(async (value) => {
        const at = performance.now();
        await globalThis.mihome.setProperty({ did: 'demo-light-1', siid: 2, piid: 2, value });
        await new Promise((resolve) => requestAnimationFrame(resolve));
        return performance.now() - at;
      }, 40 + iteration),
    );
  }
  const traffic = await desktop.evaluate(() => globalThis.mihomePerfCounts);
  await desktop.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().forEach((w) => w.hide());
    const { monitorEventLoopDelay } = process.getBuiltinModule('node:perf_hooks');
    const delay = monitorEventLoopDelay({ resolution: 10 });
    delay.enable();
    Object.assign(globalThis, { mihomePerfLoop: delay });
  });
  await wait(5000);
  const samples = [];
  for (let elapsed = 0; elapsed < seconds; elapsed += 2) {
    await wait(2000);
    samples.push(
      await desktop.evaluate(({ app }) =>
        app.getAppMetrics().reduce(
          (result, process) => {
            const kind =
              process.type === 'Browser' ? 'main' : process.type === 'Tab' ? 'renderer' : 'other';
            result[kind].cpu += process.cpu.percentCPUUsage;
            result[kind].workingSet += process.memory.workingSetSize / 1024;
            return result;
          },
          {
            main: { cpu: 0, workingSet: 0 },
            renderer: { cpu: 0, workingSet: 0 },
            other: { cpu: 0, workingSet: 0 },
          },
        ),
      ),
    );
  }
  const idle = Object.fromEntries(
    Object.keys(samples[0]).map((kind) => [
      kind,
      Object.fromEntries(
        Object.keys(samples[0][kind]).map((metric) => [
          metric,
          samples.reduce((sum, sample) => sum + sample[kind][metric], 0) / samples.length,
        ]),
      ),
    ]),
  );
  const loop = await desktop.evaluate(() => {
    const delay = globalThis.mihomePerfLoop;
    delay.disable();
    return { p95Ms: delay.percentile(95) / 1e6, maxMs: delay.max / 1e6 };
  });
  const median = (values) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
  console.log(
    JSON.stringify({
      version: await desktop.evaluate(({ app }) => app.getVersion()),
      mainReadyMs: Math.round(mainReady - started),
      firstTrayReadyMs: Math.round(trayReady - started),
      repeatTrayFrameMedianMs: median(repeated),
      deviceControlAndFrameMedianMs: median(writes),
      initialJsCss: { main: files[0], tray: files[1] },
      visibleTraffic: Object.fromEntries(
        Object.keys(traffic).map((key) => [key, traffic[key] - originals[key]]),
      ),
      idleSeconds: samples.length * 2,
      idle,
      loop,
    }),
  );
} finally {
  await desktop.close();
}
