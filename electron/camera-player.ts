import { UserVisibleError } from '../shared/errors';
import { spawn, type ChildProcess } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { mkdtemp, unlink, rmdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { CameraDirection, CameraLens, CameraQuality, CameraSession } from '../shared/types';
import { cameraPort, cameraRequest } from './camera-transport';
import { openCameraTunnel, type CameraTunnel } from './camera-tunnel';

export const CAMERA_RUNTIME_SHA256 =
  'adc250d5d3ac995cc6ee1e9c8216ca40486831e97e37c2b706dcc563d781ba0a';

interface Playback {
  id: string;
  owner: number;
  did: string;
  lens: CameraLens;
  homeId?: string;
  returningHome?: boolean;
  scope: string;
  abort: AbortController;
  process?: ChildProcess;
  port?: number;
  authorization?: string;
  tunnel?: CameraTunnel;
}

export function cameraSessionId(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (
      parsed.protocol !== 'mihome-camera:' ||
      parsed.hostname !== 'stream' ||
      parsed.username ||
      parsed.password ||
      parsed.port ||
      parsed.search ||
      parsed.hash
    )
      return null;
    return (
      /^\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/video\.mp4$/.exec(
        parsed.pathname,
      )?.[1] ?? null
    );
  } catch {
    return null;
  }
}

/* 每个播放器独立中继，密钥仅留在主进程。 */
export class CameraPlayer {
  private sessions = new Map<string, Playback>();
  private pending = new Map<string, symbol>();
  private stopped = false;
  private children = new Set<ChildProcess>();
  constructor(
    private executable: string,
    private source: (
      did: string,
      quality: CameraQuality,
      lens?: CameraLens,
      homeId?: string,
    ) => Promise<string>,
    private scope: () => string,
    private visible: (owner: number) => boolean,
    private prepareNetwork: () => Promise<void> = async () => {},
    private returnHome?: (
      did: string,
      homeId: string | undefined,
      signal: AbortSignal,
    ) => Promise<void>,
  ) {}

  async start(
    owner: number,
    did: string,
    quality: CameraQuality,
    lens: CameraLens = 'primary',
    homeId?: string,
  ): Promise<CameraSession> {
    if (
      typeof did !== 'string' ||
      !/^[A-Za-z0-9._:-]{1,128}$/.test(did) ||
      !['sd', 'hd', 'full'].includes(quality) ||
      !['primary', 'secondary'].includes(lens) ||
      (homeId !== undefined && (typeof homeId !== 'string' || homeId.length > 128))
    )
      throw new UserVisibleError('摄像头请求无效。');
    const key = `${owner}:${did}:${lens}`;
    if (this.stopped) throw new UserVisibleError('观看已取消。');
    const previous = this.cancel(owner, did, lens);
    const ticket = Symbol();
    this.pending.set(key, ticket);
    const scope = this.scope();
    const current = () =>
      this.pending.get(key) === ticket && scope === this.scope() && this.visible(owner);
    try {
      await previous;
      if (!current()) throw new UserVisibleError('观看已取消。');
      if (
        [...this.sessions.values()].some(
          (s) => s.owner !== owner && s.did === did && s.lens === lens && s.scope === scope,
        )
      )
        throw new UserVisibleError('此镜头正在另一个窗口播放，请先停止该画面。');
      if ([...this.sessions.values()].filter((s) => s.owner === owner).length >= 4)
        throw new UserVisibleError('最多同时观看四个画面，请先停止一个画面。');
      const session: Playback = {
        id: randomUUID(),
        owner,
        did,
        lens,
        homeId,
        scope,
        abort: new AbortController(),
      };
      this.sessions.set(session.id, session);
      try {
        const source = await this.source(did, quality, lens, homeId);
        if (!current() || session.abort.signal.aborted) throw new UserVisibleError('观看已取消。');
        const [stream, decoder] = await Promise.all([
          this.connectSource(session, source, current),
          this.launch(session),
        ]);
        if (!current() || session.abort.signal.aborted) throw new UserVisibleError('观看已取消。');
        const query = new URLSearchParams({ name: 'live', src: stream });
        const response = await cameraRequest(
          decoder.port,
          decoder.pid,
          '/api/streams?' + query,
          decoder.authorization,
          AbortSignal.any([session.abort.signal, AbortSignal.timeout(20_000)]),
          'PATCH',
        );
        await response.body?.cancel();
        if (!response.ok) throw new UserVisibleError('视频连接暂时无法建立，请重试。');
        session.port = decoder.port;
        session.authorization = decoder.authorization;
        if (!current() || !this.sessions.has(session.id))
          throw new UserVisibleError('观看已取消。');
        return {
          id: session.id,
          url: `mihome-camera://stream/${session.id}/video.mp4`,
          ptz: !!session.tunnel,
          homePosition: !!this.returnHome && lens === 'primary',
          route: session.tunnel?.route ?? 'lan',
        };
      } catch (error) {
        await this.stop(session.id, owner);
        if (!current()) throw new UserVisibleError('观看已取消。');
        if (error instanceof UserVisibleError) throw error;
        throw new UserVisibleError('视频连接失败，请确认摄像头在线后重试。');
      }
    } finally {
      if (this.pending.get(key) === ticket) this.pending.delete(key);
    }
  }

  private async connectSource(session: Playback, source: string, current: () => boolean) {
    const url = new URL(source);
    if (url.protocol !== 'xiaomi:') return source;
    if (url.searchParams.get('local') !== '0') await this.prepareNetwork();
    if (!current() || session.abort.signal.aborted) throw new UserVisibleError('观看已取消。');
    if (url.searchParams.get('vendor') !== 'cs2') return source;
    const tunnel = await openCameraTunnel(source, session.abort.signal, () =>
      [...this.sessions.values()].some(
        (other) =>
          other.did === session.did &&
          other.homeId === session.homeId &&
          other.scope === session.scope &&
          other.lens !== session.lens,
      ),
    );
    if (!current() || session.abort.signal.aborted) {
      tunnel.close();
      throw new UserVisibleError('观看已取消。');
    }
    session.tunnel = tunnel;
    void tunnel.closed.then(() => this.stop(session.id, session.owner));
    return tunnel.source;
  }

  private async launch(session: Playback) {
    const digest = createHash('sha256');
    const stream = createReadStream(this.executable, { signal: session.abort.signal });
    const closed = new Promise<void>((resolve) => stream.once('close', resolve));
    try {
      for await (const chunk of stream) digest.update(chunk);
    } finally {
      stream.destroy();
      await closed;
    }
    if (digest.digest('hex') !== CAMERA_RUNTIME_SHA256)
      throw new UserVisibleError('视频组件不完整，请重新安装应用。');
    const password = randomBytes(32).toString('base64url');
    const directory = await mkdtemp(path.join(os.tmpdir(), 'mihome-camera-'));
    const configFile = path.join(directory, 'player.json');

    try {
      await writeFile(
        configFile,
        JSON.stringify({
          api: {
            listen: '127.0.0.1:0',
            username: 'mihome',
            password: '${MIHOME_GO2RTC_PASSWORD}',
            local_auth: true,
            allow_paths: ['/api', '/api/streams', '/api/stream.mp4'],
          },
          rtsp: { listen: '' },
          srtp: { listen: '' },
          webrtc: { listen: '' },
          log: { level: 'fatal' },
          streams: {},
        }),
        { mode: 0o600 },
      );
      if (session.abort.signal.aborted) throw new UserVisibleError('观看已取消。');
      const child = spawn(this.executable, ['-config', configFile], {
        windowsHide: true,
        stdio: 'ignore',
        env: { ...process.env, MIHOME_GO2RTC_PASSWORD: password },
      });
      session.process = child;
      this.children.add(child);
      const ended = () => {
        this.children.delete(child);
        session.tunnel?.close();
        session.abort.abort();
        this.sessions.delete(session.id);
      };
      child.once('error', ended);
      child.once('exit', ended);
      const signal = AbortSignal.any([session.abort.signal, AbortSignal.timeout(20_000)]);
      return {
        port: await cameraPort(child.pid!, signal),
        pid: child.pid!,
        authorization: 'Basic ' + Buffer.from(`mihome:${password}`).toString('base64'),
      };
    } finally {
      await unlink(configFile).catch(() => {});
      await rmdir(directory).catch(() => {});
    }
  }

  async stop(id: string, owner: number): Promise<void> {
    const session = this.sessions.get(id);
    if (!session || session.owner !== owner) return;
    this.sessions.delete(id);
    session.tunnel?.close();
    session.abort.abort();
    // 先断开播放端，触发摄像头停止推流。
    if (session.process) {
      await delay(200);
      if (session.process.exitCode === null && !session.process.killed) session.process.kill();
    }
  }

  async cancel(owner: number, did: string, lens?: CameraLens): Promise<void> {
    if (
      typeof did !== 'string' ||
      !/^[A-Za-z0-9._:-]{1,128}$/.test(did) ||
      (lens !== undefined && !['primary', 'secondary'].includes(lens))
    )
      throw new UserVisibleError('摄像头请求无效。');
    for (const value of lens ? [lens] : ['primary', 'secondary'])
      this.pending.delete(`${owner}:${did}:${value}`);
    await Promise.all(
      [...this.sessions.values()]
        .filter((s) => s.owner === owner && s.did === did && (!lens || s.lens === lens))
        .map((s) => this.stop(s.id, owner)),
    );
  }

  async move(owner: number, id: string, direction: CameraDirection): Promise<void> {
    if (!['left', 'right', 'up', 'down', 'stop', 'home'].includes(direction))
      throw new UserVisibleError('云台方向无效。');
    const session = this.sessions.get(id);
    if (
      !session ||
      session.owner !== owner ||
      session.scope !== this.scope() ||
      !this.visible(owner) ||
      session.abort.signal.aborted
    ) {
      if (direction === 'stop') return;
      throw new UserVisibleError('请先打开摄像头画面。');
    }
    if (direction === 'home') {
      if (!this.returnHome || session.lens !== 'primary')
        throw new UserVisibleError('这台摄像头暂不支持返回米家保存的位置。');
      if (session.returningHome) throw new UserVisibleError('正在恢复米家保存的位置，请稍候。');
      session.returningHome = true;
      try {
        await session.tunnel?.move('stop');
        if (session.abort.signal.aborted || session.scope !== this.scope() || !this.visible(owner))
          throw new UserVisibleError('观看已取消。');
        await this.returnHome(session.did, session.homeId, session.abort.signal);
        if (session.abort.signal.aborted || session.scope !== this.scope() || !this.visible(owner))
          throw new UserVisibleError('观看已取消。');
      } finally {
        session.returningHome = false;
      }
      return;
    }
    if (session.returningHome && direction !== 'stop')
      throw new UserVisibleError('正在恢复米家保存的位置，请稍候。');
    if (!session.tunnel) throw new UserVisibleError('这台摄像头暂不支持云台控制。');
    await session.tunnel.move(direction);
  }

  async stopOwner(owner: number): Promise<void> {
    for (const key of this.pending.keys())
      if (key.startsWith(`${owner}:`)) this.pending.delete(key);
    await Promise.all(
      [...this.sessions.values()]
        .filter((s) => s.owner === owner)
        .map((s) => this.stop(s.id, owner)),
    );
  }

  async stopAll(): Promise<void> {
    const owners = new Set([
      ...[...this.pending.keys()].map((key) => Number(key.split(':')[0])),
      ...[...this.sessions.values()].map((s) => s.owner),
    ]);
    await Promise.all([...owners].map((owner) => this.stopOwner(owner)));
  }

  shutdown(): void {
    this.stopped = true;
    this.pending.clear();
    for (const session of this.sessions.values()) {
      session.tunnel?.close();
      session.abort.abort();
    }
    for (const child of this.children) if (child.exitCode === null && !child.killed) child.kill();
    this.children.clear();
    this.sessions.clear();
  }

  /* 界面仅接收不含密钥的本地播放地址。 */
  async response(request: Request): Promise<Response> {
    const id = cameraSessionId(request.url);
    const session = id ? this.sessions.get(id) : undefined;
    if (
      request.method !== 'GET' ||
      !session ||
      session.scope !== this.scope() ||
      !this.visible(session.owner) ||
      session.abort.signal.aborted ||
      !session.port ||
      !session.process?.pid ||
      !session.authorization
    )
      return new Response(null, { status: 403 });
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), 25_000);
    try {
      const response = await cameraRequest(
        session.port,
        session.process.pid,
        '/api/stream.mp4?src=live&video',
        session.authorization,
        AbortSignal.any([request.signal, session.abort.signal, timeout.signal]),
      );
      if (!response.ok || !response.body) throw new Error();
      const mediaType = response.headers.get('content-type') || '';
      return new Response(response.body, {
        status: 200,
        headers: {
          'Content-Type': /^video\/mp4(?:;\s*codecs="[A-Za-z0-9., -]+")?$/i.test(mediaType)
            ? mediaType
            : 'video/mp4',
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    } catch {
      // 浏览器换源或取消旧请求不代表停止观看；会话由显式停止和窗口生命周期清理。
      if (!request.signal.aborted) await this.stop(session.id, session.owner);
      return new Response(null, { status: 503 });
    } finally {
      clearTimeout(timer);
    }
  }
}
