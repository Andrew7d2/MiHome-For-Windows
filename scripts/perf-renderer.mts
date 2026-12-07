import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { demoSnapshot } from '../shared/demo';
import { SnapshotPublisher } from '../electron/snapshot-publisher';
import type { Snapshot } from '../shared/types';

const root = path.resolve(process.argv[2] ?? '.');
const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as {
  version: string;
};
const legacy = version === '2.3.0';
const count = Number(process.argv[3] ?? 200);
const source = demoSnapshot();
const template = source.devices[0];
source.devices = Array.from({ length: count }, (_, index) => ({
  ...structuredClone(template),
  did: 'fixture-' + index,
  name: '测试灯具 ' + index,
}));
const publisher = new SnapshotPublisher();
const initial = publisher.publish(source, 1)!;
const html = `<!doctype html><html><body><div id="root"></div><script type="module">
import { createElement, Profiler } from 'react';
import { createRoot } from 'react-dom/client';
import App from '/src/App.tsx';
import { bridge } from '/src/bridge.ts';
${legacy ? '' : "import { PageContent } from '/src/pages/PageContent.tsx';"}
const subscribers = new Set();
const subscribe = (listen) => { subscribers.add(listen); return () => subscribers.delete(listen); };
Object.assign(bridge, {
  ${
    legacy
      ? 'bootstrap: async () => structuredClone(window.__initial.snapshot), onSnapshot: subscribe'
      : 'readSnapshot: async () => structuredClone(window.__initial), onSnapshotUpdate: subscribe'
  },
});
window.__profile = [];
window.__publish = (frame) => { subscribers.forEach((fn) => fn(frame)); };
createRoot(document.getElementById('root')).render(createElement(Profiler, {
  id: 'application',
  onRender: (_, phase, actualDuration) => window.__profile.push({ phase, actualDuration }),
}, createElement(App${legacy ? '' : ', { MainPages: PageContent }'})));
</script></body></html>`;

const server = await createServer({
  root,
  configFile: false,
  esbuild: { jsx: 'automatic' },
  server: {
    port: 0,
    host: '127.0.0.1',
    fs: { allow: [root, process.cwd()] },
    watch: { ignored: ['**/work/**', '**/release/**'] },
  },
  plugins: [
    {
      name: 'mihome-render-benchmark',
      configureServer(vite) {
        vite.middlewares.use('/__render_bench', async (request, response, next) => {
          try {
            response.setHeader('Content-Type', 'text/html');
            response.end(
              await vite.transformIndexHtml(request.originalUrl ?? '/__render_bench', html),
            );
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
  page.on('pageerror', (error) => console.error(error.message));
  const installProfilingHook = (first: typeof initial) => {
    const frame = window as unknown as {
      __initial: unknown;
      __cardCommits: number[];
      __REACT_DEVTOOLS_GLOBAL_HOOK__: unknown;
    };
    frame.__initial = first;
    frame.__cardCommits = [];
    type Fiber = {
      type: string | ((...args: never[]) => unknown);
      memoizedProps: unknown;
      tag: number;
      alternate?: Fiber;
      child?: Fiber;
      sibling?: Fiber;
    };
    frame.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      inject: () => 1,
      onCommitFiberRoot: (_id: number, root: { current: Fiber }) => {
        let changed = 0;
        const remaining = [root.current];
        while (remaining.length) {
          const node = remaining.pop()!;
          const props = node.memoizedProps as {
            device?: { did?: string };
            onPower?: unknown;
          } | null;
          const card =
            (node.tag === 0 || node.tag === 15) &&
            props?.device?.did?.startsWith('fixture-') &&
            typeof props.onPower === 'function';
          if (card && node.memoizedProps !== node.alternate?.memoizedProps) changed++;
          if (node.child) remaining.push(node.child);
          if (node.sibling) remaining.push(node.sibling);
        }
        frame.__cardCommits.push(changed);
      },
    };
  };
  // tsx retains function names through a generated helper, including in the serialized browser callback.
  await page.addInitScript({
    content: `{ const __name = (fn) => fn; (${installProfilingHook.toString()})(${JSON.stringify(initial)}); }`,
  });
  await page.goto(server.resolvedUrls!.local[0] + '__render_bench');
  await page.locator('.hero-card').waitFor();
  await page
    .locator('.sidebar .nav-item')
    .filter({ hasText: /^设备$/ })
    .click();
  await page.locator('.device-card').first().waitFor();
  assert.equal(await page.locator('.device-card').count(), count);
  const results: { cards: number; ms: number }[] = [];
  for (let i = 0; i < 24; i++) {
    const prop = source.devices[0].properties[0];
    prop.value = !prop.value;
    const update = publisher.publish(source, 1)!;
    const payload = legacy ? (structuredClone(source) as Snapshot) : update;
    const row = await page.evaluate(async (frame) => {
      const fixture = window as unknown as {
        __profile: { actualDuration: number }[];
        __publish: (frame: unknown) => void;
        __cardCommits: number[];
      };
      const start = fixture.__profile.length;
      const initialCards = fixture.__cardCommits.length;
      fixture.__publish(frame);
      while (fixture.__profile.length === start)
        await new Promise((resolve) => requestAnimationFrame(resolve));
      return {
        cards: fixture.__cardCommits.slice(initialCards).reduce((sum, value) => sum + value, 0),
        ms: fixture.__profile.slice(start).reduce((sum, row) => sum + row.actualDuration, 0),
      };
    }, payload);
    if (i >= 4) results.push(row);
  }
  const median = (items: number[]) =>
    [...items].sort((a, b) => a - b)[Math.floor(items.length / 2)];
  assert.ok(
    results.some(({ cards }) => cards > 0),
    'The profiler did not observe any device cards',
  );
  console.log(
    JSON.stringify({
      version,
      devices: count,
      samples: results.length,
      medianCards: median(results.map(({ cards }) => cards)),
      medianRenderMs: median(results.map(({ ms }) => ms)),
    }),
  );
} finally {
  await browser?.close();
  await server.close();
}
