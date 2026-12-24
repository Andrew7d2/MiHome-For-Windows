import { UserVisibleError } from '../shared/errors';
import dgram, { type Socket, type RemoteInfo } from 'node:dgram';
import { randomBytes } from 'node:crypto';
import { connect, isIP, type Socket as TcpSocket } from 'node:net';
import { cameraSharedKey, decodeCameraCommand, encodeCameraCommand } from './camera-crypto';
import {
  ackFrame,
  address16,
  command,
  dataFrame,
  decodeAddress16,
  encodeUid,
  frame,
  message,
  MessageStream,
  parseAck,
  parseFrame,
  publicIPv4,
  ReceiveWindow,
  relayServers,
  sessionLink,
  type CameraEndpoint,
} from './camera-wire';

export type CameraDirection = 'left' | 'right' | 'up' | 'down' | 'stop';
export interface CameraTunnel {
  source: string;
  closed: Promise<Error>;
  route: 'lan' | 'relay';
  close(): void;
  move(direction: CameraDirection): Promise<void>;
}

const cancelled = () => new UserVisibleError('摄像头连接已取消或关闭。');
const endpointKey = (peer: CameraEndpoint) => `${peer.address}:${peer.port}`;
const matches = (a: CameraEndpoint, b: CameraEndpoint) =>
  a.address === b.address && a.port === b.port;
const safeClose = (socket: Socket) => {
  try {
    socket.close();
  } catch {
    /* 已关闭 */
  }
};

class Resources {
  readonly closed: Promise<Error>;
  private notifyClosed!: (error: Error) => void;
  sockets = new Set<Socket>();
  tcp = new Set<TcpSocket>();
  timers = new Set<ReturnType<typeof setTimeout>>();
  failures = new Set<(error: Error) => void>();
  drain?: (done: () => void) => void;
  error?: Error;
  constructor(readonly signal: AbortSignal) {
    this.closed = new Promise((resolve) => {
      this.notifyClosed = resolve;
    });
    signal.addEventListener('abort', this.abort, { once: true });
  }
  private abort = () => this.close(cancelled());
  close(error = cancelled()) {
    if (this.error) return;
    this.error = error;
    this.notifyClosed(error);
    this.signal.removeEventListener('abort', this.abort);
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    for (const failed of this.failures) failed(error);
    this.failures.clear();
    let finished = false;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      for (const socket of this.sockets) safeClose(socket);
      for (const socket of this.tcp) socket.destroy();
    };
    const drain = this.drain;
    this.drain = undefined;
    if (!drain) return finish();
    deadline = setTimeout(finish, 150);
    try {
      drain(finish);
    } catch {
      finish();
    }
  }
  every(callback: () => void, ms: number) {
    const timer = setInterval(callback, ms);
    this.timers.add(timer);
    return timer;
  }
  after(callback: () => void, ms: number) {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      callback();
    }, ms);
    this.timers.add(timer);
    return timer;
  }
  clear(timer: ReturnType<typeof setTimeout>) {
    clearTimeout(timer);
    this.timers.delete(timer);
  }
  async socket(factory: () => Socket, host = '0.0.0.0'): Promise<Socket> {
    if (this.error || this.signal.aborted) throw cancelled();
    const socket = factory();
    this.sockets.add(socket);
    socket.on('error', () => this.close(new UserVisibleError('摄像头网络连接中断，请重试。')));
    socket.once('close', () => this.sockets.delete(socket));
    await new Promise<void>((resolve, reject) => {
      const failed = (error: Error) => {
        this.failures.delete(failed);
        reject(error);
      };
      this.failures.add(failed);
      socket.bind(0, host, () => {
        this.failures.delete(failed);
        resolve();
      });
    });
    return socket;
  }
}

interface Link {
  peer: CameraEndpoint;
  socket: Socket;
  tcp?: TcpSocket;
  linkRequest?: Buffer;
  linkReply?: Buffer;
}

function send(
  socket: Socket,
  bytes: Buffer,
  peer: CameraEndpoint,
  onError: (error: Error) => void = () => {},
  onSuccess?: () => void,
) {
  try {
    socket.send(bytes, peer.port, peer.address, (error) => {
      if (error) onError(error);
      else onSuccess?.();
    });
  } catch (error) {
    onError(error instanceof Error ? error : new Error('UDP send failed'));
  }
}

/* UDP connect consults the operating system route without transmitting a datagram. */
export async function routedLocalAddress(
  peer: CameraEndpoint,
  signal: AbortSignal,
): Promise<string> {
  if (signal.aborted) throw cancelled();
  const probe = dgram.createSocket('udp4');
  try {
    return await new Promise<string>((resolve, reject) => {
      const abort = () => reject(cancelled());
      const cleanup = () => signal.removeEventListener('abort', abort);
      probe.once('error', (error) => {
        cleanup();
        reject(error);
      });
      signal.addEventListener('abort', abort, { once: true });
      probe.once('close', cleanup);
      probe.connect(peer.port, peer.address, () => {
        cleanup();
        resolve(probe.address().address);
      });
    });
  } finally {
    safeClose(probe);
  }
}

async function lan(
  resources: Resources,
  socket: Socket,
  address: string,
  port: number,
): Promise<Link> {
  let peer: CameraEndpoint = { address, port },
    punch: Buffer | undefined;
  const ready = await new Promise<{ tcp: boolean }>((resolve, reject) => {
    const fail = (error: Error) => {
      cleanup();
      reject(error);
    };
    const sendFailed = () => fail(new UserVisibleError('摄像头局域网发送失败，请检查网络。'));
    const receive = (bytes: Buffer, from: RemoteInfo) => {
      const packet = parseFrame(bytes);
      if (
        !packet ||
        bytes.length < 16 ||
        from.address !== address ||
        (punch && !matches(peer, from))
      )
        return;
      if (packet.type === 0x41) {
        peer = { address: from.address, port: from.port };
        punch = bytes;
        send(socket, bytes, peer, sendFailed);
      } else if (punch && [0x42, 0x43].includes(packet.type)) {
        cleanup();
        resolve({ tcp: packet.type === 0x43 });
      }
    };
    const retry = resources.every(() => send(socket, punch ?? frame(0x30), peer, sendFailed), 500);
    const timeout = resources.after(
      () => fail(new UserVisibleError('摄像头局域网握手超时。')),
      4800,
    );
    const cleanup = () => {
      resources.clear(retry);
      resources.clear(timeout);
      resources.failures.delete(fail);
      socket.off('message', receive);
    };
    resources.failures.add(fail);
    socket.on('message', receive);
    send(socket, frame(0x30), peer, sendFailed);
  });
  if (!ready.tcp) return { peer, socket };
  const tcp = connect({ host: peer.address, port: peer.port });
  resources.tcp.add(tcp);
  await new Promise<void>((resolve, reject) => {
    const fail = () => {
      cleanup();
      tcp.destroy();
      reject(new UserVisibleError('摄像头局域网视频连接失败。'));
    };
    const cleanup = () => {
      resources.clear(timer);
      resources.failures.delete(fail);
      tcp.off('error', fail);
    };
    const timer = resources.after(fail, 2500);
    resources.failures.add(fail);
    tcp.once('error', fail);
    tcp.once('connect', () => {
      cleanup();
      resolve();
    });
  });
  safeClose(socket);
  return { peer, socket, tcp };
}

async function relay(
  resources: Resources,
  socket: Socket,
  uid: Buffer,
  servers: CameraEndpoint[],
  localAddressFor: (peer: CameraEndpoint, signal: AbortSignal) => Promise<string>,
): Promise<Link> {
  const candidates = new Map<string, { peer: CameraEndpoint; tokens: Map<string, Buffer> }>();
  let chosen: CameraEndpoint | undefined,
    session: CameraEndpoint | undefined,
    token: Buffer | undefined;
  let established = false,
    stage = '发现',
    pendingLink: Buffer | undefined;
  let registrationAttempts = 0;
  const register = (peer: CameraEndpoint, value: Buffer, repeats: number, failed?: () => void) => {
    const packet = frame(0x83, Buffer.concat([value, uid, Buffer.alloc(4)]));
    let errors = 0;
    for (let attempt = 0; attempt < repeats; attempt++)
      send(socket, packet, peer, () => {
        if (++errors === repeats) failed?.();
      });
  };
  return new Promise<Link>((resolve, reject) => {
    let finished = false,
      finishing = false;
    const fail = (error: Error) => {
      if (finished) return;
      finished = true;
      cleanup();
      reject(error);
    };
    const finish = async (bytes: Buffer) => {
      if (!established || !session) {
        pendingLink = Buffer.from(bytes);
        return;
      }
      if (finished || finishing) return;
      finishing = true;
      const peer = session;
      let reply: Buffer;
      try {
        const localAddress = await localAddressFor(
          peer,
          AbortSignal.any([resources.signal, AbortSignal.timeout(2500)]),
        );
        if (finished || resources.error || session !== peer) return;
        try {
          reply = sessionLink(bytes, uid, { address: localAddress, port: socket.address().port });
        } catch {
          return; // Ignore a malformed link packet; a valid one may still arrive.
        }
      } catch {
        if (session === peer)
          fail(new UserVisibleError('摄像头中继网络路由不可用，请检查网络后重试。'));
        return;
      } finally {
        finishing = false;
      }
      send(
        socket,
        frame(0x28, reply),
        peer,
        () => fail(new UserVisibleError('摄像头中继发送失败，请重试。')),
        () => {
          if (finished || session !== peer) return;
          finished = true;
          cleanup();
          resolve({ socket, peer, linkRequest: Buffer.from(bytes), linkReply: reply });
        },
      );
    };
    let chosenCandidateKey: string | undefined;
    const resetCandidate = (peer: CameraEndpoint) => {
      if (finished || (peer !== chosen && peer !== session)) return;
      if (chosenCandidateKey) candidates.delete(chosenCandidateKey);
      chosen = session = undefined;
      chosenCandidateKey = undefined;
      token = pendingLink = undefined;
      established = false;
      stage = '发现';
    };
    const sendChosen = (peer: CameraEndpoint, bytes: Buffer) =>
      send(socket, bytes, peer, () => resetCandidate(peer));
    const receive = (bytes: Buffer, from: RemoteInfo) => {
      const packet = parseFrame(bytes);
      if (!packet) return;
      const fromServer = servers.some((server) => matches(server, from));
      if (packet.type === 0x82 && fromServer && packet.body.length === 20 && !chosen) {
        let remote: CameraEndpoint;
        try {
          remote = decodeAddress16(packet.body.subarray(0, 16));
        } catch {
          return;
        }
        if (!publicIPv4(remote.address)) return;
        const peer = remote,
          key = endpointKey(peer);
        if (!candidates.has(key) && candidates.size >= 8) return;
        const candidate = candidates.get(key) ?? { peer, tokens: new Map<string, Buffer>() };
        const value = Buffer.from(packet.body.subarray(16));
        if (candidate.tokens.size < 16) candidate.tokens.set(value.toString('hex'), value);
        candidates.set(key, candidate);
        register(peer, value, 4);
        send(socket, frame(0x70), peer, () => {
          if (!chosen) candidates.delete(key);
        });
        stage = '注册';
      } else if (packet.type === 0x71 && !chosen && candidates.has(endpointKey(from))) {
        chosenCandidateKey = endpointKey(from);
        chosen = { address: from.address, port: 25000 };
        stage = '分配端口';
        sendChosen(chosen, frame(0x72));
      } else if (
        packet.type === 0x73 &&
        chosen &&
        matches(chosen, from) &&
        [6, 8].includes(packet.body.length) &&
        !session
      ) {
        const port = packet.body.readUInt16BE(4);
        if (!port) return;
        token = Buffer.from(packet.body.subarray(0, 4));
        session = { address: chosen.address, port };
        stage = '连接';
        retrySend();
      } else if (session && matches(session, from)) {
        if (packet.type === 0x84) {
          established = true;
          stage = '会话确认';
          if (pendingLink) void finish(pendingLink);
        } else if (packet.type === 0x28 && packet.body.length === 88) void finish(packet.body);
        else if (packet.type === 0xe0 && !packet.body.length) sendChosen(session, frame(0xe1));
      }
    };
    const retrySend = () => {
      if (session && token) {
        const payload = Buffer.concat([uid, address16(session), token]);
        for (const server of servers) send(socket, frame(0x80, payload), server);
        if (!established) {
          const peer = session;
          register(peer, token, 24, () => resetCandidate(peer));
        }
      } else if (chosen) {
        sendChosen(chosen, frame(0x72));
      } else {
        // 注册无应答时重新发现中继，不能一直重放同一批失效候选和令牌。
        if (candidates.size && ++registrationAttempts >= 8) {
          candidates.clear();
          registrationAttempts = 0;
          stage = '发现';
        }
        if (!candidates.size) {
          let failed = 0;
          for (const server of servers)
            send(socket, frame(0x67, uid), server, () => {
              if (++failed === servers.length && !chosen && !candidates.size)
                fail(new UserVisibleError('摄像头异地中继发送失败，请检查网络后重试。'));
            });
        }
        for (const candidate of candidates.values()) {
          for (const value of candidate.tokens.values()) register(candidate.peer, value, 4);
          send(socket, frame(0x70), candidate.peer, () => {
            if (!chosen) candidates.delete(endpointKey(candidate.peer));
          });
        }
      }
    };
    const timeout = resources.after(
      () => fail(new UserVisibleError(`摄像头异地中继${stage}超时，请检查网络后重试。`)),
      24000,
    );
    const retry = resources.every(retrySend, 500);
    const cleanup = () => {
      resources.clear(timeout);
      resources.clear(retry);
      resources.failures.delete(fail);
      socket.off('message', receive);
    };
    resources.failures.add(fail);
    socket.on('message', receive);
    retrySend();
  });
}

interface Request {
  bytes: Buffer;
  helperSequence?: number;
  direction?: Exclude<CameraDirection, 'stop'>;
  resolve: () => void;
  reject: (error: Error) => void;
  pending: Set<number>;
  response?: Error | true;
  started?: number;
  noRetry?: boolean;
}
interface ReliablePacket {
  bytes: Buffer;
  sent: number;
  attempts: number;
}

class Bridge implements CameraTunnel {
  source: string;
  readonly closed: Promise<Error>;
  private helperPeer?: CameraEndpoint;
  private helperReady = false;
  private punch = frame(0x41, randomBytes(20));
  private authenticated = false;
  private input = [new ReceiveWindow(), new ReceiveWindow()];
  private messages = [new MessageStream(65536), new MessageStream(8 * 1024 * 1024)];
  private outputSequence = [0, 0];
  private output = [new Map<number, ReliablePacket>(), new Map<number, ReliablePacket>()];
  private outputBytes = 0;
  private upstreamSequence = 0;
  private helperSequence = 0;
  private helperRequests = new Map<number, { bytes: Buffer; done: boolean }>();
  private requests: Request[] = [];
  private active?: Request;
  private controlUncertain = false;
  private sent = new Map<number, ReliablePacket & { request: Request }>();
  private lastReceived = Date.now();
  private lastPing = 0;
  private tcpBuffer: Buffer = Buffer.alloc(0);
  constructor(
    private resources: Resources,
    private link: Link,
    private helper: Socket,
    url: URL,
    readonly route: 'lan' | 'relay',
    private key: Buffer,
    private otherLensActive: () => boolean,
  ) {
    this.closed = resources.closed;
    const destination = new URL(url);
    destination.hostname = '127.0.0.1';
    destination.port = String(helper.address().port);
    for (const name of ['local', 'p2p_id', 'init_string']) destination.searchParams.delete(name);
    destination.searchParams.set('transport', 'udp');
    this.source = destination.href;
    resources.drain = (done) => {
      const disconnect = frame(0xf1);
      if (link.tcp) {
        const prefix = Buffer.alloc(8);
        prefix.writeUInt16BE(disconnect.length);
        prefix[2] = 0x68;
        link.tcp.end(Buffer.concat([prefix, disconnect]), done);
      } else link.socket.send(disconnect, link.peer.port, link.peer.address, () => done());
    };
    resources.failures.add(this.failed);
    helper.on('message', this.localPacket);
    if (link.tcp) {
      link.tcp.on('data', this.tcpPacket);
      link.tcp.on('error', () => resources.close(new UserVisibleError('摄像头视频连接中断。')));
      link.tcp.on('close', () => resources.close(new UserVisibleError('摄像头视频连接已断开。')));
    } else
      link.socket.on('message', (bytes, peer) => {
        if (matches(link.peer, peer)) this.remotePacket(bytes);
      });
    resources.every(this.tick, 100);
  }
  private failed = (error: Error) => {
    this.key.fill(0);
    this.active?.reject(error);
    this.active = undefined;
    for (const request of this.requests) request.reject(error);
    this.requests = [];
    this.sent.clear();
    this.output.forEach((queue) => queue.clear());
    this.helperRequests.clear();
  };
  close() {
    this.resources.close();
  }
  private upstream(bytes: Buffer, written?: () => void) {
    if (this.resources.error) return;
    if (this.link.tcp) {
      if (this.link.tcp.writableLength > 2 * 1024 * 1024) {
        this.resources.close(new UserVisibleError('摄像头传输队列已满。'));
        return;
      }
      const prefix = Buffer.alloc(8);
      prefix.writeUInt16BE(bytes.length);
      prefix[2] = 0x68;
      this.link.tcp.write(Buffer.concat([prefix, bytes]), (error) => {
        if (error) this.resources.close(new UserVisibleError('摄像头传输失败。'));
        else written?.();
      });
    } else
      send(this.link.socket, bytes, this.link.peer, () =>
        this.resources.close(new UserVisibleError('摄像头传输失败。')),
      );
  }
  private local(bytes: Buffer) {
    if (this.helperPeer && !this.resources.error) send(this.helper, bytes, this.helperPeer);
  }
  private localPacket = (bytes: Buffer, peer: RemoteInfo) => {
    if (this.resources.error) return;
    if (
      peer.address !== '127.0.0.1' ||
      (this.helperPeer && !matches(this.helperPeer, peer)) ||
      bytes.length > 65507
    )
      return;
    const packet = parseFrame(bytes);
    if (!packet) return;
    if (packet.type === 0x30 && !packet.body.length) {
      this.helperPeer ??= { address: peer.address, port: peer.port };
      this.local(this.punch);
      return;
    }
    if (!this.helperPeer) return;
    if (packet.type === 0x41 && bytes.equals(this.punch)) {
      this.helperReady = true;
      this.local(frame(0x42, this.punch.subarray(4)));
      this.flush();
      return;
    }
    if (!this.helperReady) return;
    if (packet.type === 0xe0 && !packet.body.length) {
      this.local(frame(0xe1));
      return;
    }
    if (packet.type === 0xf1) {
      this.close();
      return;
    }
    if (packet.type === 0xd1) {
      const ack = parseAck(packet.body);
      if (!ack) return;
      const output = this.output[ack.channel === 0 ? 0 : 1];
      for (const seq of ack.sequences) {
        const old = output.get(seq);
        if (old?.attempts) {
          output.delete(seq);
          this.outputBytes -= old.bytes.length;
        }
      }
      this.flush();
      return;
    }
    if (
      packet.type !== 0xd0 ||
      packet.body.length < 12 ||
      packet.body[0] !== 0xd1 ||
      packet.body[1] !== 0
    )
      return;
    const sequence = packet.body.readUInt16BE(2),
      payload = packet.body.subarray(4);
    if (payload.readUInt32BE() !== payload.length - 4 || payload.length > 65500) return;
    const old = this.helperRequests.get(sequence);
    if (old) {
      if (old.bytes.equals(payload) && old.done) this.local(ackFrame(0, [sequence]));
      return;
    }
    if (sequence !== this.helperSequence || this.requests.length >= 16) return;
    this.helperSequence = (this.helperSequence + 1) & 65535;
    this.helperRequests.set(sequence, { bytes: Buffer.from(payload), done: false });
    if (this.helperRequests.size > 64)
      this.helperRequests.delete(this.helperRequests.keys().next().value!);
    this.requests.push({
      bytes: Buffer.from(payload),
      helperSequence: sequence,
      pending: new Set(),
      resolve: () => {},
      reject: () => {},
    });
    this.start();
  };
  private tcpPacket = (bytes: Buffer) => {
    if (this.tcpBuffer.length + bytes.length > 512 * 1024) {
      this.resources.close(new UserVisibleError('摄像头视频数据过大。'));
      return;
    }
    this.tcpBuffer = Buffer.concat([this.tcpBuffer, bytes]);
    while (this.tcpBuffer.length >= 8) {
      const size = this.tcpBuffer.readUInt16BE();
      if (size < 4 || this.tcpBuffer[2] !== 0x68) {
        this.resources.close(new UserVisibleError('摄像头视频帧无效。'));
        return;
      }
      if (this.tcpBuffer.length < size + 8) break;
      const packet = this.tcpBuffer.subarray(8, size + 8);
      this.tcpBuffer = this.tcpBuffer.subarray(size + 8);
      this.remotePacket(packet);
    }
  };
  private remotePacket(bytes: Buffer) {
    const packet = parseFrame(bytes);
    if (!packet || this.resources.error) return;
    this.lastReceived = Date.now();
    if (
      packet.type === 0x28 &&
      this.link.linkRequest &&
      packet.body.equals(this.link.linkRequest)
    ) {
      this.upstream(frame(0x28, this.link.linkReply));
      return;
    }
    if (packet.type === 0xe0 && !packet.body.length) {
      this.upstream(frame(0xe1));
      return;
    }
    if (packet.type === 0xf1) {
      this.resources.close(new UserVisibleError('摄像头已关闭视频连接。'));
      return;
    }
    if (packet.type === 0xd1) {
      const ack = parseAck(packet.body);
      if (ack?.channel === 0) for (const seq of ack.sequences) this.acknowledged(seq);
      return;
    }
    if (
      packet.type !== 0xd0 ||
      packet.body.length < 5 ||
      packet.body[0] !== 0xd1 ||
      ![0, 2].includes(packet.body[1])
    )
      return;
    const index = packet.body[1] === 0 ? 0 : 1,
      sequence = packet.body.readUInt16BE(2);
    try {
      const parts = this.link.tcp
        ? [packet.body.subarray(4)]
        : this.input[index].push(sequence, packet.body.subarray(4));
      if (!this.link.tcp) this.upstream(ackFrame(index === 0 ? 0 : 2, [sequence]));
      for (const part of parts)
        for (const body of this.messages[index].push(part)) {
          if (index === 0 && this.commandResponse(body)) continue;
          if (index === 1 && (body.length < 40 || body.readUInt32LE() !== body.length - 32))
            throw new Error();
          this.enqueue(index, message(body));
        }
    } catch {
      this.resources.close(new UserVisibleError('摄像头数据乱序或长度异常，请重新连接。'));
    }
  }
  private commandResponse(body: Buffer): boolean {
    if (body.length < 4) throw new Error();
    let type = body.readUInt32BE();
    if (![0x101, 0x1001, 0x113].includes(type)) type = body.readUInt32LE();
    let value = body.subarray(4);
    if (type === 0x1001) {
      value = decodeCameraCommand(value, this.key);
      if (value.length < 4) throw new Error();
      type = value.readUInt32BE();
      if (type !== 0x113) type = value.readUInt32LE();
      value = value.subarray(4);
    }
    if (type === 0x101) {
      try {
        this.authenticated =
          JSON.parse(value.toString('utf8').replace(/\0+$/, '')).result === 'success';
      } catch {
        /* 运行组件报告认证失败 */
      }
      return false;
    }
    // 解码组件只读取登录回应；后续状态留在传输层，避免堵塞其控制队列。
    if (type !== 0x113) return true;
    const request = this.active;
    if (!request?.direction) return true;
    try {
      const result: unknown = JSON.parse(value.toString('utf8').replace(/\0+$/, ''));
      request.response =
        result && typeof result === 'object' && 'ret' in result && result.ret === 0
          ? true
          : new UserVisibleError('摄像头未接受云台指令。');
    } catch {
      request.response = new UserVisibleError('摄像头云台响应无效。');
    }
    this.complete();
    return true;
  }
  private enqueue(index: number, bytes: Buffer) {
    if (
      this.outputBytes + bytes.length > 8 * 1024 * 1024 ||
      this.output[index].size + Math.ceil(bytes.length / 1000) > 8192
    )
      throw new Error();
    for (let offset = 0; offset < bytes.length; offset += 1000) {
      const seq = this.outputSequence[index];
      this.outputSequence[index] = (seq + 1) & 65535;
      const packet = dataFrame(index === 0 ? 0 : 2, seq, bytes.subarray(offset, offset + 1000));
      this.output[index].set(seq, { bytes: packet, sent: 0, attempts: 0 });
      this.outputBytes += packet.length;
    }
    this.flush();
  }
  private flush() {
    if (!this.helperReady) return;
    const now = Date.now();
    for (const queue of this.output) {
      let inFlight = 0;
      for (const packet of queue.values()) {
        if (inFlight++ >= 128) break;
        if (now - packet.sent < 500) continue;
        if (packet.attempts >= 12) {
          this.resources.close(new UserVisibleError('视频组件接收超时，请重新播放。'));
          return;
        }
        packet.sent = now;
        packet.attempts++;
        this.local(packet.bytes);
      }
    }
  }
  private start() {
    if (this.active || this.resources.error || !this.requests.length) return;
    const request = this.requests.shift()!;
    this.active = request;
    this.dispatch(request);
  }
  private dispatch(request: Request) {
    // go2rtc 的 0x103 不含镜头号。另一路仍在观看时，只确认本地停止请求。
    if (
      request.helperSequence !== undefined &&
      request.bytes.length === 20 &&
      request.bytes.readUInt32BE(4) === 0x1001 &&
      this.otherLensActive() &&
      decodeCameraCommand(request.bytes.subarray(8), this.key).readUInt32BE() === 0x103
    ) {
      this.complete();
      return;
    }
    request.started = Date.now();
    for (let offset = 0; offset < request.bytes.length; offset += 1000) {
      const sequence = this.upstreamSequence;
      this.upstreamSequence = (sequence + 1) & 65535;
      request.pending.add(sequence);
      this.sent.set(sequence, {
        bytes: dataFrame(0, sequence, request.bytes.subarray(offset, offset + 1000)),
        sent: 0,
        attempts: 0,
        request,
      });
    }
    this.transmit();
  }
  private transmit() {
    const now = Date.now();
    for (const [sequence, packet] of this.sent) {
      if (now - packet.sent < 500 || ((this.link.tcp || packet.request.noRetry) && packet.attempts))
        continue;
      packet.sent = now;
      packet.attempts++;
      this.upstream(packet.bytes, () => this.acknowledged(sequence));
    }
  }
  private acknowledged(sequence: number) {
    const packet = this.sent.get(sequence);
    if (!packet) return;
    this.sent.delete(sequence);
    packet.request.pending.delete(sequence);
    this.complete();
  }
  private complete() {
    const request = this.active;
    if (!request || request.pending.size || (request.direction && request.response === undefined))
      return;
    if (request.helperSequence !== undefined) {
      const cached = this.helperRequests.get(request.helperSequence);
      if (cached) cached.done = true;
      this.local(ackFrame(0, [request.helperSequence]));
    }
    this.active = undefined;
    if (request.response instanceof Error) request.reject(request.response);
    else request.resolve();
    this.start();
  }
  private tick = () => {
    if (this.resources.error) return;
    const now = Date.now();
    if (now - this.lastReceived > 30000) {
      this.resources.close(new UserVisibleError('摄像头视频连接超时。'));
      return;
    }
    if (this.active?.started && now - this.active.started > 4500) {
      if (!this.active.direction) {
        this.resources.close(new UserVisibleError('摄像头指令确认超时，请重试。'));
        return;
      }
      const error = new UserVisibleError('摄像头云台响应超时，请重新连接后控制。');
      this.controlUncertain = true;
      this.active.reject(error);
      this.active = undefined;
      this.sent.clear();
      this.requests = this.requests.filter((request) => {
        if (!request.direction) return true;
        request.reject(error);
        return false;
      });
      this.start();
    }
    if (now - this.lastPing > 1000) {
      this.lastPing = now;
      this.upstream(frame(0xe0));
    }
    this.transmit();
    this.flush();
  };
  move(direction: CameraDirection): Promise<void> {
    if (!['left', 'right', 'up', 'down', 'stop'].includes(direction))
      return Promise.reject(new UserVisibleError('云台方向无效。'));
    if (this.resources.error) return Promise.reject(this.resources.error);
    if (direction === 'stop') {
      this.requests = this.requests.filter((request) => {
        if (!request.direction) return true;
        request.reject(cancelled());
        return false;
      });
      // 方向命令是相机自行停止的固定步进；停止只取消尚未执行的步进。
      if (this.active?.direction) this.active.noRetry = true;
      return Promise.resolve();
    }
    if (!this.authenticated)
      return Promise.reject(new UserVisibleError('请等待摄像头完成连接后再控制云台。'));
    if (this.controlUncertain)
      return Promise.reject(new UserVisibleError('云台上次指令尚未确认，请重新连接后控制。'));
    if (this.requests.filter((request) => request.direction).length >= 4)
      return Promise.reject(new UserVisibleError('云台正在处理上一条指令。'));
    const operation = { left: 1, right: 2, up: 3, down: 4 }[direction];
    const body = Buffer.alloc(4);
    body.writeUInt32BE(0x112);
    const payload = command(
      0x1001,
      encodeCameraCommand(
        Buffer.concat([body, Buffer.from(JSON.stringify({ operation }))]),
        this.key,
      ),
    );
    return new Promise<void>((resolve, reject) => {
      const request = { bytes: payload, direction, pending: new Set<number>(), resolve, reject };
      this.requests.push(request);
      this.start();
    });
  }
}

export function createCameraTunnelOpener(
  socketFactory: () => Socket = () => dgram.createSocket('udp4'),
  localAddressFor = routedLocalAddress,
) {
  return async (
    source: string,
    signal: AbortSignal,
    otherLensActive = () => false,
  ): Promise<CameraTunnel> => {
    if (signal.aborted) throw cancelled();
    let url: URL, key: Buffer;
    try {
      url = new URL(source);
      if (
        url.protocol !== 'xiaomi:' ||
        url.searchParams.get('vendor') !== 'cs2' ||
        !['0', '1'].includes(url.searchParams.get('local') ?? '')
      )
        throw new Error();
      key = cameraSharedKey(
        url.searchParams.get('client_private') ?? '',
        url.searchParams.get('device_public') ?? '',
      );
    } catch {
      throw new UserVisibleError('摄像头连接参数无效，请刷新后重试。');
    }
    const resources = new Resources(signal);
    const budget = resources.after(
      () => resources.close(new UserVisibleError('摄像头连接超时，请重试。')),
      30000,
    );
    try {
      let link: Link | undefined,
        route: 'lan' | 'relay' = 'relay';
      if (url.searchParams.get('local') === '1') {
        const host = url.hostname;
        const [a, b] = host.split('.').map(Number);
        if (
          isIP(host) !== 4 ||
          !(a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168))
        )
          throw new UserVisibleError('摄像头局域网地址无效。');
        const socket = await resources.socket(socketFactory);
        try {
          link = await lan(resources, socket, host, Number(url.port) || 32108);
          route = 'lan';
        } catch (error) {
          safeClose(socket);
          if (resources.error || signal.aborted) throw cancelled();
          if (!url.searchParams.has('init_string')) throw error;
        }
      }
      if (!link) {
        let uid: Buffer, servers: CameraEndpoint[];
        try {
          uid = encodeUid(url.searchParams.get('p2p_id') ?? '');
          servers = relayServers(url.searchParams.get('init_string') ?? '').map((address) => ({
            address,
            port: 32100,
          }));
        } catch {
          throw new UserVisibleError('摄像头未提供有效的异地中继信息，请刷新后重试。');
        }
        link = await relay(
          resources,
          await resources.socket(socketFactory),
          uid,
          servers,
          localAddressFor,
        );
      }
      const helper = await resources.socket(socketFactory, '127.0.0.1');
      if (resources.error || signal.aborted) throw cancelled();
      resources.clear(budget);
      return new Bridge(resources, link, helper, url, route, key, otherLensActive);
    } catch (error) {
      key.fill(0);
      resources.close();
      throw error instanceof UserVisibleError
        ? error
        : new UserVisibleError('摄像头传输连接失败，请重试。');
    }
  };
}

export const openCameraTunnel = createCameraTunnelOpener();
