import test from 'node:test';
import assert from 'node:assert/strict';
import { trustedLoginUrl, LoginCookies } from '../electron/protocol/transport';
import { errorMessage } from '../shared/errors';

test('official numbered account and long-polling shards are accepted over HTTPS', () => {
  for (const host of [
    'account.xiaomi.com',
    'lp.account.xiaomi.com',
    'c3.account.xiaomi.com',
    'c3.lp.account.xiaomi.com',
    'c1.lp.account.xiaomi.com',
  ]) {
    assert.equal(trustedLoginUrl(`https://${host}/lp/s?ticket=fixture`, true).hostname, host);
  }
});
test('shard URLs still reject lookalikes, plain HTTP, credentials, and alternate ports', () => {
  for (const url of [
    'http://c3.account.xiaomi.com/longPolling/login',
    'https://c3.account.xiaomi.com.evil.example/lp/s',
    'https://evilaccount.xiaomi.com/lp/s',
    'https://account.xiaomi.com@evil.example/lp/s',
    'https://c3.lp.account.xiaomi.com:444/lp/s',
    'https://c3.lp.account.xiaomi.com\\@evil.example/lp/s',
  ])
    assert.throws(() => trustedLoginUrl(url, true));
});
test('cookies from official shards keep their exact domain and path', () => {
  const jar = new LoginCookies();
  const source = new URL('https://c3.lp.account.xiaomi.com/lp/s');
  jar.absorb(
    new Response('', { headers: { 'set-cookie': 'challenge=fixture; Path=/lp' } }),
    source,
  );
  assert.equal(jar.header(source), 'challenge=fixture');
  assert.equal(jar.header(new URL('https://c4.lp.account.xiaomi.com/lp/s')), '');
  assert.equal(jar.header(new URL('https://c3.lp.account.xiaomi.com/other')), '');
});
test('user-facing errors hide Electron IPC wrapper but retain the actionable message', () => {
  assert.equal(
    errorMessage(new Error("Error invoking remote method 'mihome': Error: 连接超时，请重试。")),
    '连接超时，请重试。',
  );
  assert.equal(errorMessage(new Error('设备离线')), '设备离线');
});

test('the advertised mijia STS callback is accepted only for credential exchange', () => {
  const callback = 'https://sts.api.mijia.tech/mijia/sts?ticket=fixture';
  assert.equal(trustedLoginUrl(callback).hostname, 'sts.api.mijia.tech');
  assert.throws(() => trustedLoginUrl(callback, true));
  for (const url of [
    'http://sts.api.mijia.tech/mijia/sts',
    'https://sts.api.mijia.tech.evil.example/mijia/sts',
    'https://sts.api.mijia.tech:444/mijia/sts',
    'https://private@sts.api.mijia.tech/mijia/sts',
  ])
    assert.throws(() => trustedLoginUrl(url));
});

test('mijia STS service cookies respect host-only and parent-domain scope', () => {
  const source = new URL('https://sts.api.mijia.tech/mijia/sts');
  for (const domain of ['', '; Domain=api.mijia.tech', '; Domain=.mijia.tech']) {
    const jar = new LoginCookies();
    jar.absorb(
      new Response('', {
        headers: { 'set-cookie': `serviceToken=fixture-service-token; Path=/${domain}` },
      }),
      source,
    );
    assert.equal(jar.find('serviceToken'), 'fixture-service-token');
    assert.match(jar.header(source), /serviceToken=/);
    assert.equal(jar.header(new URL('https://account.xiaomi.com/pass')), '');
    assert.equal(jar.header(new URL('https://mijia.tech.evil.example/sts')), '');
    assert.equal(
      jar.header(new URL('https://api.mijia.tech/app')).includes('serviceToken='),
      Boolean(domain),
    );
  }
});
