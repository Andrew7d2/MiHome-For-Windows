import { UserVisibleError } from '../../shared/errors';
// 播放请求结构参考 MiService / hass-xiaomi-miot；已增加资源校验和歌单适配。
// 原始许可及修改声明见 licenses/REFERENCE-SOURCES.md。
export function protocol3Music(
  rows: unknown[],
  listId: string,
  audioId: string,
  position?: number,
) {
  const items = rows.flatMap((value) => {
    const row = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
    const id =
      typeof row.audioID === 'string'
        ? row.audioID
        : typeof row.audioId === 'string'
          ? row.audioId
          : '';
    const raw = typeof row.playUrl === 'string' ? row.playUrl : '';
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return [];
    }
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      /[\x00-\x20\\]/.test(raw) ||
      raw.length > 8192
    )
      return [];
    if (typeof row.unplayableCode === 'number' && row.unplayableCode !== 0) return [];
    if (!/^[a-z\d_.:-]{1,200}$/i.test(id)) return [];
    const provider =
      typeof row.staticOrigin === 'string' && row.staticOrigin ? row.staticOrigin : row.origin;
    const cpId =
      typeof row.originSongID === 'string'
        ? row.originSongID
        : typeof row.originSongIDNonempty === 'string'
          ? row.originSongIDNonempty
          : '';
    if (typeof provider !== 'string' || !/^[a-z\d_.-]{1,40}$/i.test(provider) || !cpId) return [];
    const duration =
      typeof row.duration === 'number' && Number.isFinite(row.duration) && row.duration >= 0
        ? Math.round(row.duration * (row.duration < 86400 ? 1000 : 1))
        : 0;
    const offset =
      id === audioId && position !== undefined
        ? position
        : typeof row.offsetInMs === 'number' && row.offsetInMs >= 0
          ? row.offsetInMs
          : 0;
    return [
      {
        item_id: {
          audio_id: id,
          cp: { id: cpId, name: provider, album_id: String(row.albumID ?? '-1'), episode_index: 0 },
        },
        stream: {
          url: raw,
          authentication: row.authentication === true,
          offset_in_ms: Math.round(offset),
          duration_in_ms: duration,
        },
      },
    ];
  });
  if (!items.some((item) => item.item_id.audio_id === audioId))
    throw new UserVisibleError('这首歌暂时没有可用的播放资源，可能受会员或版权限制。');
  const music = {
    payload: {
      audio_type: 'MUSIC',
      audio_items: items,
      ...(/^\d{1,20}$/.test(listId) ? { favorites_id: listId } : {}),
      needs_loadmore: false,
      list_params: {
        listId,
        origin: items[0].item_id.cp.name,
        type: 'MUSIC',
        loadmore_offset: rows.length,
      },
    },
    play_behavior: 'REPLACE_ALL',
  };
  // favorites_id 保留有符号 64 位整数原文。
  const encoded = JSON.stringify(music).replace(
    /"favorites_id":"(\d{1,20})"/g,
    '"favorites_id":$1',
  );
  if (Buffer.byteLength(encoded) > 768 * 1024)
    throw new UserVisibleError('这个歌单过大，暂时无法整单切换。');
  return { startaudioid: audioId, music: encoded };
}
