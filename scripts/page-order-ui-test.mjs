import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const server = await createServer({ server: { port: 0, host: '127.0.0.1' } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${server.resolvedUrls.local[0]}?demo=1`);
  const navigation = page.locator('.sidebar .nav-item');
  const labels = () => navigation.allTextContents();
  await navigation.filter({ hasText: /^设置$/ }).click();
  const original = await labels();
  assert.equal(original.includes('仪表盘'), false);
  assert.equal(original.includes('智能'), true);
  assert.equal(await page.getByLabel('仪表盘', { exact: true }).count(), 0);
  assert.equal(await page.getByLabel('智能', { exact: true }).count(), 1);
  const moveHomeDown = page.getByRole('button', { name: '下移 页面 首页', exact: true });
  const save = page.getByRole('button', { name: '保存设置', exact: true });
  const cancel = page.getByRole('button', { name: '取消修改', exact: true });
  const reset = page.getByRole('button', { name: '恢复默认排序', exact: true });
  const rows = page.locator('.page-visibility-grid .settings-field');
  const rowLabels = () => rows.locator('label').allTextContents();
  const screenshot = async (name) => {
    if (!process.env.MIHOME_SCREENSHOTS_DIR) return;
    await mkdir(process.env.MIHOME_SCREENSHOTS_DIR, { recursive: true });
    await page
      .locator('section.panel')
      .filter({ has: page.getByRole('heading', { name: '页面显示', exact: true }) })
      .screenshot({
        path: path.join(process.env.MIHOME_SCREENSHOTS_DIR, `${name}.png`),
        animations: 'disabled',
      });
  };
  const edit = page.getByRole('button', { name: '修改顺序', exact: true });
  const done = page.getByRole('button', { name: '完成排序', exact: true });
  assert.equal(await page.locator('.page-visibility-grid .order-buttons').count(), 0);
  assert.equal(await reset.count(), 0);
  await screenshot('页面显示-默认隐藏排序');
  await edit.click();
  assert.equal(await page.locator('.page-visibility-grid .order-buttons').count(), 9);
  assert.equal(await page.getByRole('region', { name: '未保存设置' }).count(), 0);
  await screenshot('页面显示-修改顺序');

  await moveHomeDown.click();
  assert.deepEqual((await rowLabels()).slice(0, 2), ['房间', '首页']);
  assert.deepEqual(await labels(), original, 'sidebar order changes only after saving');
  await cancel.click();
  assert.equal(await page.locator('.page-visibility-grid .order-buttons').count(), 0);
  assert.deepEqual((await rowLabels()).slice(0, 2), ['首页', '房间']);
  assert.deepEqual(await labels(), original);

  await edit.click();
  await moveHomeDown.click();
  await done.click();
  assert.equal(await page.locator('.page-visibility-grid .order-buttons').count(), 0);
  await screenshot('页面显示-完成后收起');
  assert.deepEqual((await rowLabels()).slice(0, 2), ['房间', '首页']);
  await page.getByLabel('房间', { exact: true }).click();
  await save.click();
  await page.getByRole('region', { name: '未保存设置' }).waitFor({ state: 'hidden' });
  assert.deepEqual(
    await labels(),
    original.filter((label) => label !== '房间'),
  );
  await page.getByLabel('房间', { exact: true }).click();
  await save.click();
  await page.getByRole('region', { name: '未保存设置' }).waitFor({ state: 'hidden' });
  assert.deepEqual((await labels()).slice(0, 2), ['房间', '首页']);
  assert.equal((await labels()).at(-1), '设置');
  await edit.click();
  assert.equal(
    await page.getByRole('button', { name: '下移 页面 耗材', exact: true }).isDisabled(),
    true,
  );

  await reset.click();
  assert.deepEqual((await rowLabels()).slice(0, 2), ['首页', '房间']);
  assert.deepEqual((await labels()).slice(0, 2), ['房间', '首页']);
  await cancel.click();
  assert.deepEqual((await rowLabels()).slice(0, 2), ['房间', '首页']);
  await edit.click();
  await reset.click();
  await save.click();
  await page.getByRole('region', { name: '未保存设置' }).waitFor({ state: 'hidden' });
  assert.deepEqual(await labels(), original);
  assert.equal(await reset.isDisabled(), true);
  await done.click();
  assert.equal(await reset.count(), 0);
  await navigation.filter({ hasText: /^首页$/ }).click();
  await navigation.filter({ hasText: /^设置$/ }).click();
  assert.equal(await page.locator('.page-visibility-grid .order-buttons').count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    'Page ordering UI passed: controls hidden by default, explicit edit/done, cancel resets mode, draft/save/visibility/reset preserved, settings pinned.',
  );
} finally {
  await browser?.close();
  await server.close();
}
