import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import { cameraPort, cameraRequest, parseCameraConnections } from '../electron/camera-transport';

test('native TCP table parsing keeps exact loopback endpoints, state and process identity', () => {
  const rows = parseCameraConnections(`
Active Connections
  Proto  Local Address          Foreign Address        State           PID
  TCP    127.0.0.1:1855         0.0.0.0:0              LISTENING       234
  TCP    127.0.0.1:1855         127.0.0.1:42001        ESTABLISHED     234
  TCP    127.0.0.1:42001        127.0.0.1:1855         ESTABLISHED     456
  TCP    127.0.0.11:1855        127.0.0.1:42001        ESTABLISHED     789
  TCP    [::1]:1855            [::1]:42001            ESTABLISHED     234
  TCP    127.0.0.1:1855         127.0.0.1:42002        TIME_WAIT       0
  TCP    127.0.0.1:1855         0.0.0.0:42001          ESTABLISHED     234
  TCP    127.0.0.1:1855         127.0.0.1:0            LISTENING       234
`);
  assert.deepEqual(rows, [
    { port: 1855, remotePort: 0, state: 'LISTENING', pid: 234 },
    { port: 1855, remotePort: 42001, state: 'ESTABLISHED', pid: 234 },
    { port: 42001, remotePort: 1855, state: 'ESTABLISHED', pid: 456 },
  ]);
  for (const invalid of [
    '  TCP 127.0.0.1:70000 0.0.0.0:0 LISTENING 234',
    '  TCP 127.0.0.1:1855 0.0.0.0:0 LISTENING 0',
    '  TCP 127.0.0.1:1855 0.0.0.0:0 LISTENING 9007199254740993',
  ])
    assert.throws(() => parseCameraConnections(invalid));
});

test('camera connections reject invalid identities, ports and pre-canceled requests', async () => {
  for (const pid of [0, -1, 1.2, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(cameraPort(pid, AbortSignal.timeout(100)));
    await assert.rejects(cameraRequest(1855, pid, '/', 'private', AbortSignal.timeout(100)));
  }
  for (const port of [0, -1, 65536, 1.2, NaN])
    await assert.rejects(
      cameraRequest(port, process.pid, '/', 'private', AbortSignal.timeout(100)),
    );
  const canceled = AbortSignal.abort();
  await assert.rejects(cameraPort(process.pid, canceled));
  await assert.rejects(cameraRequest(1855, process.pid, '/', 'private', canceled));
});

test(
  'port discovery allows a slow relay startup without costly ownership query delays',
  { skip: process.platform !== 'win32', timeout: 5000 },
  async () => {
    const server = createServer();
    const startup = setTimeout(() => server.listen(0, '127.0.0.1'), 600);
    try {
      const port = await cameraPort(process.pid, AbortSignal.timeout(3000));
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      assert.equal(port, address.port);
    } finally {
      clearTimeout(startup);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

test(
  'camera requests authenticate the connected process before sending any bytes',
  { skip: process.platform !== 'win32', timeout: 30_000 },
  async () => {
    const sockets = new Set<Socket>();
    let bytes = 0,
      requests = 0;
    const server = createServer((request, response) => {
      requests++;
      assert.equal(request.headers.authorization, 'Basic fixture');
      response.end('verified');
    });
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.on('data', (data) => {
        bytes += data.length;
      });
      socket.on('close', () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const port = address.port;
    try {
      await assert.rejects(
        cameraRequest(
          port,
          process.pid + 1,
          '/?client_private=fixture',
          'Basic fixture',
          AbortSignal.timeout(8000),
        ),
      );
      assert.equal(bytes, 0, 'A different process must receive no headers or private source');
      assert.equal(requests, 0);
      const response = await cameraRequest(
        port,
        process.pid,
        '/',
        'Basic fixture',
        AbortSignal.timeout(8000),
      );
      assert.equal(await response.text(), 'verified');
      assert.equal(requests, 1);
      bytes = 0;
      await assert.rejects(
        cameraRequest(
          port,
          process.pid + 1,
          '/?client_private=second',
          'Basic fixture',
          AbortSignal.timeout(8000),
        ),
      );
      assert.equal(bytes, 0, 'A later connection must not reuse the earlier ownership result');
      assert.equal(requests, 1);
      const abort = new AbortController();
      const pending = cameraRequest(port, process.pid, '/', 'Basic fixture', abort.signal);
      abort.abort();
      await assert.rejects(pending);
      assert.equal(requests, 1);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);
