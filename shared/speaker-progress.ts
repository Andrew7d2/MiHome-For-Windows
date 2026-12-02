import type { Device } from './types';
export function speakerPosition(
  track: Device['nowPlaying'],
  playing: boolean,
  now: number,
): number {
  if (!track || typeof track.position !== 'number' || !Number.isFinite(track.position)) return 0;
  const elapsed =
    playing && !track.stale
      ? Math.max(0, Math.min(now - (track.positionAt ?? track.updatedAt), 30000))
      : 0;
  return Math.max(0, Math.min(track.position + elapsed, track.duration ?? 86_400_000));
}
export function playbackTime(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
