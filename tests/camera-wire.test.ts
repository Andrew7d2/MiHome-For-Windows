import assert from 'node:assert/strict';
import test from 'node:test';
import {
  address16,
  decodeAddress16,
  encodeUid,
  frame,
  parseFrame,
  ReceiveWindow,
  MessageStream,
  message,
  publicIPv4,
  sessionLink,
  relayServers,
} from '../electron/camera-wire';

test('relay init decoding accepts public server lists and rejects malformed input', () => {
  assert.deepEqual(relayServers('EIHGFEAELEJAHKJIENHHFKFKGPMHGENA'), ['8.8.8.8', '1.1.1.1']);
  assert.deepEqual(relayServers('EIHGFEAELEJAHKJIENHHFKFKGPMHGENA:extra'), ['8.8.8.8', '1.1.1.1']);
  for (const bad of ['', 'A', 'QQ', 'AB', 'A'.repeat(4098)]) assert.throws(() => relayServers(bad));
});

test('wire frames reject truncated, trailing and oversized datagrams', () => {
  assert.equal(
    frame(0x67, encodeUid('TEST-16909060-ABCDE')).toString('hex'),
    'f16700145445535400000000010203044142434445000000',
  );
  assert.deepEqual(parseFrame(Buffer.from('f1300000', 'hex')), {
    type: 0x30,
    body: Buffer.alloc(0),
  });
  for (const hex of ['f1300001', 'f130000000', '00300000', 'f1'])
    assert.equal(parseFrame(Buffer.from(hex, 'hex')), undefined);
  assert.equal(parseFrame(Buffer.alloc(65536)), undefined);
  for (const uid of ['TEST-4294967296-ABCDE', 'TEST--ABCDE', 'TOOLONGGG-1-AB', 'TEST-1-A-B'])
    assert.throws(() => encodeUid(uid));
});

test('address formats preserve endian conventions and reject non-public relay destinations', () => {
  const bytes = address16({ address: '1.2.3.4', port: 32100 });
  assert.equal(bytes.toString('hex'), '0002647d040302010000000000000000');
  assert.deepEqual(decodeAddress16(bytes), { address: '1.2.3.4', port: 32100 });
  for (const ip of [
    '127.0.0.1',
    '0.0.0.0',
    '10.1.2.3',
    '100.64.0.1',
    '169.254.1.1',
    '172.16.0.1',
    '192.0.2.1',
    '192.168.1.1',
    '198.18.0.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
  ])
    assert.equal(publicIPv4(ip), false, ip);
  assert.equal(publicIPv4('8.8.8.8'), true);
});

test('receive windows order and deduplicate across sequence wrap and bound gaps', () => {
  const window = new ReceiveWindow(65534, 8);
  assert.deepEqual(window.push(65535, Buffer.from('b')), []);
  assert.deepEqual(window.push(0, Buffer.from('c')), []);
  assert.deepEqual(
    window.push(65534, Buffer.from('a')).map((value) => value.toString()),
    ['a', 'b', 'c'],
  );
  assert.deepEqual(window.push(65535, Buffer.from('duplicate')), []);
  assert.throws(() => window.push(100, Buffer.from('far')));
});

test('command messages reassemble split headers and several messages with bounded lengths', () => {
  const stream = new MessageStream(32);
  assert.deepEqual(stream.push(Buffer.from('0000', 'hex')), []);
  assert.deepEqual(
    stream.push(Buffer.from('00040000010100000003616263', 'hex')).map((x) => x.toString('hex')),
    ['00000101', '616263'],
  );
  assert.equal(message(Buffer.from('abc')).toString('hex'), '00000003616263');
  assert.throws(() => stream.push(Buffer.from('ffffffff', 'hex')));
});

test('fragmented video frames retain their complete payload across frame boundaries', () => {
  const first = Buffer.alloc(1024 * 1024, 0xa5);
  const second = Buffer.from('next frame');
  const stream = new MessageStream(first.length);
  const bytes = Buffer.concat([message(first), message(second)]);
  const frames: Buffer[] = [];
  for (let i = 0; i < bytes.length; i += 1000)
    frames.push(...stream.push(bytes.subarray(i, i + 1000)));
  assert.deepEqual(frames, [first, second]);
});

test('link replies preserve the peer session and encode both address forms', () => {
  const request = Buffer.alloc(88);
  request[0] = 0xa1;
  request[1] = 1;
  Buffer.from('01020304', 'hex').copy(request, 4);
  encodeUid('TEST-1-ABCDE').copy(request, 20);
  address16({ address: '8.8.4.4', port: 4567 }).copy(request, 40);
  const reply = sessionLink(request, encodeUid('TEST-1-ABCDE'), {
    address: '192.168.1.9',
    port: 12345,
  });
  assert.equal(reply[1], 2);
  assert.deepEqual(reply.subarray(4, 56), request.subarray(4, 56));
  assert.equal(reply.subarray(56, 64).toString('hex'), 'feffffff04030201');
  assert.equal(reply.subarray(80).toString('hex'), '020011d708080404');
  assert.throws(() =>
    sessionLink(request, encodeUid('TEST-2-ABCDE'), { address: '1.1.1.1', port: 1 }),
  );
});
