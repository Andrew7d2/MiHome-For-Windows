import { UserVisibleError } from './errors';
export type SpeakerPlayMode = 'single' | 'list' | 'shuffle';
export const speakerModes: { value: SpeakerPlayMode; label: string; code: number }[] = [
  { value: 'list', label: '列表循环', code: 1 },
  { value: 'single', label: '单曲循环', code: 0 },
  { value: 'shuffle', label: '随机播放', code: 3 },
];
export interface SpeakerSong {
  id: string;
  title: string;
  artist: string;
  cover?: string;
  index: number;
  unavailableReason?: string;
}
export interface SpeakerPlaylist {
  id: string;
  name: string;
  count?: number;
  cover?: string;
}
export interface SpeakerMusicPage {
  listId: string;
  playlists: SpeakerPlaylist[];
  tracks: SpeakerSong[];
  currentId?: string;
  mode: SpeakerPlayMode | null;
  nextOffset?: number;
  total?: number;
  playlistError?: string;
  queueError?: string;
  sourceListId?: string;
  sourceListName?: string;
  deviceQueueCount?: number;
}
export interface SpeakerSelection {
  sourceListId?: string;
  listId: string;
  trackId: string;
  index: number;
}
export function validateSpeakerSelection(value: SpeakerSelection): void {
  if (
    !value ||
    typeof value.listId !== 'string' ||
    !/^(queue|[a-z\d_.:-]{1,200})$/i.test(value.listId) ||
    typeof value.trackId !== 'string' ||
    !/^[a-z\d_.:-]{1,200}$/i.test(value.trackId) ||
    (value.sourceListId !== undefined &&
      (typeof value.sourceListId !== 'string' ||
        !/^[a-z\d_.:-]{1,200}$/i.test(value.sourceListId))) ||
    !Number.isInteger(value.index) ||
    value.index < 0 ||
    value.index > 10000
  )
    throw new UserVisibleError('歌曲选择无效，请刷新列表后重试。');
}
export function speakerModeCode(mode: SpeakerPlayMode): number {
  const selected = speakerModes.find((item) => item.value === mode);
  if (!selected) throw new UserVisibleError('播放模式无效。');
  return selected.code;
}
export function speakerMode(code: unknown): SpeakerPlayMode | null {
  return speakerModes.find((item) => item.code === code)?.value ?? null;
}
export function validateSpeakerSeek(position: number, trackId: string): void {
  if (
    !Number.isInteger(position) ||
    position < 0 ||
    position > 86_400_000 ||
    typeof trackId !== 'string' ||
    !/^[a-z\d_.:-]{1,200}$/i.test(trackId)
  )
    throw new UserVisibleError('播放进度无效，请刷新当前歌曲后重试。');
}
