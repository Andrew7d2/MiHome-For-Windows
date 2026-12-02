export interface LyricLine {
  at: number;
  text: string;
}

export function parseLyrics(input: unknown): LyricLine[] {
  if (typeof input !== 'string' || input.length > 128 * 1024) return [];
  const text = input
    .replace(/&#(x[\da-f]+|\d+);/gi, (_match, code: string) => {
      const value = code[0].toLowerCase() === 'x' ? parseInt(code.slice(1), 16) : Number(code);
      return value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : '';
    })
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
  const offset = Number(/\[offset:([+-]?\d+)\]/i.exec(text)?.[1] ?? 0);
  const lines: LyricLine[] = [];
  for (const line of text.split(/\r?\n/).slice(0, 3000)) {
    const times = [...line.matchAll(/\[(\d{1,3}):([0-5]\d)(?:[.:](\d{1,3}))?\]/g)];
    const words = line
      .replace(/\[[^\]]*\]/g, '')
      .replace(/[\x00-\x1f\x7f]/g, ' ')
      .trim()
      .slice(0, 500);
    if (!words) continue;
    for (const time of times) {
      const at =
        Number(time[1]) * 60_000 +
        Number(time[2]) * 1000 +
        Number((time[3] ?? '').padEnd(3, '0')) +
        offset;
      if (at >= 0 && at <= 86_400_000 && lines.length < 1000) lines.push({ at, text: words });
    }
  }
  return [...new Map(lines.sort((a, b) => a.at - b.at).map((line) => [line.at, line])).values()];
}

export function currentLyric(
  track:
    | {
        lyrics?: LyricLine[];
        position?: number;
        positionAt?: number;
        updatedAt: number;
        stale: boolean;
      }
    | undefined,
  playing: boolean,
  now: number,
): string {
  if (!track?.lyrics?.length) return '暂无歌词';
  if (track.stale) return '歌词等待同步';
  if (typeof track.position !== 'number' || !Number.isFinite(track.position)) return '歌词等待同步';
  const position =
    track.position +
    (playing ? Math.max(0, Math.min(now - (track.positionAt ?? track.updatedAt), 30_000)) : 0);
  return track.lyrics.filter((line) => line.at <= position).at(-1)?.text || '前奏…';
}
