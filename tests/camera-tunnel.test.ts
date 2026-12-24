import assert from 'node:assert/strict';
import test from 'node:test';
import dgram, { type RemoteInfo, type Socket } from 'node:dgram';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createCameraTunnelOpener, routedLocalAddress } from '../electron/camera-tunnel';
import {
  cameraSharedKey,
  decodeCameraCommand,
  encodeCameraCommand,
} from '../electron/camera-crypto';
import {
  ackFrame,
  command,
  dataFrame,
  decodeAddress16,
  frame,
  message,
  parseFrame,
} from '../electron/camera-wire';

const secret = '77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a';
const publicKey = 'de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f';
const key = cameraSharedKey(secret, publicKey);
const source = `xiaomi://192.168.1.77?local=1&vendor=cs2&client_private=${secret}&device_public=${publicKey}&client_public=${publicKey}&sign=fixture&subtype=3&channel=2&audio=0`;

async function udp() {
  const socket = dgram.createSocket('udp4');
  socket.bind(0, '127.0.0.1');
  await once(socket, 'listening');
  return socket;
}

test('route probe uses the system-selected local address for the destination without sending a packet', async () => {
  const socket = await udp();
  try {
    let packets = 0;
    socket.on('message', () => packets++);
    assert.equal(
      await routedLocalAddress(
        { address: '127.0.0.1', port: socket.address().port },
        new AbortController().signal,
      ),
      '127.0.0.1',
    );
    await delay(25);
    assert.equal(packets, 0);
    await assert.rejects(
      routedLocalAddress(
        { address: '127.0.0.1', port: socket.address().port },
        AbortSignal.abort(),
      ),
      /取消/,
    );
  } finally {
    socket.close();
  }
});

function until(
  socket: Socket,
  predicate: (bytes: Buffer, peer: RemoteInfo) => boolean,
  timeout = 2500,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('message', listener);
      reject(new Error('fixture timeout'));
    }, timeout);
    const listener = (bytes: Buffer, peer: RemoteInfo) => {
      if (predicate(bytes, peer)) {
        clearTimeout(timer);
        socket.off('message', listener);
        resolve(bytes);
      }
    };
    socket.on('message', listener);
  });
}

// Route production destinations through real local datagrams without relaxing validation.
function network(routes: Map<string, Socket>) {
  const sockets: Socket[] = [];
  const destinations: string[] = [];
  const factory = () => {
    const socket = dgram.createSocket('udp4');
    sockets.push(socket);
    const originalSend = socket.send.bind(socket);
    socket.send = ((
      bytes: Buffer,
      port: number,
      address: string,
      callback?: (error: Error | null) => void,
    ) => {
      const remote = routes.get(`${address}:${port}`);
      destinations.push(`${address}:${port}`);
      if (!remote && address !== '127.0.0.1') {
        callback?.(new Error('unconfigured fixture endpoint'));
        return;
      }
      return originalSend(
        bytes,
        remote ? remote.address().port : port,
        remote ? '127.0.0.1' : address,
        callback,
      );
    }) as Socket['send'];
    const emit = socket.emit.bind(socket);
    socket.emit = ((event: string | symbol, ...args: unknown[]) => {
      if (event === 'message') {
        const info = args[1] as RemoteInfo;
        for (const [endpoint, remote] of routes)
          if (info.port === remote.address().port) {
            const [address, port] = endpoint.split(':');
            args[1] = { ...info, address, port: Number(port) };
            break;
          }
      }
      return emit(event, ...args);
    }) as Socket['emit'];
    return socket;
  };
  return { factory, sockets, destinations };
}

test('an explicit UDP send failure ends an unreachable LAN handshake before the normal timeout', async () => {
  const wire = network(new Map());
  const started = Date.now();
  await assert.rejects(
    createCameraTunnelOpener(wire.factory)(source, new AbortController().signal),
    /局域网发送失败/,
  );
  assert.ok(Date.now() - started < 3000);
  assert.deepEqual(wire.destinations, ['192.168.1.77:32108']);
});

async function helperHandshake(helper: Socket, url: string) {
  const port = Number(new URL(url).port);
  const punched = until(helper, (bytes) => bytes[1] === 0x41);
  helper.send(frame(0x30), port, '127.0.0.1');
  const packet = await punched;
  assert.ok(packet.length >= 16);
  const ready = until(helper, (bytes) => bytes[1] === 0x42);
  helper.send(packet, port, '127.0.0.1');
  await ready;
  return port;
}

test(
  'LAN bridge authenticates, correlates retries and validates encrypted PTZ responses',
  { timeout: 12000 },
  async () => {
    const camera = await udp(),
      helper = await udp(),
      attacker = await udp();
    const wire = network(new Map([['192.168.1.77:32108', camera]]));
    let cameraPeer: RemoteInfo | undefined;
    let firstAuth = true,
      ptzCount = 0,
      pendingPtz: Buffer | undefined;
    const authSequences: number[] = [];
    camera.on('message', (bytes, info) => {
      cameraPeer = info;
      const parsed = parseFrame(bytes);
      if (!parsed) return;
      if (parsed.type === 0x30) camera.send(frame(0x41, Buffer.alloc(20)), info.port, info.address);
      if (parsed.type === 0x41) camera.send(frame(0x42, Buffer.alloc(20)), info.port, info.address);
      if (parsed.type !== 0xd0) return;
      const sequence = bytes.readUInt16BE(6),
        type = bytes.readUInt32BE(12);
      if (type === 0x100) {
        authSequences.push(sequence);
        if (firstAuth) {
          firstAuth = false;
          camera.send(ackFrame(2, [sequence]), info.port, info.address);
          return;
        }
        camera.send(ackFrame(0, [sequence]), info.port, info.address);
        camera.send(
          dataFrame(0, 0, command(0x101, Buffer.from('{"result":"success"}'))),
          info.port,
          info.address,
        );
      } else if (type === 0x1001) {
        const decoded = decodeCameraCommand(bytes.subarray(16), key);
        assert.equal(decoded.readUInt32BE(), 0x112);
        assert.deepEqual(JSON.parse(decoded.subarray(4).toString()), { operation: 1 });
        ptzCount++;
        pendingPtz = bytes;
        camera.send(ackFrame(0, [sequence]), info.port, info.address);
      }
    });
    const controller = new AbortController();
    const open = createCameraTunnelOpener(wire.factory);
    let tunnel: Awaited<ReturnType<typeof open>> | undefined;
    try {
      tunnel = await open(source, controller.signal);
      assert.equal(tunnel.route, 'lan');
      const url = new URL(tunnel.source);
      assert.equal(url.hostname, '127.0.0.1');
      assert.equal(url.searchParams.get('transport'), 'udp');
      assert.equal(url.searchParams.get('subtype'), '3');
      assert.equal(url.searchParams.get('channel'), '2');
      assert.equal(url.searchParams.has('local'), false);
      const port = await helperHandshake(helper, tunnel.source);
      const authAck = until(helper, (bytes) => bytes[1] === 0xd1 && bytes[5] === 0);
      const authReply = until(helper, (bytes) => bytes[1] === 0xd0 && bytes[5] === 0);
      const auth = dataFrame(0, 0, command(0x100, Buffer.from('{"sign":"fixture"}')));
      helper.send(auth, port, '127.0.0.1');
      await delay(100);
      assert.equal(authSequences.length, 1);
      await authAck;
      const reply = await authReply;
      helper.send(ackFrame(0, [reply.readUInt16BE(6)]), port, '127.0.0.1');
      assert.ok(authSequences.length >= 2);
      assert.equal(new Set(authSequences).size, 1);
      helper.send(auth, port, '127.0.0.1');
      await delay(50);
      assert.equal(
        authSequences.length,
        2,
        'duplicate local request must not become a new upstream command',
      );
      let moved = false;
      const move = tunnel.move('left').then(() => {
        moved = true;
      });
      while (!pendingPtz) await delay(10);
      await delay(100);
      assert.equal(moved, false, 'wire ACK alone cannot confirm movement');
      const response = Buffer.alloc(4);
      response.writeUInt32BE(0x113);
      const encoded = command(
        0x1001,
        encodeCameraCommand(Buffer.concat([response, Buffer.from('{"ret":0}\0')]), key),
      );
      camera.send(dataFrame(0, 1, encoded), cameraPeer!.port, cameraPeer!.address);
      await move;
      assert.equal(ptzCount, 1);
      const media = until(helper, (bytes) => bytes[1] === 0xd0 && bytes[5] === 2);
      attacker.send(dataFrame(2, 0, Buffer.from('bad')), cameraPeer!.port, '127.0.0.1');
      camera.send(Buffer.from('f1d00004d102', 'hex'), cameraPeer!.port, cameraPeer!.address);
      const video = Buffer.alloc(40);
      video.writeUInt32LE(8);
      video.writeUInt32LE(4, 4);
      const payload = message(video);
      camera.send(dataFrame(2, 1, payload.subarray(20)), cameraPeer!.port, cameraPeer!.address);
      camera.send(dataFrame(2, 0, payload.subarray(0, 20)), cameraPeer!.port, cameraPeer!.address);
      const mediaPacket = await media;
      assert.deepEqual(mediaPacket.subarray(8), payload);
      controller.abort();
      await delay(30);
      for (const socket of wire.sockets) assert.throws(() => socket.address());
      await assert.rejects(tunnel.move('left'));
    } finally {
      tunnel?.close();
      camera.close();
      helper.close();
      attacker.close();
    }
  },
);

test('aborting LAN negotiation closes every socket promptly', { timeout: 2000 }, async () => {
  const camera = await udp();
  const wire = network(new Map([['192.168.1.77:32108', camera]]));
  const controller = new AbortController();
  const pending = createCameraTunnelOpener(wire.factory)(source, controller.signal);
  await delay(30);
  controller.abort();
  await assert.rejects(pending, /取消|关闭/);
  await delay(20);
  for (const socket of wire.sockets) assert.throws(() => socket.address());
  camera.close();
});

async function connectedFixture(otherLensActive = () => false) {
  const camera = await udp(),
    helper = await udp();
  const wire = network(new Map([['192.168.1.77:32108', camera]]));
  let peer: RemoteInfo | undefined,
    responseSequence = 1;
  const controls: { sequence: number; operation: number }[] = [];
  const stopCommand = command(0x1001, encodeCameraCommand(Buffer.from('00000103', 'hex'), key));
  let videoStops = 0;
  const deliver = (bytes: Buffer) => {
    assert.ok(peer);
    camera.send(bytes, peer.port, peer.address);
  };
  camera.on('message', (bytes, info) => {
    peer = info;
    if (bytes[1] === 0x30) deliver(frame(0x41, Buffer.alloc(20)));
    else if (bytes[1] === 0x41) deliver(frame(0x42, Buffer.alloc(20)));
    else if (bytes[1] === 0xd0) {
      const sequence = bytes.readUInt16BE(6);
      if (bytes.readUInt32BE(12) === 0x100) {
        deliver(ackFrame(0, [sequence]));
        deliver(dataFrame(0, 0, command(0x101, Buffer.from('{"result":"success"}'))));
      } else {
        const clear = decodeCameraCommand(bytes.subarray(16), key);
        if (clear.readUInt32BE() === 0x103) {
          videoStops++;
          deliver(ackFrame(0, [sequence]));
          return;
        }
        assert.equal(clear.readUInt32BE(), 0x112);
        controls.push({ sequence, operation: JSON.parse(clear.subarray(4).toString()).operation });
      }
    }
  });
  const controller = new AbortController();
  const tunnel = await createCameraTunnelOpener(wire.factory)(
    source,
    controller.signal,
    otherLensActive,
  );
  const port = await helperHandshake(helper, tunnel.source);
  helper.on('message', (bytes) => {
    if (bytes[1] === 0xd0)
      helper.send(ackFrame(bytes[5], [bytes.readUInt16BE(6)]), port, '127.0.0.1');
  });
  const auth = until(helper, (bytes) => bytes[1] === 0xd0);
  helper.send(dataFrame(0, 0, command(0x100, Buffer.from('{}'))), port, '127.0.0.1');
  await auth;
  const waitControl = async (count: number) => {
    const deadline = Date.now() + 2000;
    while (controls.length < count && Date.now() < deadline) await delay(10);
    assert.ok(controls.length >= count, 'control request must reach the camera');
  };
  const response = (ret: number) => {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32BE(0x113);
    const packet = dataFrame(
      0,
      responseSequence++,
      command(
        0x1001,
        encodeCameraCommand(Buffer.concat([bytes, Buffer.from(JSON.stringify({ ret }))]), key),
      ),
    );
    deliver(packet);
    return packet;
  };
  return {
    tunnel,
    camera,
    helper,
    wire,
    deliver,
    controls,
    waitControl,
    response,
    stopMedia: async (sequence: number) => {
      const ack = until(helper, (bytes) => bytes[1] === 0xd1 && bytes.readUInt16BE(8) === sequence);
      helper.send(dataFrame(0, sequence, stopCommand), port, '127.0.0.1');
      await ack;
      return videoStops;
    },
    controller,
    close: () => {
      tunnel.close();
      camera.close();
      helper.close();
    },
  };
}

test('decoder teardown cannot send an unscoped video stop while the sibling lens is active', async () => {
  let sibling = true;
  const fixture = await connectedFixture(() => sibling);
  try {
    assert.equal(await fixture.stopMedia(1), 0);
    assert.equal(await fixture.stopMedia(1), 0);
    sibling = false;
    assert.equal(await fixture.stopMedia(2), 1);
  } finally {
    fixture.close();
  }
});

test('remote disconnect notifies playback and releases the transport', async () => {
  const fixture = await connectedFixture();
  try {
    fixture.deliver(frame(0xf1));
    const reason = await Promise.race([
      fixture.tunnel.closed,
      delay(1000).then(() => {
        throw new Error('close notification missing');
      }),
    ]);
    assert.match(reason.message, /关闭视频连接/);
    await assert.rejects(fixture.tunnel.move('left'), /关闭视频连接/);
  } finally {
    fixture.close();
  }
});

test('periodic camera status never fills the decoder login-response queue', async () => {
  const fixture = await connectedFixture();
  try {
    let forwardedControls = 0;
    fixture.helper.on('message', (bytes) => {
      if (bytes[1] === 0xd0 && bytes[5] === 0) forwardedControls++;
    });
    for (let i = 1; i <= 12; i++) {
      const status = Buffer.alloc(4);
      status.writeUInt32BE(0x401);
      fixture.deliver(
        dataFrame(
          0,
          i,
          command(
            0x1001,
            encodeCameraCommand(Buffer.concat([status, Buffer.from('{"status":0}')]), key),
          ),
        ),
      );
    }
    const received = until(fixture.helper, (bytes) => bytes[1] === 0xd0 && bytes[5] === 2);
    const video = Buffer.alloc(40);
    video.writeUInt32LE(8);
    fixture.deliver(dataFrame(2, 0, message(video)));
    await received;
    assert.equal(forwardedControls, 0);
  } finally {
    fixture.close();
  }
});

test(
  'closing and aborting flush one camera disconnect before releasing sockets',
  { timeout: 6000 },
  async () => {
    for (const abortFirst of [false, true]) {
      const fixture = await connectedFixture();
      try {
        let closes = 0;
        fixture.camera.on('message', (bytes) => {
          if (bytes[1] === 0xf1) closes++;
        });
        const closed = until(fixture.camera, (bytes) => bytes[1] === 0xf1, 500);
        if (abortFirst) fixture.controller.abort();
        fixture.tunnel.close();
        fixture.controller.abort();
        await closed;
        await delay(30);
        assert.equal(closes, 1);
        for (const socket of fixture.wire.sockets) assert.throws(() => socket.address());
      } finally {
        fixture.close();
      }
    }
  },
);

test(
  'single-step stop cancels queued steps and suppresses retries without sending an unverified motor operation',
  { timeout: 6000 },
  async () => {
    const fixture = await connectedFixture();
    try {
      const left = fixture.tunnel.move('left');
      await fixture.waitControl(1);
      const right = fixture.tunnel.move('right').then(
        () => 'resolved',
        () => 'cancelled',
      );
      await fixture.tunnel.move('stop');
      assert.equal(await right, 'cancelled');
      await delay(650);
      assert.equal(fixture.controls.filter((value) => value.operation === 1).length, 1);
      assert.deepEqual(
        fixture.controls.map((value) => value.operation),
        [1],
      );
      fixture.deliver(ackFrame(0, [fixture.controls[0].sequence]));
      fixture.response(0);
      await left;
      const count = fixture.controls.length;
      const up = fixture.tunnel.move('up');
      await fixture.waitControl(count + 1);
      fixture.deliver(ackFrame(0, [fixture.controls[count].sequence]));
      fixture.response(-1);
      await assert.rejects(up, /未接受/);
      const down = fixture.tunnel.move('down');
      await fixture.waitControl(count + 2);
      fixture.tunnel.close();
      await assert.rejects(down, /关闭/);
      await delay(30);
      for (const socket of fixture.wire.sockets) assert.throws(() => socket.address());
    } finally {
      fixture.close();
    }
  },
);

test(
  'a lost movement response disables further uncertain controls while stop and media stay usable',
  { timeout: 7000 },
  async () => {
    const fixture = await connectedFixture();
    try {
      const left = fixture.tunnel.move('left');
      const rejected = assert.rejects(left, /超时/);
      await fixture.waitControl(1);
      fixture.deliver(ackFrame(0, [fixture.controls[0].sequence]));
      await fixture.tunnel.move('stop');
      await rejected;
      assert.equal(fixture.controls.filter((value) => value.operation === 1).length, 1);
      assert.equal(fixture.controls.length, 1);
      for (const socket of fixture.wire.sockets) assert.ok(socket.address());
      const media = until(fixture.helper, (bytes) => bytes[1] === 0xd0 && bytes[5] === 2);
      const body = Buffer.alloc(40);
      body.writeUInt32LE(8);
      body.writeUInt32LE(4, 4);
      fixture.deliver(dataFrame(2, 0, message(body)));
      await media;
      fixture.response(0);
      await assert.rejects(fixture.tunnel.move('right'), /重新连接/);
      await fixture.tunnel.move('stop');
    } finally {
      fixture.close();
    }
  },
);

test(
  'large media is fragmented below runtime datagram limit and malformed media is never forwarded',
  { timeout: 5000 },
  async () => {
    const fixture = await connectedFixture();
    try {
      const body = Buffer.alloc(5032, 0x5a);
      body.writeUInt32LE(5000);
      body.writeUInt32LE(4, 4);
      const expected = message(body),
        parts = new Map<number, Buffer>();
      const received = new Promise<void>((resolve) =>
        fixture.helper.on('message', (bytes) => {
          if (bytes[1] !== 0xd0 || bytes[5] !== 2) return;
          assert.ok(bytes.length <= 1200);
          parts.set(bytes.readUInt16BE(6), bytes.subarray(8));
          if (
            Array.from(parts.values()).reduce((sum, part) => sum + part.length, 0) >=
            expected.length
          )
            resolve();
        }),
      );
      fixture.deliver(dataFrame(2, 0, expected));
      await received;
      assert.deepEqual(
        Buffer.concat([...parts.entries()].sort(([a], [b]) => a - b).map(([, bytes]) => bytes)),
        expected,
      );
      const before = parts.size;
      fixture.deliver(dataFrame(2, 1, message(Buffer.from('too short'))));
      await delay(60);
      assert.equal(parts.size, before, 'invalid media must not reach runtime');
      await assert.rejects(fixture.tunnel.move('left'), /异常/);
    } finally {
      fixture.close();
    }
  },
);

test(
  'relay retains per-server tokens, opens the session NAT mapping and bridges linked traffic',
  { timeout: 12000 },
  async () => {
    const servers = [await udp(), await udp()],
      relay = await udp(),
      control = await udp(),
      session = await udp(),
      helper = await udp();
    const routes = new Map([
      ['8.8.8.8:32100', servers[0]],
      ['1.1.1.1:32100', servers[1]],
      ['9.9.9.9:26001', relay],
      ['9.9.9.9:25000', control],
      ['9.9.9.9:28001', session],
    ]);
    const wire = network(routes),
      registration = new Map<string, number>();
    const uid = Buffer.from('5445535400000000010203044142434445000000', 'hex');
    const tokens = [Buffer.from('aabbccdd', 'hex'), Buffer.from('11223344', 'hex')];
    const sessionToken = Buffer.from('f1e2d3c4', 'hex');
    const link = Buffer.from(
      'a101003010203040' +
        '11'.repeat(12) +
        uid.toString('hex') +
        '0002c3d4080408080000000000000000' +
        '00'.repeat(32),
      'hex',
    );
    let sessionRequests = 0,
      linkReplies = 0,
      authRequests = 0,
      readySent = false;
    let sessionPeer: RemoteInfo | undefined;
    const ports = new Set<number>();
    servers.forEach((server, index) =>
      server.on('message', (bytes, peer) => {
        ports.add(peer.port);
        if (bytes[1] === 0x67) {
          assert.deepEqual(bytes.subarray(4), uid);
          server.send(
            frame(
              0x82,
              Buffer.concat([
                Buffer.from('00029165090909090000000000000000', 'hex'),
                tokens[index],
              ]),
            ),
            peer.port,
            peer.address,
          );
        } else if (bytes[1] === 0x80) {
          assert.equal(bytes.length, 44);
          assert.deepEqual(bytes.subarray(4, 24), uid);
          assert.equal(bytes.subarray(24, 40).toString('hex'), '0002616d090909090000000000000000');
          assert.deepEqual(bytes.subarray(40), sessionToken);
        }
      }),
    );
    relay.on('message', (bytes, peer) => {
      ports.add(peer.port);
      if (bytes[1] === 0x83) {
        assert.equal(bytes.length, 32, 'registration has four trailing zero bytes');
        assert.deepEqual(bytes.subarray(8, 28), uid);
        assert.equal(bytes.subarray(28).toString('hex'), '00000000');
        const token = bytes.subarray(4, 8).toString('hex');
        registration.set(token, (registration.get(token) ?? 0) + 1);
      } else if (
        bytes[1] === 0x70 &&
        tokens.every((token) => (registration.get(token.toString('hex')) ?? 0) >= 4)
      ) {
        relay.send(frame(0x71), peer.port, peer.address);
      }
    });
    control.on('message', (bytes, peer) => {
      ports.add(peer.port);
      assert.equal(bytes[1], 0x72);
      control.send(
        frame(0x73, Buffer.concat([sessionToken, Buffer.from('6d610000', 'hex')])),
        peer.port,
        peer.address,
      );
    });
    session.on('message', (bytes, peer) => {
      ports.add(peer.port);
      sessionPeer = peer;
      if (bytes[1] === 0x83) {
        assert.equal(bytes.length, 32);
        assert.deepEqual(bytes.subarray(4, 8), sessionToken);
        assert.deepEqual(bytes.subarray(8, 28), uid);
        if (++sessionRequests < 2) return;
        if (readySent) return;
        readySent = true;
        session.send(frame(0x28, link), peer.port, peer.address);
        session.send(frame(0x84), peer.port, peer.address);
      } else if (bytes[1] === 0x28) {
        assert.equal(bytes.length, 92);
        assert.equal(bytes[5], 2);
        assert.deepEqual(bytes.subarray(8, 60), link.subarray(4, 56));
        assert.equal(bytes.subarray(60, 68).toString('hex'), 'feffffff40302010');
        assert.equal(
          decodeAddress16(bytes.subarray(68, 84)).address,
          '10.42.0.7',
          'session advertises the selected route rather than the first adapter',
        );
        assert.equal(bytes.subarray(84).toString('hex'), '0200d4c308080408');
        linkReplies++;
      } else if (bytes[1] === 0xd0) {
        assert.equal(bytes.readUInt32BE(12), 0x100);
        authRequests++;
        session.send(ackFrame(0, [bytes.readUInt16BE(6)]), peer.port, peer.address);
        session.send(
          dataFrame(0, 0, command(0x101, Buffer.from('{"result":"success"}'))),
          peer.port,
          peer.address,
        );
      }
    });
    const controller = new AbortController(),
      open = createCameraTunnelOpener(wire.factory, async (peer) => {
        assert.deepEqual(peer, { address: '9.9.9.9', port: 28001 });
        return '10.42.0.7';
      });
    let tunnel: Awaited<ReturnType<typeof open>> | undefined;
    try {
      const remote =
        source.replace('local=1', 'local=0') +
        '&p2p_id=TEST-16909060-ABCDE&init_string=EIHGFEAELEJAHKJIENHHFKFKGPMHGENA';
      tunnel = await open(remote, controller.signal);
      assert.equal(tunnel.route, 'relay');
      assert.ok(!wire.destinations.some((value) => value.startsWith('192.168.')));
      const port = await helperHandshake(helper, tunnel.source);
      const reply = until(helper, (bytes) => bytes[1] === 0xd0);
      helper.send(
        dataFrame(0, 0, command(0x100, Buffer.from('{"sign":"fixture"}'))),
        port,
        '127.0.0.1',
      );
      const response = await reply;
      helper.send(ackFrame(0, [response.readUInt16BE(6)]), port, '127.0.0.1');
      session.send(frame(0x28, link), sessionPeer!.port, sessionPeer!.address);
      await delay(30);
      assert.equal(authRequests, 1);
      assert.equal(linkReplies, 2);
      assert.equal(
        ports.size,
        1,
        'rendezvous, relay registration and session must share one UDP socket',
      );
      assert.ok(sessionRequests >= 2);
      for (const name of ['local', 'p2p_id', 'init_string'])
        assert.equal(new URL(tunnel.source).searchParams.has(name), false);
      controller.abort();
      await delay(30);
      for (const socket of wire.sockets) assert.throws(() => socket.address());
    } finally {
      tunnel?.close();
      for (const socket of [...servers, relay, control, session, helper]) socket.close();
    }
  },
);

async function gatedRelayFixture() {
  const servers = [await udp(), await udp()],
    relay = await udp(),
    control = await udp(),
    session = await udp();
  const routes = new Map([
    ['8.8.8.8:32100', servers[0]],
    ['1.1.1.1:32100', servers[1]],
    ['9.9.9.9:26001', relay],
    ['9.9.9.9:25000', control],
    ['9.9.9.9:28001', session],
  ]);
  const wire = network(routes);
  const discoveries = new Map<number, Buffer>(),
    sessions = new Map<number, RemoteInfo>(),
    linked = new Set<number>();
  const token = Buffer.from('aabbccdd', 'hex');
  for (const server of servers)
    server.on('message', (bytes, peer) => {
      if (bytes[1] !== 0x67) return;
      discoveries.set(peer.port, Buffer.from(bytes.subarray(4)));
      server.send(
        frame(0x82, Buffer.concat([Buffer.from('00029165090909090000000000000000', 'hex'), token])),
        peer.port,
        peer.address,
      );
    });
  relay.on('message', (bytes, peer) => {
    if (bytes[1] === 0x70) relay.send(frame(0x71), peer.port, peer.address);
  });
  control.on('message', (bytes, peer) => {
    if (bytes[1] === 0x72)
      control.send(
        frame(0x73, Buffer.concat([token, Buffer.from('6d610000', 'hex')])),
        peer.port,
        peer.address,
      );
  });
  session.on('message', (bytes, peer) => {
    if (bytes[1] === 0x83) sessions.set(peer.port, peer);
    else if (bytes[1] === 0x28) linked.add(peer.port);
    else if (bytes[1] === 0xe0) session.send(frame(0xe1), peer.port, peer.address);
  });
  return {
    wire,
    routes,
    servers,
    relay,
    session,
    discoveries,
    sessions,
    linked,
    remote:
      source.replace('local=1', 'local=0') +
      '&p2p_id=TEST-16909060-ABCDE&init_string=EIHGFEAELEJAHKJIENHHFKFKGPMHGENA',
    establish(peer: RemoteInfo) {
      const uid = discoveries.get(peer.port);
      assert.ok(uid);
      const link = Buffer.from(
        'a101003010203040' +
          '11'.repeat(12) +
          uid.toString('hex') +
          '0002c3d4080408080000000000000000' +
          '00'.repeat(32),
        'hex',
      );
      session.send(frame(0x28, link), peer.port, peer.address);
      session.send(frame(0x84), peer.port, peer.address);
    },
    close() {
      for (const socket of [...servers, relay, control, session]) socket.close();
    },
  };
}

test(
  'LAN send failure falls back immediately and one failed rendezvous leaves the other usable',
  { timeout: 5000 },
  async () => {
    const fixture = await gatedRelayFixture();
    fixture.routes.delete('8.8.8.8:32100');
    const controller = new AbortController();
    const open = createCameraTunnelOpener(fixture.wire.factory, async () => '10.0.0.7');
    const request = until(fixture.session, (bytes) => bytes[1] === 0x83);
    const pending = open(fixture.remote.replace('local=0', 'local=1'), controller.signal);
    try {
      await request;
      fixture.establish([...fixture.sessions.values()][0]);
      const result = await pending;
      assert.equal(result.route, 'relay');
      assert.equal(
        fixture.wire.destinations.filter((endpoint) => endpoint === '192.168.1.77:32108').length,
        1,
      );
      assert.ok(fixture.wire.destinations.includes('8.8.8.8:32100'));
      assert.ok(fixture.wire.destinations.includes('1.1.1.1:32100'));
    } finally {
      controller.abort();
      await Promise.allSettled([pending]);
      await delay(30);
      fixture.close();
    }
  },
);

test(
  'relay registration refreshes stale discovery and keeps every fresh server token',
  { timeout: 8000 },
  async () => {
    const fixture = await gatedRelayFixture(),
      stale = await udp(),
      attacker = await udp();
    fixture.routes.set('9.9.9.9:26002', stale);
    fixture.routes.set('4.4.4.4:25000', attacker);
    const queries = [0, 0],
      tokens = [Buffer.from('aabbccdd', 'hex'), Buffer.from('11223344', 'hex')],
      freshRegistrations = new Map<string, number>();
    let staleHellos = 0,
      staleRegistrationsAfterRefresh = 0;
    fixture.servers.forEach((server, index) => {
      server.removeAllListeners('message');
      server.on('message', (bytes, peer) => {
        if (bytes[1] !== 0x67) return;
        fixture.discoveries.set(peer.port, Buffer.from(bytes.subarray(4)));
        const fresh = ++queries[index] > 1;
        if (fresh) stale.send(frame(0x71), peer.port, peer.address);
        server.send(
          frame(
            0x82,
            Buffer.concat([
              Buffer.from(
                fresh ? '00029165090909090000000000000000' : '00029265090909090000000000000000',
                'hex',
              ),
              fresh ? tokens[index] : Buffer.from('55667788', 'hex'),
            ]),
          ),
          peer.port,
          peer.address,
        );
      });
    });
    stale.on('message', (bytes, peer) => {
      if (bytes[1] === 0x83 && queries.some((count) => count > 1)) staleRegistrationsAfterRefresh++;
      if (bytes[1] === 0x70) {
        staleHellos++;
        attacker.send(frame(0x71), peer.port, peer.address);
      }
    });
    fixture.relay.removeAllListeners('message');
    fixture.relay.on('message', (bytes, peer) => {
      if (bytes[1] === 0x83) {
        const token = bytes.subarray(4, 8).toString('hex');
        freshRegistrations.set(token, (freshRegistrations.get(token) ?? 0) + 1);
      } else if (
        bytes[1] === 0x70 &&
        tokens.every((token) => (freshRegistrations.get(token.toString('hex')) ?? 0) >= 4)
      )
        fixture.relay.send(frame(0x71), peer.port, peer.address);
    });
    const controller = new AbortController(),
      open = createCameraTunnelOpener(fixture.wire.factory);
    const sessionRequest = until(fixture.session, (bytes) => bytes[1] === 0x83, 6000);
    const pending = open(fixture.remote, controller.signal);
    pending.catch(() => {});
    try {
      await sessionRequest.catch(() => {
        assert.fail(
          'silent stale registration must rediscover a usable relay within the connection budget',
        );
      });
      const peer = [...fixture.sessions.values()][0];
      fixture.establish(peer);
      assert.equal((await pending).route, 'relay');
      assert.deepEqual(queries, [2, 2]);
      assert.ok(staleHellos > 0);
      assert.equal(
        staleRegistrationsAfterRefresh,
        0,
        'new discovery must discard stale registration tokens',
      );
      assert.deepEqual([...freshRegistrations.keys()].sort(), ['11223344', 'aabbccdd']);
      assert.ok([...freshRegistrations.values()].every((count) => count >= 4));
      assert.equal(
        fixture.wire.destinations.some((endpoint) => endpoint.startsWith('4.4.4.4:')),
        false,
        'an unknown relay ACK must never select a control server',
      );
      assert.equal(
        fixture.wire.sockets.length,
        2,
        'discovery refresh must reuse its existing UDP socket',
      );
    } finally {
      controller.abort();
      await Promise.allSettled([pending]);
      await delay(30);
      stale.close();
      attacker.close();
      fixture.close();
    }
  },
);

test(
  'same-UID lenses connect in parallel and a slow lens does not block the other',
  { timeout: 5000 },
  async () => {
    const fixture = await gatedRelayFixture(),
      helpers = [await udp(), await udp()];
    const open = createCameraTunnelOpener(fixture.wire.factory),
      controllers = [new AbortController(), new AbortController()];
    const pending: ReturnType<typeof open>[] = [];
    try {
      const firstRequest = until(fixture.session, (bytes) => bytes[1] === 0x83);
      pending.push(open(fixture.remote, controllers[0].signal));
      await firstRequest;
      const firstPeer = [...fixture.sessions.values()][0];
      const secondRequest = until(
        fixture.session,
        (bytes, peer) => bytes[1] === 0x83 && peer.port !== firstPeer.port,
      );
      pending.push(open(fixture.remote.replace('channel=2', 'channel=1'), controllers[1].signal));
      await secondRequest;
      assert.equal(fixture.discoveries.size, 2, 'both lenses start discovery without waiting');
      assert.equal(fixture.sessions.size, 2);
      assert.equal(fixture.linked.size, 0);
      const secondPeer = [...fixture.sessions.values()].find(
        (peer) => peer.port !== firstPeer.port,
      );
      assert.ok(secondPeer);
      fixture.establish(secondPeer);
      const second = await pending[1];
      assert.equal(
        fixture.linked.has(firstPeer.port),
        false,
        'the first lens can remain pending while the second is ready',
      );
      fixture.establish(firstPeer);
      const first = await pending[0];
      assert.equal(first.route, 'relay');
      assert.equal(second.route, 'relay');
      assert.notEqual(first.source, second.source);

      for (const [index, tunnel] of [first, second].entries()) {
        const port = await helperHandshake(helpers[index], tunnel.source);
        const received = until(helpers[index], (bytes) => bytes[1] === 0xd0 && bytes[5] === 2);
        const body = Buffer.alloc(40, index + 1);
        body.writeUInt32LE(8);
        body.writeUInt32LE(4, 4);
        const payload = message(body),
          peer = [firstPeer, secondPeer][index];
        fixture.session.send(dataFrame(2, 0, payload), peer.port, peer.address);
        const packet = await received;
        assert.deepEqual(packet.subarray(8), payload);
        helpers[index].send(ackFrame(2, [packet.readUInt16BE(6)]), port, '127.0.0.1');
      }
      assert.equal(fixture.linked.size, 2);
    } finally {
      controllers.forEach((controller) => controller.abort());
      await Promise.allSettled(pending);
      await delay(30);
      helpers.forEach((helper) => helper.close());
      fixture.close();
    }
  },
);

test('different-UID relay handshakes remain parallel', { timeout: 5000 }, async () => {
  const fixture = await gatedRelayFixture();
  const open = createCameraTunnelOpener(fixture.wire.factory),
    controllers = [new AbortController(), new AbortController()];
  const pending: ReturnType<typeof open>[] = [];
  try {
    const firstRequest = until(fixture.session, (bytes) => bytes[1] === 0x83);
    pending.push(open(fixture.remote, controllers[0].signal));
    await firstRequest;
    const secondRequest = until(
      fixture.session,
      (bytes) =>
        bytes[1] === 0x83 &&
        bytes.subarray(8, 28).toString('hex') !== '5445535400000000010203044142434445000000',
    );
    pending.push(
      open(
        fixture.remote.replace('TEST-16909060-ABCDE', 'TEST-16909061-ABCDE'),
        controllers[1].signal,
      ),
    );
    await secondRequest;
    assert.equal(fixture.discoveries.size, 2);
    assert.equal(fixture.sessions.size, 2);
    assert.equal(
      fixture.linked.size,
      0,
      'both negotiations reach the session before either is ready',
    );
    for (const peer of fixture.sessions.values()) fixture.establish(peer);
    const tunnels = await Promise.all(pending);
    assert.deepEqual(
      tunnels.map((tunnel) => tunnel.route),
      ['relay', 'relay'],
    );
  } finally {
    controllers.forEach((controller) => controller.abort());
    await Promise.allSettled(pending);
    await delay(30);
    fixture.close();
  }
});

test(
  'an already-aborted lens allocates no sockets while other same-UID lenses start independently',
  { timeout: 5000 },
  async () => {
    const fixture = await gatedRelayFixture();
    const open = createCameraTunnelOpener(fixture.wire.factory),
      controllers = [new AbortController(), new AbortController(), new AbortController()];
    const pending: ReturnType<typeof open>[] = [];
    try {
      const firstRequest = until(fixture.session, (bytes) => bytes[1] === 0x83);
      pending.push(open(fixture.remote, controllers[0].signal));
      await firstRequest;
      const firstPeer = [...fixture.sessions.values()][0];
      controllers[1].abort();
      pending.push(open(fixture.remote, controllers[1].signal));
      await assert.rejects(
        Promise.race([
          pending[1],
          delay(500).then(() => {
            throw new Error('pre-aborted lens did not settle promptly');
          }),
        ]),
        /取消|关闭/,
      );
      assert.equal(fixture.wire.sockets.length, 1, 'the pre-aborted lens allocates no socket');
      const nextRequest = until(
        fixture.session,
        (bytes, peer) => bytes[1] === 0x83 && peer.port !== firstPeer.port,
      );
      pending.push(open(fixture.remote, controllers[2].signal));
      await nextRequest;
      assert.equal(fixture.discoveries.size, 2);
      const nextPeer = [...fixture.sessions.values()].find((peer) => peer.port !== firstPeer.port);
      assert.ok(nextPeer);
      fixture.establish(nextPeer);
      assert.equal((await pending[2]).route, 'relay');
      fixture.establish(firstPeer);
      assert.equal((await pending[0]).route, 'relay');
    } finally {
      controllers.forEach((controller) => controller.abort());
      await Promise.allSettled(pending);
      await delay(30);
      fixture.close();
    }
  },
);

test(
  'aborting one parallel relay handshake does not cancel the other same-UID lens',
  { timeout: 5000 },
  async () => {
    const fixture = await gatedRelayFixture();
    const open = createCameraTunnelOpener(fixture.wire.factory),
      controllers = [new AbortController(), new AbortController()];
    const pending: ReturnType<typeof open>[] = [];
    try {
      const firstRequest = until(fixture.session, (bytes) => bytes[1] === 0x83);
      pending.push(open(fixture.remote, controllers[0].signal));
      await firstRequest;
      const firstPeer = [...fixture.sessions.values()][0];
      const nextRequest = until(
        fixture.session,
        (bytes, peer) => bytes[1] === 0x83 && peer.port !== firstPeer.port,
      );
      pending.push(open(fixture.remote, controllers[1].signal));
      await nextRequest;
      assert.equal(fixture.discoveries.size, 2);
      const cancelled = assert.rejects(pending[0], /取消|关闭/);
      controllers[0].abort();
      await cancelled;
      const nextPeer = [...fixture.sessions.values()].find((peer) => peer.port !== firstPeer.port);
      assert.ok(nextPeer);
      fixture.establish(nextPeer);
      assert.equal((await pending[1]).route, 'relay');
    } finally {
      controllers.forEach((controller) => controller.abort());
      await Promise.allSettled(pending);
      await delay(30);
      fixture.close();
    }
  },
);
