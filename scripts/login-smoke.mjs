import { brandConfig } from './brand-config.cjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { mkdir, readFile } from 'node:fs/promises';
import { _electron } from 'playwright';
import { waitForSnapshot } from './snapshot-test-utils.mjs';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(await readFile(path.join(project, 'package.json'), 'utf8'));
const override = process.argv.find((arg) => arg.startsWith('--executable='))?.slice(13);
const interactive = process.argv.includes('--interactive');
const testData =
  process.env.MIHOME_TEST_DATA_DIR ?? path.join(os.tmpdir(), `mihome-login-test-${Date.now()}`);
await mkdir(testData, { recursive: true });
const env = { ...process.env, MIHOME_TEST_DATA_DIR: testData };
delete env.ELECTRON_RUN_AS_NODE;
const options = {
  executablePath:
    override ??
    path.join(project, `${brandConfig().release}/win-unpacked/${manifest.productName}.exe`),
  args: [],
  env,
  timeout: 30000,
};
let application = await _electron.launch(options);
try {
  if (interactive)
    await application.evaluate(() => {
      const origins = (globalThis.__loginOrigins = []);
      const record = (value, stage) => {
        if (typeof value !== 'string') return;
        try {
          const url = new URL(value, 'https://account.xiaomi.com');
          origins.push({
            stage,
            protocol: url.protocol,
            host: url.hostname,
            port: url.port,
            hasCredentials: Boolean(url.username || url.password),
            hasWhitespace: /[\x00-\x20\\]/.test(value),
          });
        } catch {
          origins.push({ stage, invalidUrl: true });
        }
      };
      const parse = JSON.parse;
      JSON.parse = (...args) => {
        const result = parse(...args);
        if (result && typeof result === 'object') {
          for (const field of ['location', 'callback'])
            record(result[field], result.ssecurity ? 'confirmed-' + field : field);
        }
        return result;
      };
      const get = Headers.prototype.get;
      Headers.prototype.get = function (name) {
        const result = get.call(this, name);
        if (String(name).toLowerCase() === 'location') record(result, 'redirect');
        return result;
      };
    });
  const page = await application.firstWindow();
  await page.getByRole('button', { name: '连接米家账号', exact: true }).first().click();
  const image = page.getByAltText('米家登录二维码');
  await image.waitFor({ timeout: 30000 });
  assert.ok(await image.evaluate((img) => img.complete && img.naturalWidth > 100));
  assert.ok((await image.getAttribute('src')).startsWith('data:image/png;base64,'));
  await page.waitForTimeout(1500);
  assert.equal(await page.locator('.login-modal .inline-error').count(), 0);
  if (interactive) {
    await page.locator('#login-title').evaluate((title) => {
      title.textContent = '修复验证 · 扫码登录';
    });
    console.log(
      JSON.stringify({ phase: 'waitingForPhoneConfirmation', version: manifest.releaseVersion }),
    );
    const deadline = Date.now() + 240000;
    let authenticated = false;
    while (Date.now() < deadline) {
      const mode = await page.evaluate(async () => (await window.mihome.bootstrap()).mode);
      if (mode === 'live') {
        authenticated = true;
        break;
      }
      const status = await page.locator('.login-status').textContent();
      if (status && !status.includes('使用米家 App') && !status.includes('正在获取')) {
        console.log(
          JSON.stringify({
            phase: 'loginFailure',
            origins: await application.evaluate(() => globalThis.__loginOrigins),
          }),
        );
        throw new Error(status);
      }
      await page.waitForTimeout(500);
    }
    assert.equal(authenticated, true, 'Phone confirmation did not finish authentication');
    await page.locator('.login-modal').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.error-banner').count(), 0);
    await page.evaluate(() => window.mihome.refresh());
  }
  const snapshot = await page.evaluate(() => window.mihome.bootstrap());
  assert.equal(snapshot.mode, interactive ? 'live' : 'disconnected');
  assert.equal(Boolean(snapshot.account), interactive);
  assert.ok(!(await page.locator('body').innerText()).includes('Next'));
  assert.equal(await application.evaluate(({ app }) => app.getVersion()), manifest.version);
  if (!interactive) await page.screenshot({ path: path.join(testData, 'qr-network-proof.png') });
  if (interactive) {
    await application.close();
    application = await _electron.launch(options);
    const reopened = await application.firstWindow();
    await waitForSnapshot(
      reopened,
      (state) => state.mode === 'live' && Boolean(state.account),
      'confirmed session restored',
    );
    assert.equal(await reopened.locator('.login-modal').count(), 0);
  }
  console.log(
    JSON.stringify({
      passed: true,
      name: manifest.productName,
      version: manifest.releaseVersion,
      realNetworkQrRendered: true,
      accountAuthenticated: interactive,
      ...(interactive
        ? { homes: snapshot.homes.length, devices: snapshot.devices.length, sessionRestored: true }
        : {}),
    }),
  );
} finally {
  await application.close();
}
