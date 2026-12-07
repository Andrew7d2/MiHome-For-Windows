import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronRight,
  ListMusic,
  LoaderCircle,
  Music2,
  Play,
  RefreshCw,
  Repeat,
  Repeat1,
  Shuffle,
  X,
} from 'lucide-react';
import type { Device } from '../../shared/types';
import {
  speakerModes,
  type SpeakerMusicPage,
  type SpeakerSong,
  type SpeakerPlayMode,
} from '../../shared/speaker-music';
import { bridge } from '../bridge';
import './speaker-music.css';
import { SpeakerRecord, SpeakerTrackText } from './SpeakerControls';
import { speakerPlaying } from '../../shared/speaker';

export function SpeakerMusicDrawer({ device, onClose }: { device: Device; onClose: () => void }) {
  const [page, setPage] = useState<SpeakerMusicPage | null>(null);
  const [tab, setTab] = useState<'queue' | 'lists'>('queue');
  const [listId, setListId] = useState('queue');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pendingSong, setPendingSong] = useState<SpeakerSong | null>(null);
  const request = useRef(0),
    alive = useRef(true),
    lock = useRef(false);
  const close = useRef<HTMLButtonElement>(null);
  const closeFromKeyboard = useEffectEvent(onClose);
  useEffect(() => {
    const requests = request;
    alive.current = true;
    const previous = document.activeElement as HTMLElement | null;
    close.current?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        closeFromKeyboard();
      }
    };
    document.addEventListener('keydown', key);
    return () => {
      alive.current = false;
      requests.current++;
      document.removeEventListener('keydown', key);
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  const did = device.did;
  const load = useCallback(
    async (id: string, offset = 0, append = false) => {
      const ticket = ++request.current;
      setLoading(true);
      setError('');
      try {
        const data = await bridge.speakerMusic(did, id, offset);
        if (alive.current && ticket === request.current)
          setPage((previous) =>
            append && previous?.listId === id && previous.sourceListId === data.sourceListId
              ? {
                  ...data,
                  tracks: [...previous.tracks, ...data.tracks].filter(
                    (song, index, all) =>
                      all.findIndex(
                        (other) => other.index === song.index && other.id === song.id,
                      ) === index,
                  ),
                }
              : data,
          );
      } catch (e) {
        if (alive.current && ticket === request.current) setError((e as Error).message);
      } finally {
        if (alive.current && ticket === request.current) setLoading(false);
      }
    },
    [did],
  );
  useEffect(() => {
    setPage((previous) => (previous?.listId === listId ? previous : null));
    void load(listId);
  }, [load, listId]);
  const operate = async (action: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      if (alive.current) setError((e as Error).message);
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  };
  const play = (song: SpeakerSong) =>
    void operate(async () => {
      setPendingSong(song);
      try {
        await bridge.playSpeakerMusic(device.did, {
          listId,
          trackId: song.id,
          index: song.index,
          ...(listId === 'queue' && page?.sourceListId ? { sourceListId: page.sourceListId } : {}),
        });
        if (alive.current)
          setPage((previous) => (previous ? { ...previous, currentId: song.id } : previous));
      } finally {
        if (alive.current) setPendingSong(null);
      }
    });
  const mode = (value: SpeakerPlayMode) =>
    void operate(async () => {
      const confirmed = await bridge.setSpeakerMode(device.did, value);
      if (alive.current)
        setPage((previous) => (previous ? { ...previous, mode: confirmed } : previous));
    });
  const disabled = busy || loading || !device.online;
  const title =
    listId === 'queue'
      ? '当前播放'
      : page?.playlists.find((list) => list.id === listId)?.name || '歌单歌曲';
  return (
    <aside className="detail-drawer speaker-music-drawer" aria-label="音乐与歌单">
      <div className="drawer-header">
        <div>
          <span className="eyebrow">{device.name}</span>
          <h2>音乐与歌单</h2>
        </div>
        <button ref={close} className="icon-button" aria-label="关闭音乐菜单" onClick={onClose}>
          <X size={19} />
        </button>
      </div>
      {(error || pendingSong) && (
        <div
          className={`music-feedback ${error ? 'music-error' : ''}`}
          role={error ? 'alert' : 'status'}
        >
          {error ? (
            <>
              <span>{error}</span>
              <button disabled={busy || loading} onClick={() => void load(listId)}>
                重新读取
              </button>
            </>
          ) : (
            <>
              <LoaderCircle size={16} className="spinning" />
              <span>正在切换至《{pendingSong?.title}》…</span>
            </>
          )}
        </div>
      )}
      <div className="drawer-body">
        <section className="music-player-summary">
          <SpeakerRecord
            key={device.nowPlaying?.cover || 'default'}
            cover={device.nowPlaying?.cover}
            playing={speakerPlaying(device) === true && !device.nowPlaying?.stale}
          />
          <SpeakerTrackText device={device} />
          <button
            className="icon-button"
            aria-label="刷新音乐列表"
            disabled={busy || loading}
            onClick={() => void load(listId)}
          >
            <RefreshCw size={17} className={loading ? 'spinning' : ''} />
          </button>
        </section>
        <section className="music-mode-section" aria-label="播放模式">
          <div className="music-section-label">播放模式{!page?.mode && <small>待读取</small>}</div>
          <div className="music-modes">
            {speakerModes.map((item) => {
              const Icon =
                item.value === 'single' ? Repeat1 : item.value === 'shuffle' ? Shuffle : Repeat;
              return (
                <button
                  key={item.value}
                  aria-pressed={page?.mode === item.value}
                  disabled={disabled || !page}
                  onClick={() => mode(item.value)}
                >
                  <Icon size={17} />
                  <span>{item.label}</span>
                  {page?.mode === item.value && <Check size={12} />}
                </button>
              );
            })}
          </div>
        </section>
        <div className="music-tabs" aria-label="音乐列表切换">
          <button
            aria-pressed={tab === 'queue'}
            disabled={busy}
            onClick={() => {
              setTab('queue');
              setListId('queue');
            }}
          >
            当前播放
          </button>
          <button
            aria-pressed={tab === 'lists'}
            disabled={busy}
            onClick={() => {
              setTab('lists');
              setListId('queue');
            }}
          >
            我的歌单{page && <small>{page.playlists.length}</small>}
          </button>
        </div>
        {page?.playlistError && tab === 'lists' && (
          <p className="music-error">{page.playlistError}</p>
        )}
        {loading && !page ? (
          <div className="music-loading" role="status">
            <LoaderCircle size={22} className="spinning" />
            正在读取音乐…
          </div>
        ) : tab === 'lists' && listId === 'queue' ? (
          <div className="music-playlists">
            {page?.playlists.length
              ? page.playlists.map((list) => (
                  <button
                    className="music-playlist"
                    key={list.id}
                    disabled={busy}
                    onClick={() => setListId(list.id)}
                  >
                    <MusicCover cover={list.cover} />
                    <span>
                      <strong>{list.name}</strong>
                      <small>
                        {list.count === undefined ? '查看歌曲' : `${list.count} 首歌曲`}
                      </small>
                    </span>
                    <ChevronRight size={17} />
                  </button>
                ))
              : !loading &&
                !error && (
                  <div className="music-empty">
                    <ListMusic size={27} />
                    <p>暂无可读取的歌单</p>
                  </div>
                )}
          </div>
        ) : (
          <>
            {page?.queueError && (
              <p className="music-error" role="status">
                {page.queueError}
              </p>
            )}
            <div className="music-list-heading">
              <div>
                {listId !== 'queue' && (
                  <button
                    className="icon-button"
                    aria-label="返回我的歌单"
                    disabled={busy}
                    onClick={() => setListId('queue')}
                  >
                    <ArrowLeft size={17} />
                  </button>
                )}
                <h3>{title}</h3>
                {page?.total !== undefined && <small>{page.total} 首</small>}
              </div>
              {listId !== 'queue' && !!page?.tracks.length && (
                <button
                  className="music-play-all"
                  disabled={disabled}
                  onClick={() => play(page.tracks[0])}
                >
                  <Play size={13} />
                  播放歌单
                </button>
              )}
            </div>
            {listId === 'queue' && page && !page.queueError && (
              <p className="music-list-description">
                {page.sourceListId
                  ? `来自「${page.sourceListName}」 · 已加载 ${page.tracks.length} / ${page.total ?? '—'} 首`
                  : `音箱已缓存的 ${page.total ?? page.tracks.length} 首歌曲`}
              </p>
            )}
            <div className="music-song-list">
              {page?.tracks.map((song) => (
                <button
                  className={`music-song ${page.currentId === song.id ? 'current' : ''}`}
                  key={`${song.index}:${song.id}`}
                  disabled={disabled || !!song.unavailableReason}
                  onClick={() => play(song)}
                  aria-label={`播放 ${song.title} ${song.artist}`}
                >
                  <span className="music-song-index">
                    {page.currentId === song.id ? (
                      <span className="music-equalizer" aria-label="正在播放">
                        ▂▆▃
                      </span>
                    ) : (
                      String(song.index + 1).padStart(2, '0')
                    )}
                  </span>
                  <span className="music-song-copy">
                    <strong title={song.title}>{song.title}</strong>
                    <small title={song.artist}>{song.artist || '歌手信息暂缺'}</small>
                    {song.unavailableReason && <small>{song.unavailableReason}</small>}
                  </span>
                  {pendingSong?.id === song.id ? (
                    <LoaderCircle size={15} className="spinning" />
                  ) : (
                    <Play size={15} />
                  )}
                </button>
              ))}
            </div>
            {!page?.tracks.length && !page?.queueError && !loading && !error && (
              <div className="music-empty">
                <Music2 size={27} />
                <p>{listId === 'queue' ? '当前没有可读取的播放队列' : '这个歌单还没有歌曲'}</p>
              </div>
            )}
            {page?.nextOffset !== undefined && (
              <button
                className="music-load-more"
                disabled={disabled}
                onClick={() => void load(listId, page.nextOffset, true)}
              >
                {loading ? '正在读取…' : '加载更多歌曲'}
              </button>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
function MusicCover({ cover }: { cover?: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="music-cover">
      {cover && !failed ? (
        <img src={cover} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      ) : (
        <Music2 size={22} />
      )}
    </span>
  );
}
