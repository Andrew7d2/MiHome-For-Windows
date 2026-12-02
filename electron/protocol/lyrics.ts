import { parseLyrics, type LyricLine } from '../../shared/lyrics';
import { boundedFetch, parseJson, object, type FetchLike } from './transport';

/* 歌词按提供方精确编号读取。 */
export function qqLyricKey(row: Record<string, unknown>): string | undefined {
  const provider = String(row.cpName ?? '').toLowerCase();
  const id = String(row.cpId ?? '');
  return ['xiaowei', 'qq', 'qqmusic'].includes(provider) && /^[a-z\d]{1,64}$/i.test(id)
    ? id
    : undefined;
}
export async function readQqLyrics(id: string, fetcher: FetchLike): Promise<LyricLine[]> {
  if (!/^[a-z\d]{1,64}$/i.test(id)) return [];
  try {
    const query = new URLSearchParams({
      format: 'json',
      nobase64: '1',
      [/^\d+$/.test(id) ? 'musicid' : 'songmid']: id,
    });
    const result = await boundedFetch(
      fetcher,
      'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?' + query,
      {
        headers: { Referer: 'https://y.qq.com/' },
        redirect: 'error',
      },
      2000,
      128 * 1024,
    );
    const data = object(parseJson(result.body));
    if (result.response.status !== 200 || data.code !== 0 || typeof data.lyric !== 'string')
      return [];
    const text =
      /\[\d+:\d+/.test(data.lyric) || data.lyric.includes('&#')
        ? data.lyric
        : /^[\da-z+/=\s]+$/i.test(data.lyric)
          ? Buffer.from(data.lyric, 'base64').toString('utf8')
          : '';
    return parseLyrics(text);
  } catch {
    return [];
  }
}
