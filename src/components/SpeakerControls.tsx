import { Music2, Pause, Play, SkipBack, SkipForward, Square } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { currentLyric } from '../../shared/lyrics';
import { SpeakerVoiceInput } from './SpeakerVoiceInput';
import { useSpeakerSync } from '../hooks/useSpeakerSync';
import { speakerPlaying } from '../../shared/speaker';
import { isPrimaryAction } from '../../shared/control-policy';
import type { ActionView, Device } from '../../shared/types';
import { SpeakerProgress } from './SpeakerProgress';

export function SpeakerControls({
  device,
  disabled,
  onAction,
  onVoice,
  compact = false,
  children,
  onOpenMusic,
  voice = true,
}: {
  device: Device;
  disabled: boolean;
  onAction: (device: Device, action: ActionView, input: unknown[]) => void;
  onVoice: (device: Device, text: string) => Promise<boolean>;
  compact?: boolean;
  voice?: boolean;
  children?: ReactNode;
  onOpenMusic?: (device: Device) => void;
}) {
  const actions = device.actions.filter((action) => isPrimaryAction('speaker', action));
  const play = actions.find((a) => a.name === 'play') ?? actions.find((a) => /^play/.test(a.name));
  const pause = actions.find((a) => a.name === 'pause');
  const syncError = useSpeakerSync(device, disabled);
  const playing = speakerPlaying(device);
  const toggle = playing === true ? (pause ?? play) : (play ?? pause);
  const transport = [
    {
      action: actions.find((a) => /^(previous|prev)/.test(a.name)),
      label: '上一首',
      Icon: SkipBack,
    },
    {
      action: toggle,
      label: toggle?.name === 'pause' ? '暂停' : '播放',
      Icon: toggle?.name === 'pause' ? Pause : Play,
    },
    { action: actions.find((a) => /^next/.test(a.name)), label: '下一首', Icon: SkipForward },
  ];
  return (
    <div className="speaker-controls">
      {compact ? (
        <div className="speaker-compact-row">
          <div className="speaker-transport" aria-label="音箱播放控制">
            {transport.map(({ action, label, Icon }, index) => (
              <button
                key={index}
                type="button"
                className={index === 1 ? 'transport-main' : ''}
                aria-label={label}
                title={label}
                disabled={disabled || !action}
                onClick={() => action && onAction(device, action, [])}
              >
                <Icon size={index === 1 ? 27 : 23} />
              </button>
            ))}
          </div>
          <div
            className={`speaker-now-playing ${device.nowPlaying?.stale ? 'stale' : ''}`}
            aria-label="当前歌曲"
            aria-live="polite"
          >
            <button
              type="button"
              className="speaker-record-button"
              aria-label="打开音乐与歌单"
              title="选歌、歌单与播放模式"
              disabled={!onOpenMusic}
              onClick={() => onOpenMusic?.(device)}
            >
              <SpeakerRecord
                key={device.nowPlaying?.cover || 'default'}
                cover={device.nowPlaying?.cover}
                playing={playing === true && !device.nowPlaying?.stale}
              />
            </button>
            <SpeakerTrackText device={device} />
          </div>
        </div>
      ) : (
        actions.length > 0 && (
          <>
            <div className="control-section-heading">
              <h4>播放控制</h4>
            </div>
            <div className="speaker-playback">
              {actions.map((action) => {
                const Icon = /^play/.test(action.name)
                  ? Play
                  : /^pause/.test(action.name)
                    ? Pause
                    : /^next/.test(action.name)
                      ? SkipForward
                      : /^(previous|prev)/.test(action.name)
                        ? SkipBack
                        : Square;
                return (
                  <button
                    key={`${action.siid}.${action.aiid}`}
                    className="button secondary small"
                    disabled={disabled}
                    onClick={() => onAction(device, action, [])}
                  >
                    <Icon size={17} />
                    {action.description || action.name}
                  </button>
                );
              })}
            </div>
          </>
        )
      )}
      {compact && playing === null && (
        <div className="speaker-state-unknown">
          <span>{syncError || '播放状态待同步'}</span>
          {pause && (
            <button
              className="text-button"
              type="button"
              disabled={disabled}
              onClick={() => onAction(device, pause, [])}
            >
              暂停
            </button>
          )}
        </div>
      )}
      {children}
      {compact && <SpeakerProgress device={device} disabled={disabled} />}
      {voice && <SpeakerVoiceInput device={device} disabled={disabled} onVoice={onVoice} />}
    </div>
  );
}

export function SpeakerRecord({ cover, playing }: { cover?: string; playing: boolean }) {
  const [failed, setFailed] = useState(false);
  return (
    <div
      className="speaker-turntable"
      aria-label={cover && !failed ? '当前歌曲专辑封面' : '唱片封面暂不可用'}
    >
      <div className={`speaker-record ${playing ? 'playing' : ''}`}>
        <div className="speaker-record-label">
          {cover && !failed ? (
            <img src={cover} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
          ) : (
            <Music2 size={14} />
          )}
        </div>
      </div>
      <span className="speaker-record-arm" aria-hidden="true" />
    </div>
  );
}

export function SpeakerTrackText({ device }: { device: Device }) {
  const playing = speakerPlaying(device) === true;
  const hasLyrics = !!device.nowPlaying?.lyrics?.length && !device.nowPlaying.stale;
  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    setClock(Date.now());
    if (!playing || !hasLyrics) return;
    const timer = setInterval(() => setClock(Date.now()), 500);
    return () => clearInterval(timer);
  }, [playing, hasLyrics, device.nowPlaying?.updatedAt]);
  const lyric = currentLyric(device.nowPlaying, playing, clock);
  return (
    <div className="speaker-track-text">
      <strong
        title={`${device.nowPlaying?.title || ''}${device.nowPlaying?.artist ? ` · ${device.nowPlaying.artist}` : ''}`}
      >
        {device.nowPlaying?.title || '暂无歌曲信息'}
        {device.nowPlaying?.artist && (
          <span className="speaker-song-artist"> · {device.nowPlaying.artist}</span>
        )}
      </strong>
      <span className="speaker-lyric" title={lyric}>
        {lyric}
      </span>
      {device.nowPlaying?.stale && <small>上次播放信息</small>}
    </div>
  );
}
