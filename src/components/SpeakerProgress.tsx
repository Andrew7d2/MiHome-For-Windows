import { useEffect, useRef, useState } from 'react';
import { bridge } from '../bridge';
import { speakerPlaying } from '../../shared/speaker';
import { playbackTime, speakerPosition } from '../../shared/speaker-progress';
import type { Device } from '../../shared/types';

export function SpeakerProgress({ device, disabled }: { device: Device; disabled: boolean }) {
  const track = device.nowPlaying,
    playing = speakerPlaying(device) === true;
  const [clock, setClock] = useState(Date.now());
  const [draft, setDraft] = useState<number | null>(null);
  const pendingDraft = useRef<{ position: number; id: string } | null>(null);
  const lock = useRef(false),
    alive = useRef(true);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    pendingDraft.current = null;
    setDraft(null);
    setError('');
  }, [track?.id]);
  const advancing = playing && !!track && !track.stale;
  useEffect(() => {
    setClock(Date.now());
    if (!advancing) return;
    const timer = setInterval(() => setClock(Date.now()), 500);
    return () => clearInterval(timer);
  }, [advancing, track?.updatedAt, track?.positionAt]);
  const duration = track?.duration ?? 0;
  const position = draft ?? speakerPosition(track, playing, clock);
  const unavailable =
    disabled ||
    busy ||
    !device.online ||
    !track?.id ||
    !duration ||
    track.stale ||
    typeof track.position !== 'number';
  const commit = async () => {
    const selected = pendingDraft.current;
    pendingDraft.current = null;
    if (!selected || lock.current) return;
    if (unavailable || selected.id !== track?.id) {
      setDraft(null);
      return;
    }
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await bridge.seekSpeaker(device.did, selected.position, selected.id);
    } catch (e) {
      if (alive.current) setError((e as Error).message);
    } finally {
      lock.current = false;
      if (alive.current) {
        setBusy(false);
        setDraft(null);
      }
    }
  };
  return (
    <div className="speaker-progress">
      <div className="speaker-progress-row">
        <label htmlFor={`speaker-progress-${device.did}`}>进度</label>
        <input
          id={`speaker-progress-${device.did}`}
          aria-label="播放进度"
          type="range"
          min={0}
          max={Math.max(0, duration - 1)}
          step={1000}
          value={Math.min(position, Math.max(0, duration - 1))}
          disabled={unavailable}
          aria-valuetext={
            duration ? `${playbackTime(position)} / ${playbackTime(duration)}` : '进度待同步'
          }
          style={{
            background: `linear-gradient(to right, #10b98e ${duration ? Math.min(100, (position / duration) * 100) : 0}%, #d9e9e1 0)`,
          }}
          onChange={(e) => {
            const value = Number(e.target.value);
            setDraft(value);
            pendingDraft.current = { position: value, id: track?.id ?? '' };
          }}
          onPointerUp={() => void commit()}
          onPointerCancel={() => {
            pendingDraft.current = null;
            setDraft(null);
          }}
          onKeyUp={(e) => {
            if (
              [
                'ArrowLeft',
                'ArrowRight',
                'ArrowUp',
                'ArrowDown',
                'Home',
                'End',
                'PageUp',
                'PageDown',
              ].includes(e.key)
            )
              void commit();
          }}
          onBlur={() => void commit()}
        />
        <span className="speaker-progress-time">
          {duration ? `${playbackTime(position)} / ${playbackTime(duration)}` : '--:-- / --:--'}
        </span>
      </div>
      {busy && <small role="status">正在调整播放进度…</small>}
      {error && (
        <small className="speaker-progress-error" role="alert">
          {error}
        </small>
      )}
    </div>
  );
}
