import { cameraCapabilities } from './camera-capabilities';
import type { CommunicationDiagnostic } from '../../shared/diagnostics';
import type { SpeakerSelection, SpeakerPlayMode } from '../../shared/speaker-music';
import { deviceIconUrl } from '../../shared/device-icon';
import { ProductArtwork } from './device-artwork';
import { MiotLan } from './lan';
// SPDX-License-Identifier: GPL-3.0-or-later
import { randomBytes, createHash } from 'node:crypto';
import { SpeakerCloud } from './speaker';
import { prepareCameraSource, type CameraQuality } from './camera';
import { networkInterfaces } from 'node:os';
import { cameraOnLocalNetwork } from '../camera-network';
import { normalizeHomeMessages, normalizeSceneHistory, messageSourceWarning } from './messages';
import { encryptParameters, decryptResponse, generateNonce, decodeBase64 } from './crypto';
import {
  boundedFetch,
  LoginCookies,
  trustedLoginUrl,
  parseJson,
  object,
  array,
  text,
  cookieValue,
  type FetchLike,
  type JsonObject,
} from './transport';
import {
  normalizeSpec,
  positiveId,
  identifier,
  numericIdentifier,
  validatePropertyValue,
  energySource,
  normalizeEnergyRecords,
} from './spec';
import {
  validateHistoryQuery,
  validateHistoryRange,
  normalizePropertyHistory,
  normalizeBleDoorHistory,
  normalizeEventHistory,
  PROPERTY_HISTORY_PAGE_SIZE,
  PROPERTY_HISTORY_MAX_PAGES,
  PROPERTY_HISTORY_TIMEOUT_MS,
} from './history';
import {
  ProtocolError,
  type AuthSession,
  type CloudHome,
  type CloudDevice,
  type DeviceSpec,
  type SpecProperty,
  type SpecAction,
  type PropertyQuery,
  type PropertyResult,
  type ActionQuery,
  type CommandResult,
  type CloudScene,
  type StatisticsQuery,
  type EnergyPoint,
  type QrBegin,
  type QrPoll,
  type PropertyHistoryQuery,
  type PropertyHistoryPoint,
  type PropertyValue,
  type EventHistoryQuery,
  type EventHistoryPage,
  type BleDoorHistoryQuery,
} from './types';

const ACCOUNT = 'https://account.xiaomi.com';
const CLOUD = 'https://api.mijia.tech/app';
const SPEC = 'https://miot-spec.org/miot-spec-v2';
// 公开规格跨账号缓存，失败结果设过期时间。

export const SPEC_CACHE_TTLS = {
  unsupported: 30 * 60_000,
  transient: 30_000,
  catalogue: 6 * 60 * 60_000,
} as const;
const SPEC_CACHE_LIMIT = 256;
const SPEC_FAILURE_LIMIT = 512;
const SPEC_REQUEST_LIMIT = 128;
const SPEC_TYPE = /^urn:[A-Za-z0-9:_-]{1,240}$/;
interface SpecFailure {
  expiresAt: number;
  error: ProtocolError;
}
function setBounded<K, V>(cache: Map<K, V>, key: K, value: V, limit: number) {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > limit) cache.delete(cache.keys().next().value!);
}
function specFailure(error: unknown, now: number): SpecFailure | undefined {
  if (!(error instanceof ProtocolError)) return;
  if (error.kind === 'unsupported') return { error, expiresAt: now + SPEC_CACHE_TTLS.unsupported };
  if (['network', 'timeout', 'response'].includes(error.kind))
    return { error, expiresAt: now + SPEC_CACHE_TTLS.transient };
}
const AUTH_FIELDS = [
  'userId',
  'cUserId',
  'ssecurity',
  'serviceToken',
  'passToken',
  'psecurity',
  'nonce',
  'deviceId',
  'pass_o',
  'ua',
] as const;
const MONTH = 30 * 86400 * 1000;
const RENEWABLE_READS = new Set([
  '/v2/homeroom/gethome_merged',
  '/home/home_device_list',
  '/v2/home/device_list_page',
  '/miotspec/prop/get',
  '/v2/message/v2/check_new_msg',
  '/appgateway/miot/appsceneservice/AppSceneService/GetSimpleSceneList',
]);
export interface ClientOptions {
  fetch?: FetchLike;
  region?: string;
  timezone?: string;
  now?: () => number;

  lan?: MiotLan;
  /* 续期凭据由主进程保存。 */
  onSessionRenewed?: (session: AuthSession) => Promise<void>;
}
interface LoginAttempt {
  generation: number;
  cookies: LoginCookies;
  abort: AbortController;
  lp?: URL;
  expiresAt: number;
}

function successCode(code: unknown): boolean {
  return code === 0 || code === '0';
}
export function validateSession(input: unknown): AuthSession {
  const data = object(input);
  for (const name of [
    'userId',
    'cUserId',
    'ssecurity',
    'serviceToken',
    'deviceId',
    'pass_o',
    'ua',
  ]) {
    if (typeof data[name] !== 'string' || !data[name])
      throw new ProtocolError('保存的登录信息不完整，请重新扫码登录。', 'auth');
    cookieValue(data[name] as string);
  }
  if (decodeBase64(data.ssecurity as string).length !== 16)
    throw new ProtocolError('保存的登录密钥无效，请重新扫码登录。', 'auth');
  if (typeof data.expireTime !== 'number' || !Number.isFinite(data.expireTime))
    throw new ProtocolError('保存的登录信息已失效，请重新扫码登录。', 'auth');
  const clean: Record<string, string | number> = {
    expireTime: data.expireTime,
    saveTime: typeof data.saveTime === 'number' ? data.saveTime : 0,
  };
  for (const name of AUTH_FIELDS)
    if (typeof data[name] === 'string' && data[name])
      clean[name] = cookieValue(data[name] as string);
  return clean as unknown as AuthSession;
}
export function normalizeHomes(raw: unknown): CloudHome[] {
  return array(raw).map((source) => {
    const home = object(source);
    return {
      id: identifier(text(home.id)),
      name: text(home.name, '家庭'),
      uid: identifier(text(home.uid)),
      dids: array(home.dids ?? []).map((value) => identifier(text(value))),
      rooms: array(home.roomlist ?? []).map((sourceRoom) => {
        const room = object(sourceRoom);
        return {
          id: identifier(text(room.id)),
          name: text(room.name, '未分房间'),
          dids: array(room.dids ?? []).map((value) => identifier(text(value))),
        };
      }),
    };
  });
}
export function normalizeDevices(
  raw: unknown,
  home: CloudHome | undefined,
  shared = false,
): CloudDevice[] {
  return array(raw).map((source) => {
    const device = object(source);
    const did = identifier(text(device.did));
    const room = home?.rooms.find((r) => r.dids.includes(did));
    return {
      did,
      name: text(device.name, '米家设备'),
      model: text(device.model),
      ...(deviceIconUrl(device.icon) ? { icon: deviceIconUrl(device.icon) } : {}),
      specType: text(device.spec_type) || undefined,
      online:
        device.isOnline === true ||
        device.isOnline === 1 ||
        device.online === true ||
        device.online === 1,
      homeId: home?.id ?? (shared ? 'shared' : text(device.home_id)),
      roomId: room?.id ?? (text(device.room_id) || undefined),
      roomName: room?.name ?? '未分房间',
      shared,
    };
  });
}
function queryKey(query: PropertyQuery): string {
  return `${query.did}|${query.siid}.${query.piid}`;
}
function validateQuery(query: PropertyQuery | ActionQuery) {
  identifier(query.did);
  positiveId(query.siid);
  if ('piid' in query) positiveId(query.piid);
  else positiveId(query.aiid);
}
export function normalizePropertyResults(raw: unknown, queries: PropertyQuery[]): PropertyResult[] {
  const requested = new Map(queries.map((query) => [queryKey(query), query]));
  const results = new Map<string, PropertyResult>();
  for (const entry of array(raw)) {
    const row = object(entry);
    // 按设备、服务和属性标识匹配响应。
    if (
      typeof row.did !== 'string' ||
      typeof row.siid !== 'number' ||
      typeof row.piid !== 'number' ||
      !Number.isInteger(row.code)
    )
      continue;
    const key = queryKey(row as unknown as PropertyQuery);
    if (!requested.has(key)) continue;
    if (results.has(key)) throw new ProtocolError('设备返回了重复的属性状态，请刷新。', 'response');
    let code = row.code as number;
    const value = row.value;
    const validValue =
      typeof value === 'boolean' ||
      typeof value === 'string' ||
      (typeof value === 'number' && Number.isFinite(value));
    if (code === 0 && !validValue) code = -1;
    const updateTime = typeof row.updateTime === 'number' ? row.updateTime : undefined;
    results.set(key, {
      ...requested.get(key)!,
      code,
      ...(code === 0 ? { value: value as PropertyResult['value'] } : {}),
      ...(updateTime !== undefined && Number.isFinite(updateTime)
        ? { updatedAt: updateTime * 1000 }
        : {}),
    });
  }
  return queries.map((query) => results.get(queryKey(query)) ?? { ...query, code: -1 });
}
export function confirmCommand(raw: unknown, query: PropertyQuery | ActionQuery): CommandResult {
  const row = object(raw);
  if (!Number.isInteger(row.code))
    throw new ProtocolError('设备未返回有效确认，请刷新设备状态。', 'response');
  for (const [key, value] of Object.entries(query)) {
    // 响应中的功能标识必须匹配。
    if ((key in row && row[key] !== value) || (!('aiid' in query) && !(key in row))) {
      throw new ProtocolError('设备返回的功能标识不匹配，请刷新设备状态。', 'response');
    }
  }
  if (row.code === 0) return { status: 'confirmed', code: 0 };
  if (row.code === 1) return { status: 'accepted', code: 1 };
  throw new ProtocolError(
    '设备拒绝了操作，请检查设备在线状态后重试。',
    'device',
    row.code as number,
  );
}

export class MijiaClient {
  private cameraNetworks = new Map<
    string,
    { did: string; model: string; ip: string; homeId: string }
  >();

  /* 网络信息和摄像头密钥仅留主进程。 */
  private rememberCameraNetworks(raw: unknown, homeId: string) {
    for (const value of array(raw)) {
      const row = object(value);
      if (
        typeof row.did === 'string' &&
        typeof row.model === 'string' &&
        /(?:^|\.)camera\./.test(row.model)
      )
        this.cameraNetworks.set(row.did, {
          did: row.did,
          model: row.model,
          ip: text(row.localip),
          homeId,
        });
    }
  }

  getCameraNetworkAddress(did: string, homeId: string): string {
    identifier(did);
    const device = this.cameraNetworks.get(did);
    if (!device || device.homeId !== homeId)
      throw new ProtocolError('摄像头信息已变化，请刷新安防页面。', 'validation');
    if (!this.isCameraLocal(did))
      throw new ProtocolError(
        '查看实时画面需要电脑与摄像头连接同一局域网，当前仍可调整设备设置。',
        'unsupported',
      );
    return device.ip;
  }

  async cameraCapabilities(did: string, homeId: string) {
    const device = this.cameraNetworks.get(did);
    if (!device || device.homeId !== homeId)
      throw new ProtocolError('摄像头或家庭已变化，请刷新。', 'validation');
    return cameraCapabilities(did, this.isCameraLocal(did), (uri, payload, timeout) =>
      this.request(uri, payload, timeout),
    );
  }
  async getCameraSource(
    did: string,
    homeId: string,
    quality: CameraQuality,
    lens: import('../../shared/types').CameraLens = 'primary',
  ): Promise<string> {
    identifier(did);
    const device = this.cameraNetworks.get(did);
    if (!device || device.homeId !== homeId)
      throw new ProtocolError('摄像头信息已变化，请刷新安防页面。', 'validation');
    return prepareCameraSource(
      device,
      quality,
      (uri, payload, timeout) => this.request(uri, payload, timeout),
      lens,
      this.isCameraLocal(did),
    );
  }
  private diagnostics = new Map<string, CommunicationDiagnostic>();
  deviceDiagnostic(did: string): CommunicationDiagnostic | undefined {
    const result = this.diagnostics.get(did);
    return result ? { ...result } : undefined;
  }
  private async measured(
    dids: string[],
    route: CommunicationDiagnostic['route'],
    signal: AbortSignal,
    work: () => Promise<PropertyResult[]>,
  ): Promise<PropertyResult[]> {
    const record = (error?: unknown, rows: PropertyResult[] = []) => {
      if (signal.aborted) return;
      const kind = error ? (error as { kind?: string })?.kind : undefined;
      for (const did of dids) {
        const previous = this.diagnostics.get(did);
        this.diagnostics.set(did, {
          route,
          respondedAt: error ? previous?.respondedAt : this.now(),
          error: error
            ? [
                'auth',
                'network',
                'timeout',
                'device',
                'response',
                'unsupported',
                'validation',
              ].includes(kind ?? '')
              ? kind
              : 'network'
            : rows.some((row) => row.did === did && row.code !== 0)
              ? 'device'
              : undefined,
        });
      }
      while (this.diagnostics.size > 2000)
        this.diagnostics.delete(this.diagnostics.keys().next().value!);
    };
    try {
      const result = await work();
      record(undefined, result);
      return result;
    } catch (error) {
      record(error);
      throw error;
    }
  }
  private speakerCloud?: SpeakerCloud;
  private speaker(did: string): SpeakerCloud {
    identifier(did);
    return (this.speakerCloud ??= new SpeakerCloud(() => this.session, this.fetcher));
  }
  async getSpeakerState(did: string, metadata = true) {
    return this.speaker(did).state(did, metadata);
  }
  async controlSpeaker(did: string, action: 'play' | 'pause'): Promise<void> {
    if (!['play', 'pause'].includes(action))
      throw new ProtocolError('播放操作无效。', 'validation');
    await this.speaker(did).player(did, action);
  }
  async getSpeakerMusic(did: string, listId?: string, offset?: number) {
    return this.speaker(did).music(did, listId, offset);
  }
  async playSpeakerMusic(did: string, selection: SpeakerSelection) {
    await this.speaker(did).playMusic(did, selection);
  }
  async setSpeakerMode(did: string, mode: SpeakerPlayMode) {
    return this.speaker(did).setMusicMode(did, mode);
  }
  async seekSpeaker(did: string, position: number, trackId: string) {
    await this.speaker(did).seek(did, position, trackId);
  }
  private readonly fetcher: FetchLike;
  private readonly now: () => number;
  private readonly timezone: string;
  private readonly lan: MiotLan;
  private session?: AuthSession;
  private sessionAbort = new AbortController();
  private identity: { deviceId: string; pass_o: string; ua: string };
  private generation = 0;
  private login?: LoginAttempt;
  private homes: CloudHome[] = [];
  private homeRequest?: { signal: AbortSignal; task: Promise<CloudHome[]> };
  private specs = new Map<string, DeviceSpec>();
  private specRequests = new Map<string, Promise<DeviceSpec>>();
  private specFailures = new Map<string, SpecFailure>();
  private specIndex?: { entries: Map<string, string>; expiresAt: number };
  private specIndexRequest?: Promise<Map<string, string>>;
  private specIndexFailure?: SpecFailure;
  private productArtwork?: ProductArtwork;
  private refreshing?: Promise<boolean>;
  private renewalFailure?: { session: AuthSession; until: number; error?: ProtocolError };
  private readonly onSessionRenewed?: ClientOptions['onSessionRenewed'];

  constructor(options: ClientOptions = {}) {
    if (options.region && options.region !== 'cn')
      throw new ProtocolError('当前米家云协议仅支持中国大陆服务区。', 'unsupported');
    this.fetcher = options.fetch ?? globalThis.fetch;
    this.now = options.now ?? Date.now;
    this.onSessionRenewed = options.onSessionRenewed;
    this.lan = options.lan ?? new MiotLan();
    this.timezone = options.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    try {
      new Intl.DateTimeFormat('en', { timeZone: this.timezone }).format();
    } catch {
      throw new ProtocolError('时区设置无效。', 'validation');
    }
    const deviceId = randomBytes(12).toString('base64url').slice(0, 16),
      pass_o = randomBytes(8).toString('hex');
    const a = randomBytes(20).toString('hex').toUpperCase(),
      b = randomBytes(16).toString('hex').toUpperCase(),
      c = randomBytes(16).toString('hex').toUpperCase(),
      d = randomBytes(20).toString('hex').toUpperCase();
    this.identity = {
      deviceId,
      pass_o,
      ua: `Android-15-11.0.701-Xiaomi-23046RP50C-OS2.0.212.0.VMYCNXM-${a}-CN-${c}-${b}-SmartHome-MI_APP_STORE-${a}|${d}|${pass_o}-64`,
    };
  }
  getSession(): AuthSession | undefined {
    return this.session ? { ...this.session } : undefined;
  }
  setSession(value?: AuthSession) {
    const session = value ? validateSession(value) : undefined;
    this.cancelQrLogin();
    this.sessionAbort.abort();
    this.lan.reset();
    this.sessionAbort = new AbortController();
    this.session = session;
    this.homes = [];
    this.cameraNetworks.clear();
    this.diagnostics.clear();
    this.refreshing = undefined;
    this.renewalFailure = undefined;
    if (session)
      this.identity = { deviceId: session.deviceId, pass_o: session.pass_o, ua: session.ua };
  }

  close(): void {
    this.cancelQrLogin();
    this.sessionAbort.abort();
    this.lan.close();
    this.cameraNetworks.clear();
  }

  cancelPendingRequests(): void {
    this.sessionAbort.abort();
    this.sessionAbort = new AbortController();
    this.refreshing = undefined;
    this.lan.reset();
  }
  cancelQrLogin() {
    this.generation++;
    this.login?.abort.abort();
    this.login?.cookies.clear();
    this.login = undefined;
  }
  private loginAttempt(): LoginAttempt {
    this.cancelQrLogin();
    const cookies = new LoginCookies();
    cookies.set('deviceId', this.identity.deviceId);
    cookies.set('pass_o', this.identity.pass_o);
    cookies.set('sdkVersion', '3.8.6');
    cookies.set('uLocale', 'zh_CN');
    for (const name of ['passToken', 'userId', 'cUserId'] as const)
      if (this.session?.[name]) cookies.set(name, this.session[name]!);
    const attempt = {
      generation: this.generation,
      cookies,
      abort: new AbortController(),
      expiresAt: this.now() + 180000,
    };
    this.login = attempt;
    return attempt;
  }
  private assertAttempt(attempt: LoginAttempt) {
    if (attempt.generation !== this.generation || attempt.abort.signal.aborted)
      throw new ProtocolError('登录操作已取消。', 'cancelled');
  }
  private async loginGet(url: URL, attempt: LoginAttempt, timeout = 20000) {
    this.assertAttempt(attempt);
    const result = await boundedFetch(
      this.fetcher,
      url,
      {
        headers: { 'User-Agent': this.identity.ua, Cookie: attempt.cookies.header(url) },
        signal: attempt.abort.signal,
      },
      timeout,
      1024 * 1024,
    );
    this.assertAttempt(attempt);
    attempt.cookies.absorb(result.response, url);
    return result;
  }
  private async passport(attempt: LoginAttempt): Promise<JsonObject> {
    const url = new URL('/pass/serviceLogin', ACCOUNT);
    url.search = new URLSearchParams({ sid: 'mijia', _json: 'true', _locale: 'zh_CN' }).toString();
    const { response, body } = await this.loginGet(url, attempt);
    if (response.status !== 200)
      throw new ProtocolError(
        '暂时无法连接小米登录服务。',
        [401, 403].includes(response.status) ? 'auth' : 'network',
      );
    return object(parseJson(body));
  }
  private async commitLogin(auth: JsonObject, attempt: LoginAttempt, renewal?: AuthSession) {
    this.assertAttempt(attempt);
    if (
      renewal &&
      (this.session !== renewal ||
        (auth.userId !== undefined && text(auth.userId) !== renewal.userId))
    )
      throw new ProtocolError('账号已变化，登录续期已取消。', 'cancelled');
    // 仅同账号续期可继承已有身份字段。

    const sameAccount = auth.userId === undefined || text(auth.userId) === this.session?.userId;
    const merged: JsonObject = { ...(sameAccount ? this.session : undefined), ...auth };
    for (const name of ['userId', 'cUserId', 'ssecurity'])
      if (!text(merged[name]))
        throw new ProtocolError('小米返回的登录信息不完整，请重新扫码。', 'auth');
    let url = trustedLoginUrl(auth.location);
    let final = false;
    for (let i = 0; i < 6; i++) {
      const { response } = await this.loginGet(url, attempt);
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        if (!location) throw new ProtocolError('登录服务未返回确认地址。', 'auth');
        url = trustedLoginUrl(new URL(location, url).toString());
      } else {
        if (response.status !== 200)
          throw new ProtocolError(
            '小米登录确认未完成，请重试。',
            [401, 403].includes(response.status) ? 'auth' : 'network',
          );
        final = true;
        break;
      }
    }
    const serviceToken = attempt.cookies.find('serviceToken');
    if (!final || !serviceToken)
      throw new ProtocolError('小米未返回米家登录凭据，请重新扫码。', 'auth');
    const staged: Record<string, unknown> = {
      ...this.identity,
      serviceToken,
      expireTime: this.now() + MONTH,
      saveTime: this.now(),
    };
    for (const key of ['userId', 'cUserId', 'ssecurity', 'passToken', 'psecurity', 'nonce'])
      if (merged[key] !== undefined) staged[key] = text(merged[key]);
    if (renewal && !auth.passToken && attempt.cookies.find('passToken'))
      staged.passToken = attempt.cookies.find('passToken');
    const valid = validateSession(staged);
    this.assertAttempt(attempt);
    if (!renewal) {
      this.sessionAbort.abort();
      this.lan.reset();
      this.sessionAbort = new AbortController();
      this.homes = [];
    }
    this.session = valid;
    this.renewalFailure = undefined;
    this.login = undefined;
    attempt.cookies.clear();
    if (renewal) await this.onSessionRenewed?.({ ...valid });
  }
  async beginQrLogin(): Promise<QrBegin> {
    const attempt = this.loginAttempt();
    try {
      const data = await this.passport(attempt);
      if (successCode(data.code) && data.ssecurity) {
        await this.commitLogin(data, attempt);
        return { status: 'authenticated' };
      }
      const location = trustedLoginUrl(data.location, true);
      const url = new URL('/longPolling/loginUrl', ACCOUNT);
      url.search = location.search;
      for (const [name, value] of Object.entries({
        theme: '',
        bizDeviceType: '',
        _hasLogo: 'false',
        _qrsize: '240',
        _dc: String(this.now()),
      }))
        url.searchParams.set(name, value);
      const { response, body } = await this.loginGet(url, attempt);
      const qr = object(parseJson(body));
      if (response.status !== 200 || (qr.code !== undefined && !successCode(qr.code)))
        throw new ProtocolError('获取米家登录二维码失败，请重试。', 'auth');
      const loginUrl = trustedLoginUrl(qr.loginUrl, true).toString();
      attempt.lp = trustedLoginUrl(qr.lp, true);
      // 未提供过期时间时，二维码本地限时三分钟。
      const expires = Number(qr.expireSeconds);
      if (Number.isFinite(expires) && expires > 0 && expires <= 600)
        attempt.expiresAt = this.now() + expires * 1000;
      return { status: 'waiting', loginUrl, expiresAt: attempt.expiresAt };
    } catch (error) {
      if (this.login === attempt) this.cancelQrLogin();
      throw error;
    }
  }
  async pollQrLogin(): Promise<QrPoll> {
    const attempt = this.login;
    if (!attempt?.lp || attempt.expiresAt <= this.now()) {
      this.cancelQrLogin();
      return { status: 'expired' };
    }
    let pollCompleted = false;
    try {
      const { response, body } = await this.loginGet(attempt.lp, attempt, 12000);
      pollCompleted = true;
      if ([408, 504].includes(response.status)) return { status: 'waiting' };
      if (response.status !== 200)
        throw new ProtocolError('二维码登录连接异常，请重新获取二维码。', 'auth');
      const data = object(parseJson(body));
      if ((data.code === undefined || successCode(data.code)) && data.ssecurity) {
        await this.commitLogin(data, attempt);
        return { status: 'authenticated' };
      }
      if ([700, 701, 70001, 70002].includes(Number(data.code))) return { status: 'waiting' };
      this.cancelQrLogin();
      return { status: 'expired' };
    } catch (error) {
      if (!pollCompleted && error instanceof ProtocolError && error.kind === 'timeout')
        return { status: 'waiting' };
      if (this.login === attempt) this.cancelQrLogin();
      throw error;
    }
  }
  async refreshSession(): Promise<boolean> {
    if (!this.session?.passToken) return false;
    if (this.refreshing) return this.refreshing;
    const session = this.session,
      signal = this.sessionAbort.signal;
    if (this.renewalFailure?.session === session && this.renewalFailure.until > this.now()) {
      if (this.renewalFailure.error) throw this.renewalFailure.error;
      return false;
    }
    const task = (async () => {
      const attempt = this.loginAttempt();
      const cancel = () => attempt.abort.abort();
      signal.addEventListener('abort', cancel, { once: true });
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        cancel();
      }, 30_000);
      try {
        const data = await this.passport(attempt);
        if (signal.aborted) throw new ProtocolError('登录续期已取消。', 'cancelled');
        if (!successCode(data.code) || !data.ssecurity) {
          this.renewalFailure = { session, until: this.now() + 30_000 };
          return false;
        }
        await this.commitLogin(data, attempt, session);
        return true;
      } catch (cause) {
        const error =
          timedOut && !signal.aborted
            ? new ProtocolError('登录续期超时，请稍后刷新重试。', 'timeout')
            : cause;
        if (
          this.session === session &&
          !signal.aborted &&
          error instanceof ProtocolError &&
          error.kind !== 'cancelled'
        )
          this.renewalFailure = { session, until: this.now() + 30_000, error };
        throw error;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        if (this.login === attempt) this.cancelQrLogin();
      }
    })();
    this.refreshing = task;
    try {
      return await task;
    } finally {
      if (this.refreshing === task) this.refreshing = undefined;
    }
  }
  private cloudCookie(session: AuthSession): string {
    const parts = new Intl.DateTimeFormat('en', {
      timeZone: this.timezone,
      timeZoneName: 'longOffset',
    }).formatToParts(this.now());
    const offset = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT+00:00';
    const values = {
      cUserId: session.cUserId,
      yetAnotherServiceToken: session.serviceToken,
      serviceToken: session.serviceToken,
      timezone_id: this.timezone,
      timezone: offset === 'GMT' ? 'GMT+00:00' : offset,
      is_daylight: '0',
      dst_offset: '0',
      channel: 'MI_APP_STORE',
      countryCode: 'CN',
      PassportDeviceId: session.deviceId,
      locale: 'zh_CN',
    };
    return Object.entries(values)
      .map(([key, value]) => `${key}=${cookieValue(value)}`)
      .join(';');
  }
  private async request(
    uri: string,
    payload: unknown,
    timeoutMs = 20000,
    recover = true,
    boundary?: { signal: AbortSignal; beforeWrite: () => void },
  ): Promise<unknown> {
    if (!this.session) throw new ProtocolError('请先使用米家 App 扫码登录。', 'auth');
    const signal = this.sessionAbort.signal,
      account = this.session.userId;
    if (this.session.expireTime <= this.now() && !(await this.refreshSession()))
      throw new ProtocolError('米家登录已过期，请重新扫码登录。', 'auth');
    if (signal.aborted || this.session?.userId !== account)
      throw new ProtocolError('账号已变化，操作已取消。', 'cancelled');
    const session = this.session!;
    const retryRead = async (error: ProtocolError): Promise<unknown> => {
      if (!recover || !RENEWABLE_READS.has(uri)) throw error;
      if (this.session === session && !(await this.refreshSession())) throw error;
      if (signal.aborted || this.session?.userId !== account)
        throw new ProtocolError('账号已变化，操作已取消。', 'cancelled');
      return this.request(uri, payload, timeoutMs, false);
    };
    boundary?.beforeWrite();
    if (boundary?.signal.aborted) throw new ProtocolError('定时任务已取消。', 'cancelled');
    const nonce = generateNonce(this.now());
    const parameters = encryptParameters(uri, payload, session.ssecurity, nonce);
    const fetcher: FetchLike = boundary
      ? (input, init) => {
          boundary.beforeWrite();
          if (boundary.signal.aborted) throw new ProtocolError('定时任务已取消。', 'cancelled');
          return this.fetcher(input, init);
        }
      : this.fetcher;
    const { response, body } = await boundedFetch(
      fetcher,
      CLOUD + uri,
      {
        method: 'POST',
        signal: boundary ? AbortSignal.any([signal, boundary.signal]) : signal,
        headers: {
          'User-Agent': session.ua,
          'Content-Type': 'application/x-www-form-urlencoded',
          'accept-encoding': 'identity',
          'miot-accept-encoding': 'GZIP',
          'miot-encrypt-algorithm': 'ENCRYPT-RC4',
          'x-xiaomi-protocal-flag-cli': 'PROTOCAL-HTTP2',
          Cookie: this.cloudCookie(session),
        },
        body: new URLSearchParams(parameters).toString(),
      },
      timeoutMs,
    );
    if (this.session?.userId !== account || signal.aborted)
      throw new ProtocolError('账号已变化，操作已取消。', 'cancelled');
    if ([401, 403].includes(response.status))
      return retryRead(new ProtocolError('米家登录已失效，请重新扫码。', 'auth'));
    if (response.status !== 200)
      throw new ProtocolError('米家云服务暂不可用，请稍后重试。', 'network');
    let raw: unknown;
    try {
      raw = JSON.parse(body);
    } catch {
      raw = parseJson(decryptResponse(session.ssecurity, nonce, body));
    }
    const data = object(raw);
    if (data.code !== 0 || !('result' in data)) {
      const code = typeof data.code === 'number' ? data.code : undefined;
      if (code === -3 || code === -6 || code === -7)
        return retryRead(new ProtocolError('米家登录已失效，请重新扫码。', 'auth', code));
      throw new ProtocolError('米家云服务拒绝了请求，请稍后重试。', 'response', code);
    }
    return data.result;
  }
  async checkSession(): Promise<boolean> {
    if (!this.session) return false;
    await this.request('/v2/message/v2/check_new_msg', {
      begin_at: Math.floor(this.now() / 1000) - 3600,
    });
    return true;
  }

  async getAccountProfile(): Promise<{ id: string; name: string }> {
    const session = this.session;
    if (!session) throw new ProtocolError('请先登录小米账号。', 'auth');
    if (!session.passToken)
      throw new ProtocolError('当前登录信息暂不支持读取账号资料。', 'unsupported');
    const signal = this.sessionAbort.signal;
    const url = new URL('/pass2/profile/home', ACCOUNT);
    url.searchParams.set('userId', session.userId);
    const cookie = (['userId', 'cUserId', 'passToken'] as const)
      .map((name) => `${name}=${cookieValue(session[name]!)}`)
      .join('; ');
    const { response, body } = await boundedFetch(
      this.fetcher,
      url,
      {
        headers: { 'User-Agent': session.ua, Cookie: cookie, Accept: 'application/json' },
        signal,
      },
      8000,
      128 * 1024,
    );
    if (this.session !== session || signal.aborted)
      throw new ProtocolError('账号已变化，账号资料读取已取消。', 'cancelled');
    if (response.status !== 200)
      throw new ProtocolError('暂时无法读取小米账号资料，请稍后重试。', 'response');
    const result = object(parseJson(body));
    if (!successCode(result.code))
      throw new ProtocolError('暂时无法读取小米账号资料，请稍后重试。', 'response');
    const profile = object(result.data);
    if (text(profile.userId) !== session.userId)
      throw new ProtocolError('小米返回的账号资料与当前账号不一致。', 'response');
    if (
      profile.nickName !== null &&
      profile.nickName !== undefined &&
      (typeof profile.nickName !== 'string' || profile.nickName.length > 200)
    )
      throw new ProtocolError('小米返回的账号昵称格式异常。', 'response');
    return { id: session.userId, name: text(profile.nickName).trim() };
  }
  async getHomeMessages(
    homeId: string,
    dids: string[],
  ): Promise<import('../../shared/types').HomeMessage[]> {
    identifier(homeId);
    const session = this.session;
    if (!session) throw new ProtocolError('请先登录米家账号。', 'auth');
    const home = await this.home(homeId);
    const read = async (uri: string, payload: unknown, key: 'messages' | 'history') => {
      const raw = await this.request(uri, payload, 8000);
      if (!Array.isArray(object(raw)[key]))
        throw new ProtocolError('米家通知返回格式异常，请稍后重试。', 'response');
      return raw;
    };
    const [devices, scenes] = await Promise.allSettled([
      read('/v2/message/v2/typelist', { home_id: home.id }, 'messages'),
      read(
        '/scene/history',
        {
          home_id: numericIdentifier(home.id),
          uid: numericIdentifier(session.userId),
          owner_uid: numericIdentifier(home.uid),
          command: 'history',
          limit: 100,
        },
        'history',
      ),
    ]);
    if (this.session !== session)
      throw new ProtocolError('账号已变化，通知读取已取消。', 'cancelled');
    if (devices.status === 'rejected' && scenes.status === 'rejected')
      throw new ProtocolError('暂时无法同步米家通知，请稍后重试。', 'response');
    const now = this.now();
    return [
      ...(devices.status === 'fulfilled'
        ? normalizeHomeMessages(devices.value, homeId, dids, now)
        : [messageSourceWarning(homeId, '设备通知', now)]),
      ...(scenes.status === 'fulfilled'
        ? normalizeSceneHistory(scenes.value, homeId, now)
        : [messageSourceWarning(homeId, '场景日志', now)]),
    ]
      .sort((a, b) => b.at - a.at)
      .slice(0, 500);
  }
  async listHomes(): Promise<CloudHome[]> {
    const signal = this.sessionAbort.signal;
    if (this.homeRequest?.signal === signal) return structuredClone(await this.homeRequest.task);
    const task = this.fetchHomes(signal);
    const entry = { signal, task };
    this.homeRequest = entry;
    try {
      return structuredClone(await task);
    } finally {
      if (this.homeRequest === entry) this.homeRequest = undefined;
    }
  }
  private async fetchHomes(signal: AbortSignal): Promise<CloudHome[]> {
    const data = object(
      await this.request('/v2/homeroom/gethome_merged', {
        fg: true,
        fetch_share: true,
        fetch_share_dev: true,
        fetch_cariot: true,
        limit: 300,
        app_ver: 7,
        plat_form: 0,
      }),
    );
    if (signal.aborted) throw new ProtocolError('家庭同步已取消。', 'cancelled');
    this.homes = normalizeHomes(data.homelist);
    this.lan.retainHomes(
      this.homes.filter((home) => home.uid === this.session?.userId).map((home) => home.id),
    );
    return this.homes;
  }
  private async home(id: string): Promise<CloudHome> {
    identifier(id);
    const homes = this.homes.length ? this.homes : await this.listHomes();
    const home = homes.find((h) => h.id === id);
    if (!home) throw new ProtocolError('家庭已失效，请刷新家庭列表。', 'validation');
    return home;
  }
  private async devicesForHome(home: CloudHome): Promise<CloudDevice[]> {
    const devices: CloudDevice[] = [];
    const lanRows: unknown[] = [];
    const signal = this.sessionAbort.signal;
    let start = '';
    const seen = new Set<string>();
    for (let page = 0; page < 50; page++) {
      const data = object(
        await this.request('/home/home_device_list', {
          home_owner: numericIdentifier(home.uid),
          home_id: numericIdentifier(home.id),
          limit: 200,
          start_did: start,
          get_split_device: true,
          support_smart_home: true,
          get_cariot_device: true,
          get_third_device: true,
        }),
      );
      if (signal.aborted) throw new ProtocolError('设备同步已取消。', 'cancelled');
      this.rememberCameraNetworks(data.device_info ?? [], home.id);
      lanRows.push(...array(data.device_info ?? []));
      devices.push(...normalizeDevices(data.device_info ?? [], home));
      if (!data.has_more) {
        if (signal.aborted) throw new ProtocolError('设备同步已取消。', 'cancelled');
        // 共享家庭保持云端权限校验。
        this.lan.replaceHome(home.id, home.uid === this.session?.userId ? lanRows : []);
        return devices;
      }
      const next = text(data.max_did);
      if (!next || seen.has(next))
        throw new ProtocolError('设备列表分页异常，请重新刷新。', 'response');
      seen.add(next);
      start = next;
    }
    throw new ProtocolError('设备数量超过单次同步范围。', 'response');
  }

  isCameraLocal(did: string): boolean {
    const device = this.cameraNetworks.get(did);
    return !!device && cameraOnLocalNetwork(device.ip, networkInterfaces());
  }
  async listDevices(homeId?: string): Promise<CloudDevice[]> {
    const signal = this.sessionAbort.signal;
    const assertScope = () => {
      if (signal.aborted) throw new ProtocolError('设备同步已取消。', 'cancelled');
    };
    if (homeId && homeId !== 'shared') {
      const home = await this.home(homeId);
      assertScope();
      return this.devicesForHome(home);
    }
    const devices: CloudDevice[] = [];
    if (homeId !== 'shared') {
      const homes = this.homes.length ? this.homes : await this.listHomes();
      assertScope();
      for (const home of homes) {
        devices.push(...(await this.devicesForHome(home)));
        assertScope();
      }
    }
    const data = object(
      await this.request('/v2/home/device_list_page', {
        ssid: '<unknown ssid>',
        bssid: '02:00:00:00:00:00',
        getVirtualModel: true,
        getHuamiDevices: 1,
        get_split_device: true,
        support_smart_home: true,
        get_cariot_device: true,
        get_third_device: true,
        get_phone_device: true,
        get_miwear_device: true,
      }),
    );
    assertScope();
    const shared = array(data.list).filter((row) => !!object(row).owner);
    const ids = new Set(devices.map((d) => d.did));
    devices.push(...normalizeDevices(shared, undefined, true).filter((d) => !ids.has(d.did)));
    return devices;
  }
  async getSpec(device: { model: string; specType?: string }): Promise<DeviceSpec> {
    identifier(device.model);
    if (
      device.specType !== undefined &&
      (typeof device.specType !== 'string' || !SPEC_TYPE.test(device.specType))
    )
      throw new ProtocolError('设备功能规格标识无效，请刷新设备列表。', 'validation');
    const cacheKey = `${device.model}|${device.specType ?? ''}`;
    if (this.specs.has(cacheKey)) return structuredClone(this.specs.get(cacheKey)!);
    const failure = this.specFailures.get(cacheKey);
    if (failure && failure.expiresAt > this.now()) throw failure.error;
    this.specFailures.delete(cacheKey);
    const existing = this.specRequests.get(cacheKey);
    if (existing) return structuredClone(await existing);
    if (this.specRequests.size >= SPEC_REQUEST_LIMIT)
      throw new ProtocolError('正在加载其他设备的功能规格，请稍后重试。', 'network');
    const pending = this.loadSpec(device);
    this.specRequests.set(cacheKey, pending);
    try {
      const result = await pending;
      setBounded(this.specs, cacheKey, result, SPEC_CACHE_LIMIT);
      this.specFailures.delete(cacheKey);
      return structuredClone(result);
    } catch (error) {
      const failure = specFailure(error, this.now());
      if (failure) setBounded(this.specFailures, cacheKey, failure, SPEC_FAILURE_LIMIT);
      throw error;
    } finally {
      if (this.specRequests.get(cacheKey) === pending) this.specRequests.delete(cacheKey);
    }
  }
  async getDeviceArtwork(models: string[]): Promise<Record<string, string>> {
    this.productArtwork ??= new ProductArtwork(this.fetcher, this.now);
    return this.productArtwork.get(models);
  }
  private async specCatalogue(): Promise<Map<string, string>> {
    if (this.specIndex && this.specIndex.expiresAt > this.now()) return this.specIndex.entries;
    if (this.specIndexFailure && this.specIndexFailure.expiresAt > this.now())
      throw this.specIndexFailure.error;
    if (this.specIndexRequest) return this.specIndexRequest;
    const pending = this.loadSpecCatalogue();
    this.specIndexRequest = pending;
    try {
      const entries = await pending;
      this.specIndex = { entries, expiresAt: this.now() + SPEC_CACHE_TTLS.catalogue };
      this.specIndexFailure = undefined;
      return entries;
    } catch (error) {
      this.specIndexFailure = specFailure(error, this.now());
      throw error;
    } finally {
      if (this.specIndexRequest === pending) this.specIndexRequest = undefined;
    }
  }
  private async loadSpecCatalogue(): Promise<Map<string, string>> {
    const { response, body } = await boundedFetch(
      this.fetcher,
      SPEC + '/instances?status=all',
      {},
      20000,
      16 * 1024 * 1024,
    );
    if (response.status !== 200)
      throw new ProtocolError('设备功能目录暂时无法加载。', 'network', response.status);
    const rows = array(object(parseJson(body)).instances).map(object);
    rows.sort((a, b) => Number(b.version) - Number(a.version));
    const index = new Map<string, string>();
    for (const row of rows) {
      if (row.status !== 'released') continue;
      if (
        typeof row.model !== 'string' ||
        !row.model ||
        row.model.length > 160 ||
        /[\x00-\x20;]/.test(row.model) ||
        typeof row.type !== 'string' ||
        !SPEC_TYPE.test(row.type)
      )
        throw new ProtocolError('设备功能目录内容异常，请稍后重试。', 'response');
      if (!index.has(row.model)) index.set(row.model, row.type);
    }

    if (!index.size || index.size > 100_000)
      throw new ProtocolError('设备功能目录内容异常，请稍后重试。', 'response');
    return index;
  }
  private async loadSpec(device: { model: string; specType?: string }): Promise<DeviceSpec> {
    let type = device.specType;
    if (!type) {
      type = (await this.specCatalogue()).get(device.model);
    }
    if (!type) throw new ProtocolError('此型号暂未提供公开的 MIOT 功能规格。', 'unsupported');
    const url = new URL(SPEC + '/instance');
    url.searchParams.set('type', type);
    const { response, body } = await boundedFetch(this.fetcher, url, {}, 20000, 4 * 1024 * 1024);
    if ([404, 410].includes(response.status))
      throw new ProtocolError(
        '此型号暂未提供公开的 MIOT 功能规格。',
        'unsupported',
        response.status,
      );
    if (response.status !== 200)
      throw new ProtocolError('设备功能规格暂时无法加载。', 'network', response.status);
    try {
      return normalizeSpec(parseJson(body), device.model, type);
    } catch (error) {
      if (error instanceof ProtocolError && error.kind === 'validation')
        throw new ProtocolError('设备功能规格内容异常，请稍后重试。', 'response');
      throw error;
    }
  }
  async readProperties(queries: PropertyQuery[]): Promise<PropertyResult[]> {
    if (!queries.length) return [];
    queries.forEach(validateQuery);
    if (new Set(queries.map(queryKey)).size !== queries.length)
      throw new ProtocolError('属性查询不能重复。', 'validation');
    const rows: PropertyResult[] = [];
    const cloudQueries: PropertyQuery[] = [];
    const groups = new Map<string, PropertyQuery[]>();
    for (const query of queries) {
      const group = groups.get(query.did) ?? [];
      group.push(query);
      groups.set(query.did, group);
    }
    const signal = this.sessionAbort.signal;
    await Promise.all(
      [...groups.values()].map(async (group) => {
        for (let index = 0; index < group.length; index += 10) {
          const chunk = group.slice(index, index + 10);
          const local = await this.lan.read(chunk, signal);
          if (local.used)
            rows.push(
              ...(await this.measured([chunk[0].did], 'LAN', signal, async () =>
                normalizePropertyResults(local.value, chunk),
              )),
            );
          else cloudQueries.push(...chunk);
        }
      }),
    );
    if (signal.aborted) throw new ProtocolError('设备状态读取已取消。', 'cancelled');
    const pendingKeys = new Set(cloudQueries.map(queryKey));
    const cloudOrdered = queries.filter((query) => pendingKeys.has(queryKey(query)));
    for (let i = 0; i < cloudOrdered.length; i += 50) {
      const chunk = cloudOrdered.slice(i, i + 50);
      rows.push(
        ...(await this.measured([...new Set(chunk.map((q) => q.did))], 'Cloud', signal, async () =>
          normalizePropertyResults(
            await this.request('/miotspec/prop/get', { params: chunk, datasource: 1 }),
            chunk,
          ),
        )),
      );
    }
    const byKey = new Map(rows.map((row) => [queryKey(row), row]));
    return queries.map((query) => byKey.get(queryKey(query)) ?? { ...query, code: -1 });
  }
  async writeProperty(
    query: PropertyQuery,
    value: unknown,
    property: SpecProperty,
  ): Promise<CommandResult> {
    validateQuery(query);
    if (query.siid !== property.siid || query.piid !== property.piid)
      throw new ProtocolError('属性规格不匹配，未发送指令。', 'validation');
    const validated = validatePropertyValue(property, value);
    const signal = this.sessionAbort.signal;
    const local = await this.lan.write(
      query.did,
      'set_properties',
      [{ ...query, value: validated }],
      property.access.includes('read') ? query : undefined,
      signal,
    );
    if (signal.aborted) throw new ProtocolError('设备操作已取消。', 'cancelled');
    const result = array(
      local.used
        ? local.value
        : await this.request('/miotspec/prop/set', { params: [{ ...query, value: validated }] }),
    );
    if (result.length !== 1)
      throw new ProtocolError('设备未返回唯一确认，请刷新设备状态。', 'response');
    return confirmCommand(result[0], query);
  }
  async writeScheduledProperty(
    query: PropertyQuery,
    value: unknown,
    property: SpecProperty,
    boundary: { signal: AbortSignal; beforeWrite: () => void },
  ): Promise<CommandResult> {
    validateQuery(query);
    if (
      query.siid !== property.siid ||
      query.piid !== property.piid ||
      !property.access.includes('write')
    )
      throw new ProtocolError('定时任务属性规格不匹配。', 'validation');
    const validated = validatePropertyValue(property, value);
    boundary.beforeWrite();
    const result = array(
      await this.request(
        '/miotspec/prop/set',
        { params: [{ ...query, value: validated }] },
        20000,
        false,
        boundary,
      ),
    );
    if (result.length !== 1)
      throw new ProtocolError('设备未返回唯一确认，请刷新设备状态。', 'response');
    return confirmCommand(result[0], query);
  }
  async runAction(
    query: ActionQuery,
    input: unknown[],
    action: SpecAction,
    spec: DeviceSpec,
    boundary?: { signal: AbortSignal; beforeWrite: () => void },
  ): Promise<CommandResult> {
    validateQuery(query);
    if (
      query.siid !== action.siid ||
      query.aiid !== action.aiid ||
      input.length !== action.in.length
    )
      throw new ProtocolError('动作参数不匹配，未发送指令。', 'validation');
    const values = action.in.map((piid, index) => {
      const property = spec.properties.find(
        (prop) => prop.siid === action.siid && prop.piid === piid,
      );
      if (!property) throw new ProtocolError('动作输入规格缺失，暂无法执行。', 'unsupported');
      return validatePropertyValue(property, input[index], false);
    });
    if (boundary)
      return confirmCommand(
        await this.request(
          '/miotspec/action',
          { params: { ...query, in: values } },
          20000,
          false,
          boundary,
        ),
        query,
      );
    const readable = spec.properties.find((property) => property.access.includes('read'));
    const signal = this.sessionAbort.signal;
    const local = await this.lan.write(
      query.did,
      'action',
      { ...query, in: values },
      readable ? { did: query.did, siid: readable.siid, piid: readable.piid } : undefined,
      signal,
    );
    if (signal.aborted) throw new ProtocolError('设备操作已取消。', 'cancelled');
    const result = local.used
      ? local.value
      : await this.request('/miotspec/action', { params: { ...query, in: values } });
    return confirmCommand(result, query);
  }
  async listScenes(homeId?: string): Promise<CloudScene[]> {
    const homes = homeId
      ? [await this.home(homeId)]
      : this.homes.length
        ? this.homes
        : await this.listHomes();
    const scenes: CloudScene[] = [];
    for (const home of homes) {
      const data = object(
        await this.request('/appgateway/miot/appsceneservice/AppSceneService/GetSimpleSceneList', {
          app_version: 12,
          get_type: 2,
          home_id: home.id,
          owner_uid: numericIdentifier(home.uid),
        }),
      );
      for (const row of array(data.manual_scene_info_list ?? [])) {
        const scene = object(row);
        scenes.push({
          id: identifier(text(scene.scene_id)),
          name: text(scene.name, '手动场景'),
          homeId: home.id,
        });
      }
    }
    return scenes;
  }
  async runScene(
    sceneId: string,
    homeId: string,
    boundary?: { signal: AbortSignal; beforeWrite: () => void },
  ): Promise<void> {
    identifier(sceneId);
    const home = await this.home(homeId);
    const raw = await this.request(
      '/appgateway/miot/appsceneservice/AppSceneService/NewRunScene',
      {
        scene_id: sceneId,
        scene_type: 2,
        phone_id: 'null',
        home_id: home.id,
        owner_uid: numericIdentifier(home.uid),
      },
      20000,
      !boundary,
      boundary,
    );
    if (raw === true) return;
    const result = object(raw);
    if (
      (result.code !== undefined && !successCode(result.code)) ||
      (result.error_code !== undefined && !successCode(result.error_code)) ||
      result.success === false
    )
      throw new ProtocolError('场景执行失败，请在米家 App 检查场景。', 'device');
  }
  async getStatistics(query: StatisticsQuery, timeoutMs = 20000): Promise<unknown[]> {
    identifier(query.did);
    identifier(query.key);
    if (
      !Number.isInteger(query.time_start) ||
      !Number.isInteger(query.time_end) ||
      query.time_start < 0 ||
      query.time_end < query.time_start ||
      ![
        'stat_hour_v3',
        'stat_day_v3',
        'stat_week_v3',
        'stat_month_v3',
        'stat_day',
        'stat_hour',
      ].includes(query.data_type) ||
      !Number.isInteger(query.limit) ||
      query.limit < 1 ||
      query.limit > 500
    )
      throw new ProtocolError('耗电查询时间或数量无效。', 'validation');
    return array(await this.request('/v2/user/statistics', query, timeoutMs));
  }
  async getPropertyHistory(
    query: PropertyHistoryQuery,
    onPartial?: () => void,
  ): Promise<PropertyHistoryPoint[]> {
    validateHistoryQuery(query, this.now());
    return this.readPropertyHistory(
      query,
      `${query.siid}.${query.piid}`,
      (raw) => normalizePropertyHistory(raw, query),
      onPartial,
    );
  }
  async getBleDoorHistory(
    query: BleDoorHistoryQuery,
    onPartial?: () => void,
  ): Promise<PropertyHistoryPoint[]> {
    validateHistoryRange(query, this.now());
    if (!query.did.startsWith('blt.'))
      throw new ProtocolError('此设备不支持蓝牙门窗历史。', 'validation');
    return this.readPropertyHistory(
      query,
      '4121',
      (raw) => normalizeBleDoorHistory(raw, query),
      onPartial,
    );
  }
  private async readPropertyHistory(
    query: BleDoorHistoryQuery,
    key: string,
    normalize: (raw: unknown) => PropertyHistoryPoint[],
    onPartial?: () => void,
  ): Promise<PropertyHistoryPoint[]> {
    // 历史读取不额外消耗预算进行登录续期。

    if (this.session && this.session.expireTime <= this.now())
      throw new ProtocolError('登录已过期，请先刷新家庭或重新扫码登录。', 'auth');
    const deadline = performance.now() + (query.budgetMs ?? PROPERTY_HISTORY_TIMEOUT_MS);
    const account = this.accountKey();
    const points = new Map<number, PropertyValue>(),
      conflicts = new Set<number>();
    let start = Math.floor(query.start / 1000),
      end = Math.ceil(query.end / 1000);
    let direction: 'older' | 'newer' | undefined;
    for (let page = 0; page < PROPERTY_HISTORY_MAX_PAGES && end > start; page++) {
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        onPartial?.();
        break;
      }
      if (this.accountKey() !== account)
        throw new ProtocolError('账号已变化，历史读取已取消。', 'cancelled');
      let raw: unknown[];
      try {
        raw = array(
          await this.request(
            '/user/get_user_device_data',
            {
              did: query.did,
              key,
              type: 'prop',
              time_start: start,
              time_end: end,
              limit: PROPERTY_HISTORY_PAGE_SIZE,
            },
            Math.min(10000, remaining),
          ),
        );
      } catch (error) {
        if (
          points.size &&
          error instanceof ProtocolError &&
          ['network', 'timeout'].includes(error.kind)
        ) {
          onPartial?.();
          break;
        }
        throw error;
      }
      if (this.accountKey() !== account)
        throw new ProtocolError('账号已变化，历史读取已取消。', 'cancelled');
      const normalized = normalize(raw);
      for (const point of normalized) {
        if (conflicts.has(point.at)) continue;
        if (points.has(point.at) && !Object.is(points.get(point.at), point.value)) {
          points.delete(point.at);
          conflicts.add(point.at);
        } else points.set(point.at, point.value);
      }
      if (raw.length < PROPERTY_HISTORY_PAGE_SIZE) break;
      if (!normalized.length || page === PROPERTY_HISTORY_MAX_PAGES - 1) {
        onPartial?.();
        break;
      }
      // 按首屏排序方向推进单调游标。

      if (!direction) {
        const times = raw
          .map((row) => Number((row as Record<string, unknown>)?.time))
          .filter(Number.isFinite);
        direction = times.length > 1 && times[0] < times[times.length - 1] ? 'newer' : 'older';
      }
      if (direction === 'older') {
        const next = Math.floor(normalized[0].at / 1000) - 1;
        if (next >= end) {
          onPartial?.();
          break;
        }
        end = next;
      } else {
        const next = Math.floor(normalized[normalized.length - 1].at / 1000) + 1;
        if (next <= start) {
          onPartial?.();
          break;
        }
        start = next;
      }
    }
    return [...points].sort((a, b) => a[0] - b[0]).map(([at, value]) => ({ at, value }));
  }
  async getEventHistory(query: EventHistoryQuery): Promise<EventHistoryPage> {
    validateHistoryQuery({ ...query, piid: query.eiid }, this.now());
    if (this.session && this.session.expireTime <= this.now())
      throw new ProtocolError('登录已过期，请先刷新家庭或重新扫码登录。', 'auth');
    const account = this.accountKey();
    const deadline = performance.now() + (query.budgetMs ?? 10000);
    const times = new Set<number>();
    let start = Math.floor(query.start / 1000),
      end = Math.ceil(query.end / 1000);
    let direction: 'older' | 'newer' | undefined;
    let truncated = false;
    for (let page = 0; page < 2 && end > start; page++) {
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        truncated = true;
        break;
      }
      if (this.accountKey() !== account)
        throw new ProtocolError('账号已变化，操作已取消。', 'cancelled');
      let raw: unknown[];
      try {
        raw = array(
          await this.request(
            '/user/get_user_device_data',
            {
              did: query.did,
              key: `${query.siid}.${query.eiid}`,
              type: 'event',
              time_start: start,
              time_end: end,
              limit: PROPERTY_HISTORY_PAGE_SIZE,
            },
            Math.min(10000, remaining),
            false,
          ),
        );
      } catch (error) {
        if (
          times.size &&
          error instanceof ProtocolError &&
          ['network', 'timeout'].includes(error.kind)
        ) {
          truncated = true;
          break;
        }
        throw error;
      }
      if (this.accountKey() !== account)
        throw new ProtocolError('账号已变化，操作已取消。', 'cancelled');
      const normalized = normalizeEventHistory(raw, {
        ...query,
        start: Math.max(query.start, start * 1000),
        end: Math.min(query.end, end * 1000),
      });
      normalized.forEach((point) => times.add(point.at));
      truncated = raw.length >= PROPERTY_HISTORY_PAGE_SIZE;
      if (!truncated || !normalized.length) break;
      if (!direction) {
        const first = Number((raw[0] as Record<string, unknown>)?.time);
        const last = Number((raw.at(-1) as Record<string, unknown>)?.time);
        direction = first < last ? 'newer' : 'older';
      }
      if (direction === 'older') end = Math.floor(normalized[0].at / 1000) - 1;
      else start = Math.floor(normalized.at(-1)!.at / 1000) + 1;
    }
    return { records: [...times].sort((a, b) => a - b).map((at) => ({ at })), truncated };
  }

  async getEnergyHistory(
    device: { did: string; model: string },
    spec: DeviceSpec,
    start: number,
    end: number,
    budgetMs = 20000,
  ): Promise<EnergyPoint[]> {
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end <= start ||
      end > this.now() ||
      end - start > 400 * 86400_000 ||
      !Number.isFinite(budgetMs) ||
      budgetMs <= 0 ||
      budgetMs > 20000
    )
      throw new ProtocolError('耗电查询范围无效。', 'validation');
    const source = energySource(device.model, spec.properties);
    if (!source) throw new ProtocolError('此设备暂未提供可确认单位的云端耗电统计。', 'unsupported');
    if (this.session && this.session.expireTime <= this.now())
      throw new ProtocolError('登录已过期，请先刷新家庭。', 'auth');
    const deadline = performance.now() + budgetMs;
    const raw: unknown[] = [];
    let from = Math.floor(start / 1000),
      to = Math.floor(end / 1000);
    let direction: 'older' | 'newer' | undefined;
    for (let page = 0; page < 4 && from < to; page++) {
      const remaining = deadline - performance.now();
      if (remaining <= 0) break;
      let rows: unknown[];
      try {
        rows = await this.getStatistics(
          {
            did: device.did,
            key: source.key,
            data_type: source.dataType,
            time_start: from,
            time_end: to,
            limit: 500,
          },
          remaining,
        );
      } catch (error) {
        if (
          raw.length &&
          error instanceof ProtocolError &&
          ['network', 'timeout'].includes(error.kind)
        )
          break;
        throw error;
      }
      raw.push(...rows);
      if (rows.length < 500) break;
      const times = rows
        .map((row) => Number((row as Record<string, unknown>)?.time))
        .filter((at) => Number.isFinite(at) && at >= from && at <= to);
      if (!times.length) break;
      direction ??= times[0] < times[times.length - 1] ? 'newer' : 'older';
      if (direction === 'older') {
        const next = Math.min(...times) - 1;
        if (next >= to) break;
        to = next;
      } else {
        const next = Math.max(...times) + 1;
        if (next <= from) break;
        from = next;
      }
    }
    return normalizeEnergyRecords(raw, source, start, end);
  }

  accountKey(): string | undefined {
    return this.session
      ? createHash('sha256').update(this.session.userId).digest('hex').slice(0, 32)
      : undefined;
  }
}
