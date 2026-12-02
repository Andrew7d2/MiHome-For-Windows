// 协议适配参考 MiService (MIT) / hass-xiaomi-miot (Apache-2.0)。
// 已改为 TypeScript 并加入会话隔离、校验和有界请求；来源及许可见 licenses/REFERENCE-SOURCES.md。
import { protocol3Music } from './speaker-music-payload';
import {
  speakerMode,
  speakerModeCode,
  validateSpeakerSelection,
  validateSpeakerSeek,
  type SpeakerMusicPage,
  type SpeakerPlaylist,
  type SpeakerSong,
  type SpeakerPlayMode,
  type SpeakerSelection,
} from '../../shared/speaker-music';
import { createHash, randomUUID } from 'node:crypto';
import { qqLyricKey, readQqLyrics } from './lyrics';
import type { LyricLine } from '../../shared/lyrics';
import {
  boundedFetch,
  LoginCookies,
  parseJson,
  object,
  array,
  text,
  cookieValue,
  type FetchLike,
} from './transport';
import { ProtocolError, type AuthSession } from './types';

const HOST = 'https://api2.mina.mi.com';
const UA = 'MiHome/6.0.103 MICO/iOSApp/appStore/6.0.103';

class SpeakerResponseError extends ProtocolError {
  constructor() {
    super('音箱返回的数据暂不可读。', 'response');
  }
}

const success = (code: unknown) => code === 0 || code === '0';
const canReadAgain = (error: unknown) =>
  error instanceof SpeakerResponseError ||
  (error instanceof ProtocolError &&
    error.kind === 'device' &&
    error.code !== undefined &&
    [401, 502, 503, 504].includes(error.code));

export interface SpeakerPlayerState {
  status: number;
  volume?: number;
  track?: {
    id?: string;
    title: string;
    artist: string;
    cover?: string;
    lyrics?: LyricLine[];
    position?: number;
    positionAt?: number;
    duration?: number;
  };
}
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const trackText = (value: unknown): string =>
  typeof value === 'string'
    ? value
        .replace(/[\x00-\x1f\x7f]/g, ' ')
        .trim()
        .slice(0, 500)
    : '';
const audioKey = (value: unknown): string =>
  typeof value === 'string' && value.length <= 200 && !/[\x00-\x20]/.test(value)
    ? value
    : typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
      ? String(value)
      : '';
function speakerJson(body: string) {
  try {
    // 音频编号保留完整数字原文。
    return parseJson(
      body
        .trimStart()
        .replace(
          /"(audioId|audioID|songID|audio_id|global_id|id|listId|playlistId|songId|favorites_id|album_id|label_id)"\s*:\s*(\d+)(?=\s*[,}])/g,
          (_match, key: string, digits: string) => `"${key}":"${digits}"`,
        ),
    );
  } catch {
    throw new SpeakerResponseError();
  }
}

function speakerObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SpeakerResponseError();
  return record(value);
}

function playerInfo(data: Record<string, unknown>): Record<string, unknown> {
  const info = data.info;
  if (info == null || (typeof info === 'string' && !info.trim())) return data;
  const decoded = typeof info === 'string' ? speakerJson(info) : info;
  return speakerObject(typeof decoded === 'string' ? speakerJson(decoded) : decoded);
}

function coverUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048 || /[\x00-\x20\\]/.test(value)) return;
  try {
    const url = new URL(value);

    if (url.protocol === 'http:') url.protocol = 'https:';
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      (!url.port || url.port === '443')
    )
      return url.href;
  } catch {}
}

export function speakerTrack(value: unknown): SpeakerPlayerState['track'] {
  const song = record(value);
  const title = trackText(song.title) || trackText(song.name) || trackText(song.songName);
  const artist =
    trackText(song.artist) ||
    trackText(record(song.artist).name) ||
    trackText(song.artistName) ||
    trackText(song.artist_name);
  const cover =
    coverUrl(song.cover) ||
    coverUrl(song.coverURL) ||
    coverUrl(song.coverUrl) ||
    coverUrl(song.albumCover);
  return title || artist || cover ? { title, artist, ...(cover ? { cover } : {}) } : undefined;
}
function loginUrl(value: unknown): URL {
  if (typeof value !== 'string' || value.length > 8192 || /[\x00-\x20\\]/.test(value))
    throw new ProtocolError('音箱登录地址无效。', 'auth');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ProtocolError('音箱登录地址无效。', 'auth');
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    (url.port && url.port !== '443') ||
    !['account.xiaomi.com', 'api2.mina.mi.com', 'api.mina.mi.com', 'sts.api.mina.mi.com'].includes(
      url.hostname,
    )
  )
    throw new ProtocolError('音箱登录地址无效。', 'auth');
  return url;
}

/* 音乐凭据独立保存，不覆盖米家会话。 */
export class SpeakerCloud {
  private token = '';
  private owner = '';
  private pass = '';
  private ids = new Map<string, string>();
  private protocol3 = new Map<string, boolean>();
  private tracks = new Map<
    string,
    { at: number; track?: SpeakerPlayerState['track']; lyricKey?: string }
  >();
  private lyrics = new Map<string, { at: number; lines: LyricLine[] }>();
  private login?: Promise<void>;
  constructor(
    private session: () => AuthSession | undefined,
    private fetcher: FetchLike = fetch,
  ) {}

  private current(userId: string, passToken: string) {
    if (this.session()?.userId !== userId || this.session()?.passToken !== passToken)
      throw new ProtocolError('账号已变化，音箱操作已取消。', 'cancelled');
  }
  private async authorize() {
    const session = this.session();
    if (!session?.passToken) throw new ProtocolError('音箱控制需要重新连接小米账号。', 'auth');
    if (this.owner !== session.userId || this.pass !== session.passToken) {
      this.token = '';
      this.ids.clear();
      this.protocol3.clear();
      this.tracks.clear();
      this.lyrics.clear();
      this.owner = session.userId;
      this.pass = session.passToken;
    }
    if (this.token) return;
    if (this.login) {
      await this.login;
      this.current(session.userId, session.passToken);
      if (this.token) return;
    }
    const task = this.loginService(session);
    this.login = task;
    try {
      await task;
    } finally {
      if (this.login === task) this.login = undefined;
    }
  }
  private async loginService(session: AuthSession) {
    const jar = new LoginCookies(['api2.mina.mi.com', 'api.mina.mi.com', 'mina.mi.com']);
    for (const [key, value] of Object.entries({
      userId: session.userId,
      passToken: session.passToken!,
      deviceId: session.deviceId,
      sdkVersion: '3.9',
    }))
      jar.set(key, value);
    const url = new URL('https://account.xiaomi.com/pass/serviceLogin?sid=micoapi&_json=true');
    const result = await boundedFetch(
      this.fetcher,
      url,
      { headers: { 'User-Agent': session.ua, Cookie: jar.header(url) } },
      8000,
      256 * 1024,
    );
    const auth = object(parseJson(result.body));
    if (result.response.status !== 200 || auth.code !== 0 || String(auth.userId) !== session.userId)
      throw new ProtocolError('暂时无法授权音箱控制，请重新连接账号。', 'auth');
    jar.absorb(result.response, url);
    let callback = loginUrl(auth.location);
    const nonce =
      typeof auth.nonce === 'number' ? result.body.match(/"nonce"\s*:\s*(-?\d+)/)?.[1] : auth.nonce;
    if (nonce !== undefined && typeof auth.ssecurity === 'string')
      callback.searchParams.set(
        'clientSign',
        createHash('sha1').update(`nonce=${nonce}&${auth.ssecurity}`).digest('base64'),
      );
    for (let i = 0; i < 6; i++) {
      this.current(session.userId, session.passToken!);
      const next = await boundedFetch(
        this.fetcher,
        callback,
        { headers: { 'User-Agent': UA, Cookie: jar.header(callback) } },
        8000,
        256 * 1024,
      );
      jar.absorb(next.response, callback);
      if ([301, 302, 303, 307, 308].includes(next.response.status)) {
        callback = loginUrl(
          new URL(next.response.headers.get('location') ?? '', callback).toString(),
        );
        continue;
      }
      if (next.response.status !== 200 || !jar.find('serviceToken')) break;
      this.current(session.userId, session.passToken!);
      this.token = jar.find('serviceToken')!;
      return;
    }
    throw new ProtocolError('音箱登录确认未完成。', 'auth');
  }
  private async request(path: string, payload?: Record<string, string>, timeoutMs = 8000) {
    const expected = this.session();
    await this.authorize();
    this.current(expected?.userId ?? '', expected?.passToken ?? '');
    const owner = this.owner,
      pass = this.pass;
    const url = new URL(path, HOST);
    url.searchParams.set('requestId', 'app_ios_' + randomUUID());
    const result = await boundedFetch(
      this.fetcher,
      url,
      {
        method: payload ? 'POST' : 'GET',
        headers: {
          'User-Agent': UA,
          Cookie: `userId=${cookieValue(owner)}; serviceToken=${cookieValue(this.token)}`,
          ...(payload ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
        },
        ...(payload ? { body: new URLSearchParams(payload) } : {}),
      },
      timeoutMs,
      1024 * 1024,
    );
    this.current(owner, pass);
    const httpStatus = result.response.status;
    const data = httpStatus === 200 ? speakerObject(speakerJson(result.body)) : {};
    if (httpStatus !== 200 || !success(data.code)) {
      const code =
        httpStatus !== 200
          ? httpStatus
          : data.code === '401'
            ? 401
            : typeof data.code === 'number'
              ? data.code
              : undefined;
      if (code === 401) {
        this.token = '';
        this.ids.clear();
        this.protocol3.clear();
        this.tracks.clear();
        this.lyrics.clear();
      }
      throw new ProtocolError('音箱服务请求未成功，请稍后重试。', 'device', code);
    }
    return data;
  }
  private async deviceId(did: string) {
    await this.authorize();
    if (!this.ids.has(did)) {
      const result = await this.request('/admin/v2/device_list?master=0');
      const rows = array(result.data);
      for (const item of rows) {
        const row = object(item);
        const id = text(row.miotDID);
        if (id && text(row.deviceID)) {
          this.ids.set(id, text(row.deviceID));
          this.protocol3.set(
            id,
            record(row.capabilities).ai_protocol_3_0 === 1 ||
              record(row.capabilities).ai_protocol_3_0 === true,
          );
        }
      }
    }
    const id = this.ids.get(did);
    if (!id) throw new ProtocolError('当前账号中没有匹配的音箱。', 'validation');
    return id;
  }
  async player(did: string, action?: 'play' | 'pause'): Promise<Record<string, unknown>> {
    const expected = this.session();
    const attempt = async () => {
      this.current(expected?.userId ?? '', expected?.passToken ?? '');
      const deviceId = await this.deviceId(did);
      this.current(expected?.userId ?? '', expected?.passToken ?? '');
      try {
        const result = await this.request('/remote/ubus', {
          deviceId,
          path: 'mediaplayer',
          method: action ? 'player_play_operation' : 'player_get_play_status',
          message: JSON.stringify(action ? { action, media: 'common' } : {}),
        });
        const data = speakerObject(result.data);
        if (data.code !== undefined && !success(data.code))
          throw new ProtocolError('音箱未接受播放请求。', 'device');
        const info = playerInfo(data);
        if (info.code !== undefined && !success(info.code))
          throw new ProtocolError('音箱未接受播放请求。', 'device');
        const raw = info.status;
        const status = typeof raw === 'string' && /^[0-3]$/.test(raw) ? Number(raw) : raw;
        if (!action && (typeof status !== 'number' || ![0, 1, 2, 3].includes(status)))
          throw new SpeakerResponseError();
        return status === raw ? info : { ...info, status };
      } catch (error) {
        // 指令响应损坏时由调用方回读确认，避免重复发送控制。
        if (action && error instanceof SpeakerResponseError) return {};
        throw error;
      }
    };
    try {
      return await attempt();
    } catch (error) {
      if (action || !canReadAgain(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 300));
      return attempt();
    }
  }

  private async musicCommand(did: string, method: string, message: Record<string, unknown>) {
    const expected = this.session();
    const deviceId = await this.deviceId(did);
    this.current(expected?.userId ?? '', expected?.passToken ?? '');
    try {
      const result = await this.request('/remote/ubus', {
        deviceId,
        path: 'mediaplayer',
        method,
        message: JSON.stringify({ media: 'app_ios', ...message }),
      });
      const data = speakerObject(result.data);
      if (data.code !== undefined && !success(data.code))
        throw new ProtocolError('音箱未接受音乐操作，请刷新后重试。', 'device');
      const info = playerInfo(data);
      if (info.code !== undefined && !success(info.code))
        throw new ProtocolError('音箱未接受音乐操作，请刷新后重试。', 'device');
      return info;
    } catch (error) {
      // 点歌、进度和播放模式均由调用方回读确认。
      if (method !== 'player_get_context' && error instanceof SpeakerResponseError) return {};
      throw error;
    }
  }

  private async musicContext(did: string) {
    try {
      return await this.musicCommand(did, 'player_get_context', {});
    } catch (error) {
      if (error instanceof ProtocolError && ['auth', 'cancelled'].includes(error.kind)) throw error;
      return {};
    }
  }
  private async queuePlaylist(did: string, lists: SpeakerPlaylist[]) {
    const context = await this.musicContext(did);
    const id = audioKey(record(context.audio_meta).favorites_id);
    return lists.find((list) => list.id === id);
  }
  private playbackId(did: string, value: unknown) {
    return this.protocol3.get(did)
      ? this.songId(value)
      : audioKey(record(value).songID) || this.songId(value);
  }
  private async musicLists(): Promise<SpeakerPlaylist[]> {
    const result = await this.request('/music/playlist/v2/lists');
    return array(result.data)
      .slice(0, 500)
      .flatMap((value) => {
        const row = record(value),
          id = audioKey(row.id) || audioKey(row.listId);
        const name = trackText(row.name);
        return id && name && /^[a-z\d_.:-]{1,200}$/i.test(id)
          ? [
              {
                id,
                name,
                ...(Number.isSafeInteger(row.songCount) && Number(row.songCount) >= 0
                  ? { count: Number(row.songCount) }
                  : {}),
                ...(coverUrl(row.cover) ? { cover: coverUrl(row.cover) } : {}),
              },
            ]
          : [];
      });
  }

  private async musicSongs(listId: string, offset: number) {
    const response = await this.request(
      '/music/playlist/v2/songs?' +
        new URLSearchParams({ listId, count: '50', offset: String(offset) }),
    );
    const data = record(response.data);
    const rows = array(data.songList).slice(0, 50);
    const total =
      Number.isSafeInteger(data.songCount) && Number(data.songCount) >= 0
        ? Number(data.songCount)
        : undefined;
    const next =
      typeof data.nextStartOffset === 'number' &&
      Number.isInteger(data.nextStartOffset) &&
      data.nextStartOffset > offset
        ? data.nextStartOffset
        : rows.length === 50 && (total === undefined || offset + 50 < total)
          ? offset + 50
          : undefined;
    return {
      rows,
      total,
      next: rows.length && next !== undefined && next <= 10000 ? next : undefined,
    };
  }

  private songId(value: unknown) {
    const row = record(value);
    return (
      audioKey(row.audioId) ||
      audioKey(row.audioID) ||
      audioKey(row.songID) ||
      audioKey(row.songId) ||
      audioKey(row.audio_id) ||
      audioKey(row.id) ||
      audioKey(value)
    );
  }

  private async musicTracks(
    did: string,
    values: unknown[],
    offset: number,
  ): Promise<SpeakerSong[]> {
    const songs = values.map((value, index) => ({
      id: this.playbackId(did, value),
      value,
      index: index + offset,
      track: speakerTrack(value),
    }));
    const missing = songs
      .filter((song) => song.id && (!song.track?.title || !song.track.artist))
      .map((song) => song.id);
    if (missing.length) {
      const variants = this.protocol3.get(did)
        ? [
            ['/aivs3/audio/info', 'audioIdList'],
            ['/music/song_info', 'songIdList'],
          ]
        : [
            ['/music/song_info', 'songIdList'],
            ['/aivs3/audio/info', 'audioIdList'],
          ];
      for (const [uri, parameter] of variants) {
        try {
          const result = await this.request(uri, { [parameter]: JSON.stringify(missing) }, 2000);
          for (const value of array(result.data)) {
            const found = speakerTrack(value),
              id = this.songId(value);
            if (found)
              for (const song of songs.filter((song) => song.id === id)) song.track = found;
          }
          if (songs.every((song) => !song.id || (song.track?.title && song.track.artist))) break;
        } catch (error) {
          if (error instanceof ProtocolError && ['auth', 'cancelled'].includes(error.kind))
            throw error;
        }
      }
    }
    return songs
      .filter((song) => /^[a-z\d_.:-]{1,200}$/i.test(song.id))
      .map((song) => ({
        id: song.id,
        index: song.index,
        title: song.track?.title || '歌曲信息暂不可用',
        artist: song.track?.artist || '',
        ...(typeof record(song.value).unplayableCode === 'number' &&
        record(song.value).unplayableCode !== 0
          ? { unavailableReason: '受会员或版权限制，暂不可播放' }
          : {}),
        ...(song.track?.cover ? { cover: song.track.cover } : {}),
      }));
  }

  async music(did: string, listId = 'queue', offset = 0): Promise<SpeakerMusicPage> {
    if (
      typeof listId !== 'string' ||
      !/^[a-z\d_.:-]{1,200}$/i.test(listId) ||
      !Number.isInteger(offset) ||
      offset < 0 ||
      offset > 10000
    )
      throw new ProtocolError('音乐列表请求无效。', 'validation');
    const expected = this.session();
    await this.deviceId(did);
    this.current(expected?.userId ?? '', expected?.passToken ?? '');
    let playlistError: string | undefined;
    const [status, playlists] = await Promise.all([
      this.player(did).catch((error) => {
        if (!canReadAgain(error)) throw error;
        return undefined;
      }),
      this.musicLists().catch((error) => {
        if (error instanceof ProtocolError && ['auth', 'cancelled'].includes(error.kind))
          throw error;
        playlistError = '歌单暂时无法读取，请稍后刷新。';
        return [];
      }),
    ]);
    let values: unknown[] = [],
      total: number | undefined,
      nextOffset: number | undefined;
    let source: SpeakerPlaylist | undefined;
    if (listId === 'queue') {
      source = status && playlists.length ? await this.queuePlaylist(did, playlists) : undefined;
      if (source) {
        try {
          const page = await this.musicSongs(source.id, offset);
          values = page.rows;
          total = page.total;
          nextOffset = page.next;
        } catch (error) {
          if (
            !(error instanceof SpeakerResponseError) ||
            offset ||
            !Array.isArray(status?.track_list)
          )
            throw error;
          source = undefined;
        }
      }
      if (!source && status) {
        const queue = Array.isArray(status?.track_list) ? status.track_list : [];
        total = queue.length;
        values = queue.slice(offset, offset + 50);
        nextOffset = offset + 50 < queue.length && offset + 50 <= 10000 ? offset + 50 : undefined;
      }
    } else {
      if (!playlists.some((list) => list.id === listId))
        throw new ProtocolError('歌单已变化或暂不可读取，请刷新歌单。', 'validation');
      const page = await this.musicSongs(listId, offset);
      values = page.rows;
      total = page.total;
      nextOffset = page.next;
    }
    const tracks = await this.musicTracks(did, values, offset);
    this.current(expected?.userId ?? '', expected?.passToken ?? '');
    return {
      listId,
      playlists,
      tracks,
      ...(listId === 'queue' && Array.isArray(status?.track_list)
        ? { deviceQueueCount: status.track_list.length }
        : {}),
      ...(source ? { sourceListId: source.id, sourceListName: source.name } : {}),
      mode: speakerMode(status?.loop_type),
      currentId: audioKey(record(status?.play_song_detail).audio_id),
      ...(total !== undefined ? { total } : {}),
      ...(nextOffset !== undefined ? { nextOffset } : {}),
      ...(playlistError ? { playlistError } : {}),
      ...(!status && listId === 'queue'
        ? { queueError: '暂时无法读取当前播放，仍可打开我的歌单。' }
        : {}),
    };
  }

  private async confirmSong(did: string, id: string, expected: AuthSession | undefined) {
    for (let attempt = 0; attempt < 6; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 600));
      this.current(expected?.userId ?? '', expected?.passToken ?? '');
      const status = await this.player(did);
      if (status.status === 1 && audioKey(record(status.play_song_detail).audio_id) === id) return;
    }
    throw new ProtocolError(
      '点歌指令已提交，但音箱未开始播放所选歌曲，请刷新核对；不会自动重发。',
      'device',
    );
  }
  private async playlistRows(listId: string, expected: AuthSession | undefined) {
    const rows: unknown[] = [];
    let cursor = 0;
    for (let count = 0; count < 200; count++) {
      this.current(expected?.userId ?? '', expected?.passToken ?? '');
      const next = await this.musicSongs(listId, cursor);
      rows.push(...next.rows);
      if (rows.length > 1000)
        throw new ProtocolError('歌单歌曲较多，暂时无法整单切换。', 'validation');
      if (next.next === undefined) return rows;
      if (next.next <= cursor) break;
      cursor = next.next;
    }
    throw new ProtocolError('歌单分页发生变化，请刷新重试。', 'response');
  }
  private async playPlaylist(
    did: string,
    listId: string,
    selection: SpeakerSelection,
    expected: AuthSession | undefined,
  ) {
    const offset = Math.floor(selection.index / 50) * 50;
    const page = await this.musicSongs(listId, offset);
    if (this.playbackId(did, page.rows[selection.index - offset]) !== selection.trackId)
      throw new ProtocolError('歌单内容已变化，请刷新后重新选择。', 'validation');
    if (this.protocol3.get(did)) {
      const rows = await this.playlistRows(listId, expected);
      if (this.playbackId(did, rows[selection.index]) !== selection.trackId)
        throw new ProtocolError('歌单内容已变化，请刷新后重新选择。', 'validation');
      const message = protocol3Music(rows, listId, selection.trackId);
      const before = await this.player(did);
      this.current(expected?.userId ?? '', expected?.passToken ?? '');
      await this.musicCommand(did, 'player_play_music', message);
      await this.confirmSong(did, selection.trackId, expected);
      const after = await this.player(did);
      if (after.loop_type !== before.loop_type && speakerMode(before.loop_type))
        await this.setMusicMode(did, speakerMode(before.loop_type)!);
    } else {
      this.current(expected?.userId ?? '', expected?.passToken ?? '');
      await this.musicCommand(did, 'player_play_album_playlist', {
        type: 1,
        id: listId,
        startOffset: selection.index,
        media: 'common',
      });
    }
    if (!this.protocol3.get(did)) await this.confirmSong(did, selection.trackId, expected);
  }
  async playMusic(did: string, selection: SpeakerSelection): Promise<void> {
    validateSpeakerSelection(selection);
    const expected = this.session();
    await this.deviceId(did);
    this.current(expected?.userId ?? '', expected?.passToken ?? '');
    if (selection.listId === 'queue' && !selection.sourceListId) {
      const status = await this.player(did),
        queue = array(status.track_list);
      const index =
        this.songId(queue[selection.index]) === selection.trackId
          ? selection.index
          : queue.findIndex((value) => this.songId(value) === selection.trackId);
      if (index < 0) throw new ProtocolError('播放队列已变化，请刷新后重新选择。', 'validation');
      this.current(expected?.userId ?? '', expected?.passToken ?? '');
      await this.musicCommand(did, 'player_play_index', { index });
      await this.confirmSong(did, selection.trackId, expected);
      return;
    }
    const lists = await this.musicLists();
    let listId = selection.listId;
    if (listId === 'queue') {
      const source = await this.queuePlaylist(did, lists);
      if (!source || source.id !== selection.sourceListId)
        throw new ProtocolError('当前播放歌单已变化，请刷新后重新选择。', 'validation');
      listId = source.id;
    }
    if (!lists.some((list) => list.id === listId))
      throw new ProtocolError('歌单已不可用，请刷新。', 'validation');
    await this.playPlaylist(did, listId, selection, expected);
  }

  async seek(did: string, position: number, trackId: string): Promise<void> {
    validateSpeakerSeek(position, trackId);
    const expected = this.session();
    await this.deviceId(did);
    const before = await this.player(did),
      detail = record(before.play_song_detail);
    if (audioKey(detail.audio_id) !== trackId || ![1, 2].includes(Number(before.status)))
      throw new ProtocolError('当前歌曲已变化，请刷新后调整进度。', 'validation');
    if (typeof detail.duration !== 'number' || position >= detail.duration)
      throw new ProtocolError('所选进度超出歌曲时长。', 'validation');
    const list = await this.queuePlaylist(did, await this.musicLists());
    if (!this.protocol3.get(did) || !list)
      throw new ProtocolError('当前播放来源暂不支持调整进度。', 'device');
    const rows = await this.playlistRows(list.id, expected);
    const message = protocol3Music(rows, list.id, trackId, position);
    const latest = await this.player(did);
    if (audioKey(record(latest.play_song_detail).audio_id) !== trackId)
      throw new ProtocolError('当前歌曲已变化，请刷新后调整进度。', 'validation');
    this.current(expected?.userId ?? '', expected?.passToken ?? '');
    await this.musicCommand(did, 'player_play_music', message);
    await this.confirmSong(did, trackId, expected);
    const after = await this.player(did);
    if (after.loop_type !== before.loop_type)
      await this.musicCommand(did, 'player_set_loop', { type: before.loop_type, media: 'common' });
    if (before.status === 2) await this.player(did, 'pause');
    for (let attempt = 0; attempt < 6; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 400));
      this.current(expected?.userId ?? '', expected?.passToken ?? '');
      const status = await this.player(did),
        current = record(status.play_song_detail);
      if (audioKey(current.audio_id) !== trackId) break;
      if (
        typeof current.position === 'number' &&
        Math.abs(current.position - position) <= 5000 &&
        status.status === before.status &&
        status.loop_type === before.loop_type
      )
        return;
    }
    throw new ProtocolError('进度已提交，但音箱尚未确认所选位置，请刷新核对。', 'device');
  }

  async setMusicMode(did: string, mode: SpeakerPlayMode): Promise<SpeakerPlayMode> {
    const expected = this.session();
    const type = speakerModeCode(mode);
    await this.musicCommand(did, 'player_set_loop', { type, media: 'common' });
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 350));
      this.current(expected?.userId ?? '', expected?.passToken ?? '');
      const status = await this.player(did);
      if (speakerMode(status.loop_type) === mode) return mode;
    }
    throw new ProtocolError('播放模式已提交，但音箱尚未回读确认，请刷新核对。', 'device');
  }

  async state(did: string, metadata = true): Promise<SpeakerPlayerState> {
    const result = await this.player(did);
    const positionAt = Date.now();
    if (typeof result.status !== 'number' || ![0, 1, 2, 3].includes(result.status))
      throw new ProtocolError('音箱播放状态暂不可读。', 'response');
    const output: SpeakerPlayerState = {
      status: result.status,
      ...(typeof result.volume === 'number' &&
      Number.isFinite(result.volume) &&
      result.volume >= 0 &&
      result.volume <= 100
        ? { volume: result.volume }
        : {}),
    };
    if (result.status === 0 || result.status === 3) return output;
    const detail = record(result.play_song_detail);
    const direct = speakerTrack(detail);
    let track: SpeakerPlayerState['track'];
    let lyricKey: string | undefined;
    const mergedTrack = () =>
      direct || track
        ? {
            title: direct?.title || track?.title || '',
            artist: direct?.artist || track?.artist || '',
            ...(direct?.cover || track?.cover ? { cover: direct?.cover || track?.cover } : {}),
          }
        : undefined;
    const complete = () => !!(mergedTrack()?.title && mergedTrack()?.artist);
    const requireCover = !!(direct?.title && direct.artist);
    const lookupComplete = () => complete() && (!requireCover || !!mergedTrack()?.cover);
    const id = audioKey(detail.audio_id) || audioKey(detail.global_id);
    if (id) {
      const saved = this.tracks.get(id);
      const now = Date.now();
      const cacheMs = saved?.track?.title && saved.track.artist ? 30 * 60_000 : 30_000;
      if (saved && now >= saved.at && now - saved.at < cacheMs) {
        track = saved.track;
        lyricKey = saved.lyricKey;
      } else if (metadata) {
        const variants = this.protocol3.get(did)
          ? [
              ['/aivs3/audio/info', 'audioIdList'],
              ['/music/song_info', 'songIdList'],
            ]
          : [
              ['/music/song_info', 'songIdList'],
              ['/aivs3/audio/info', 'audioIdList'],
            ];
        for (const [path, parameter] of variants) {
          try {
            const response = await this.request(path, { [parameter]: JSON.stringify([id]) }, 1500);
            for (const value of array(response.data)) {
              const row = record(value);
              const returnedId =
                audioKey(row.audioId) ||
                audioKey(row.audioID) ||
                audioKey(row.songID) ||
                audioKey(row.audio_id);
              if (returnedId !== id) continue;
              const found = speakerTrack(row);
              if (found) {
                lyricKey = qqLyricKey(row);
                track = {
                  title: track?.title || found.title,
                  artist: track?.artist || found.artist,
                  ...(track?.cover || found.cover ? { cover: track?.cover || found.cover } : {}),
                };
                if (lookupComplete()) break;
              }
            }
            if (lookupComplete()) break;
          } catch (error) {
            if (error instanceof ProtocolError && error.kind === 'cancelled') throw error;
            if (error instanceof ProtocolError && error.kind === 'auth') break;
          }
        }

        this.tracks.set(id, { at: now, track: track ? mergedTrack() : undefined, lyricKey });
        while (this.tracks.size > 100) this.tracks.delete(this.tracks.keys().next().value!);
      }
    }
    const resolved = mergedTrack() ?? (!metadata && id ? { title: '', artist: '' } : undefined);
    if (resolved) {
      let lines: LyricLine[] = [];
      if (lyricKey) {
        const cached = this.lyrics.get(lyricKey);
        if (cached && Date.now() - cached.at < (cached.lines.length ? 30 * 60_000 : 30_000))
          lines = cached.lines;
        else if (metadata) {
          lines = await readQqLyrics(lyricKey, this.fetcher);
          this.lyrics.set(lyricKey, { at: Date.now(), lines });
          while (this.lyrics.size > 100) this.lyrics.delete(this.lyrics.keys().next().value!);
        }
      }
      output.track = {
        ...resolved,
        ...(id ? { id } : {}),
        ...(typeof detail.duration === 'number' &&
        Number.isFinite(detail.duration) &&
        detail.duration > 0 &&
        detail.duration <= 86_400_000
          ? { duration: detail.duration }
          : {}),
        ...(lines.length ? { lyrics: lines } : {}),
        ...(typeof detail.position === 'number' &&
        Number.isFinite(detail.position) &&
        detail.position >= 0 &&
        detail.position <= 86_400_000
          ? { position: detail.position, positionAt }
          : {}),
      };
    }
    return output;
  }
}
