import { UserVisibleError } from './errors';
import type { SpeakerMusicPage, SpeakerPlayMode } from './speaker-music';
export function demoSpeakerMusic(
  listId = 'queue',
  offset = 0,
  mode: SpeakerPlayMode = 'list',
): SpeakerMusicPage {
  const playlists = [
    { id: 'demo-favorites', name: '我喜欢的音乐', count: 4 },
    { id: 'demo-evening', name: '晚间轻听', count: 3 },
  ];
  const titles =
    listId === 'demo-evening'
      ? ['月色微风', '星光小夜曲', '晚安，明天见']
      : ['晴天的旋律', '再见之前的一首很长很长的歌', '日落时分', '慢慢喜欢'];
  if (listId !== 'queue' && !playlists.some((p) => p.id === listId))
    throw new UserVisibleError('歌单已不可用');
  return {
    listId,
    playlists,
    mode,
    currentId: 'demo-song-0',
    total: titles.length,
    tracks: titles.slice(offset, offset + 50).map((title, index) => ({
      id: `demo-song-${index + offset}`,
      title,
      artist: '示例歌手',
      index: index + offset,
    })),
  };
}
