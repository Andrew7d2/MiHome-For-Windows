import { UserVisibleError } from '../../shared/errors';
import { Expand, LoaderCircle, Play, RefreshCw, Square, Video, VideoOff } from 'lucide-react';
import {
  forwardRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import type { CameraLens, CameraQuality, CameraSession, Device } from '../../shared/types';
import { cameraErrorMessage } from '../../shared/camera';
import { bridge } from '../bridge';
import { CameraPanTilt } from './CameraPanTilt';

type Phase = 'idle' | 'connecting' | 'playing' | 'error';
type PlaybackState = { phase: Phase; session: CameraSession | null };
type PreviewHandle = { start: (quality: CameraQuality) => Promise<void>; stop: () => void };
const qualities = { sd: '流畅', hd: '高清', full: '原画' } as const;
const lensNames = { primary: '第一镜头', secondary: '第二镜头' } as const;
function lensSleeping(device: Device, lens: CameraLens) {
  return device.properties.some(
    (p) =>
      p.name === 'on' &&
      p.status === 'ok' &&
      (p.value === false || p.value === 0) &&
      (p.siid === 2 ||
        (device.model === 'isa.camera.cw501d' && p.siid === (lens === 'primary' ? 19 : 20))),
  );
}

const CameraPreview = forwardRef<
  PreviewHandle,
  {
    device: Device;
    disabled: boolean;
    lens: CameraLens;
    dual: boolean;
    grouped: boolean;
    quality: CameraQuality;
    onState: (lens: CameraLens, state: PlaybackState) => void;
  }
>(function CameraPreview({ device, disabled, lens, dual, grouped, quality, onState }, ref) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [url, setUrl] = useState('');
  const [message, setMessage] = useState('');
  const [resolution, setResolution] = useState('');
  const [attempt, setAttempt] = useState(0);
  const video = useRef<HTMLVideoElement>(null);
  const session = useRef<CameraSession | null>(null);
  const generation = useRef(0);
  const mounted = useRef(false);
  const availability = useRef({
    did: device.did,
    homeId: device.homeId,
    disabled,
    online: device.online,
  });
  useLayoutEffect(() => {
    availability.current = {
      did: device.did,
      homeId: device.homeId,
      disabled,
      online: device.online,
    };
  }, [device.did, device.homeId, disabled, device.online]);
  const sleeping = lensSleeping(device, lens);
  const did = device.did;
  const release = useCallback(async () => {
    const previous = session.current;
    session.current = null;
    video.current?.pause();
    video.current?.removeAttribute('src');
    video.current?.load();
    try {
      if (previous) await bridge.stopCamera(previous.id);
      else await bridge.cancelCamera(did, lens);
    } catch {}
  }, [did, lens]);
  const stop = useCallback(() => {
    generation.current++;
    void release();
    setUrl('');
    setPhase('idle');
    setResolution('');
    setMessage('');
  }, [release]);
  const fail = useCallback(
    (cause?: unknown, fromBridge = false) => {
      generation.current++;
      void release();
      setUrl('');
      setPhase('error');
      setMessage(cameraErrorMessage(cause, fromBridge));
    },
    [release],
  );
  useEffect(() => {
    onState(lens, { phase, session: session.current });
  }, [phase, url, lens, onState]);
  useEffect(() => {
    const requests = generation;
    mounted.current = true;
    stop();
    const hidden = () => {
      if (document.visibilityState === 'hidden') stop();
    };
    document.addEventListener('visibilitychange', hidden);
    return () => {
      mounted.current = false;
      requests.current++;
      document.removeEventListener('visibilitychange', hidden);
      void release();
    };
  }, [device.homeId, device.online, release, stop]);
  useEffect(() => {
    if (sleeping) stop();
  }, [sleeping, stop]);
  useEffect(() => {
    if (phase !== 'connecting') return;
    const timer = window.setTimeout(
      () => fail(new UserVisibleError('连接超时，请检查网络后重试。')),
      60_000,
    );
    return () => window.clearTimeout(timer);
  }, [phase, attempt, fail]);
  const start = async (nextQuality: CameraQuality) => {
    if (disabled || !device.online || sleeping || document.visibilityState === 'hidden') return;
    const request = ++generation.current;
    const current = () =>
      mounted.current &&
      request === generation.current &&
      document.visibilityState !== 'hidden' &&
      availability.current.did === device.did &&
      availability.current.homeId === device.homeId &&
      availability.current.online;
    setUrl('');
    setMessage('');
    setResolution('');
    setPhase('connecting');
    setAttempt(request);
    await release();
    if (!current()) return;
    if (availability.current.disabled) {
      stop();
      return;
    }
    try {
      const next = await bridge.startCamera(device.did, nextQuality, lens, device.homeId);
      if (!current()) {
        await bridge.stopCamera(next.id).catch(() => {});
        return;
      }
      session.current = next;
      setUrl(next.url);
    } catch (cause) {
      if (current()) fail(cause, true);
    }
  };
  useImperativeHandle(ref, () => ({ start, stop }));
  const matches = (element: HTMLVideoElement) =>
    mounted.current &&
    attempt === generation.current &&
    video.current === element &&
    !!session.current &&
    element.getAttribute('src') === session.current.url &&
    element.currentSrc === session.current.url;
  const updateResolution = (element: HTMLVideoElement) => {
    if (matches(element)) setResolution(`${element.videoWidth} × ${element.videoHeight}`);
  };
  return (
    <div className={`camera-preview ${phase}`} aria-label={dual ? lensNames[lens] : undefined}>
      <video
        key={attempt}
        ref={video}
        src={url || undefined}
        controls={!dual}
        disablePictureInPicture={dual}
        autoPlay
        muted
        playsInline
        preload="none"
        aria-label={`${device.name}${dual ? lensNames[lens] : ''}实时画面`}
        onLoadedMetadata={(event) => updateResolution(event.currentTarget)}
        onResize={(event) => updateResolution(event.currentTarget)}
        onLoadedData={(event) => {
          const element = event.currentTarget;
          if (matches(element))
            void element.play().catch(() => {
              if (matches(element)) fail();
            });
        }}
        onPlaying={(event) => {
          if (matches(event.currentTarget)) setPhase('playing');
        }}
        onError={(event) => {
          if (
            mounted.current &&
            attempt === generation.current &&
            video.current === event.currentTarget &&
            session.current?.url === event.currentTarget.getAttribute('src')
          )
            fail();
        }}
        onEnded={(event) => {
          if (matches(event.currentTarget)) fail();
        }}
      />
      {dual && !grouped && <span className="camera-lens-label">{lensNames[lens]}</span>}
      {!grouped && phase !== 'playing' && (
        <div className="camera-placeholder" role="status" aria-live="polite">
          {phase === 'connecting' ? (
            <LoaderCircle className="camera-loading" size={29} aria-hidden="true" />
          ) : phase === 'error' || !device.online ? (
            <VideoOff size={30} aria-hidden="true" />
          ) : (
            <Video size={31} aria-hidden="true" />
          )}
          <strong>
            {!device.online
              ? '摄像头已离线'
              : sleeping
                ? '镜头已关闭'
                : phase === 'connecting'
                  ? '正在连接画面…'
                  : phase === 'error'
                    ? '暂时无法查看画面'
                    : '画面未播放'}
          </strong>
          {phase === 'error' && (
            <>
              <span>{message}</span>
              {dual && (
                <button
                  type="button"
                  className="camera-retry"
                  disabled={disabled || !device.online || sleeping}
                  onClick={() => void start(quality)}
                >
                  <RefreshCw size={13} />
                  重新连接
                </button>
              )}
            </>
          )}
        </div>
      )}
      {phase === 'playing' && (
        <span className="camera-live-badge">
          <i /> 实时 {resolution && `· ${resolution}`}
        </span>
      )}
    </div>
  );
});

export function CameraControls({ device, disabled }: { device: Device; disabled: boolean }) {
  const [quality, setQuality] = useState<CameraQuality>('full');
  const [states, setStates] = useState<Partial<Record<CameraLens, PlaybackState>>>({});
  const [expanded, setExpanded] = useState(false);
  const [pairing, setPairing] = useState(false);
  const [message, setMessage] = useState('');
  const frame = useRef<HTMLDivElement>(null);
  const primary = useRef<PreviewHandle>(null),
    secondary = useRef<PreviewHandle>(null);
  const dual =
    device.model === 'isa.camera.cw501d' ||
    device.properties.filter((p) => p.service === 'camera-control' && p.name === 'on').length > 1;
  const lenses: CameraLens[] = dual ? ['primary', 'secondary'] : ['primary'];
  const updateState = useCallback((lens: CameraLens, state: PlaybackState) => {
    setStates((previous) => ({ ...previous, [lens]: state }));
  }, []);
  const active = lenses.some((lens) =>
    ['connecting', 'playing'].includes(states[lens]?.phase ?? 'idle'),
  );
  const playing = lenses.some((lens) => states[lens]?.phase === 'playing');
  const failed = lenses.some((lens) => states[lens]?.phase === 'error');
  const connecting = lenses.some((lens) => states[lens]?.phase === 'connecting');
  useEffect(() => {
    if (!pairing) return;
    if (failed || !connecting) {
      setPairing(false);
      return;
    }
    if (playing) {
      const timer = window.setTimeout(() => setPairing(false), 1500);
      return () => window.clearTimeout(timer);
    }
  }, [pairing, failed, connecting, playing]);
  const groupedPhase =
    dual && lenses.every((lens) => (states[lens]?.phase ?? 'idle') === 'idle')
      ? 'idle'
      : dual &&
          ((pairing && connecting && !failed) ||
            lenses.every((lens) => states[lens]?.phase === 'connecting'))
        ? 'connecting'
        : null;
  const sleeping = lenses.every((lens) => lensSleeping(device, lens));
  const start = (next = quality) => {
    if (dual && lenses.every((lens) => !lensSleeping(device, lens))) {
      setPairing(true);
      setStates({
        primary: { phase: 'connecting', session: null },
        secondary: { phase: 'connecting', session: null },
      });
    }
    void primary.current?.start(next);
    if (dual) void secondary.current?.start(next);
  };
  const stop = () => {
    setPairing(false);
    primary.current?.stop();
    secondary.current?.stop();
  };
  const selectQuality = (next: CameraQuality) => {
    if (next === quality) return;
    setQuality(next);
    if (active) start(next);
  };
  const fullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await frame.current?.requestFullscreen();
      setMessage('');
    } catch {
      setMessage('暂时无法进入全屏，请重试。');
    }
  };
  useEffect(() => {
    const changed = () => setExpanded(document.fullscreenElement === frame.current);
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);
  return (
    <section className="camera-controls" aria-label="摄像头画面">
      <div className="camera-heading">
        <h3>实时画面</h3>
        <div className="camera-quality" role="group" aria-label="画面清晰度">
          {(Object.keys(qualities) as CameraQuality[]).map((value) => (
            <button
              key={value}
              type="button"
              className={quality === value ? 'selected' : ''}
              aria-pressed={quality === value}
              disabled={disabled || !device.online}
              onClick={() => selectQuality(value)}
            >
              {qualities[value]}
            </button>
          ))}
        </div>
      </div>
      <div
        className={`camera-frames${dual ? ' dual' : ''}${groupedPhase === 'connecting' ? ' awaiting-frames' : ''}`}
        ref={frame}
        role={dual ? 'group' : undefined}
        aria-label={dual ? '双镜头实时画面' : undefined}
      >
        {lenses.map((lens) => (
          <CameraPreview
            key={`${device.homeId}:${device.did}:${lens}`}
            ref={lens === 'primary' ? primary : secondary}
            device={device}
            disabled={disabled}
            lens={lens}
            dual={dual}
            grouped={!!groupedPhase}
            quality={quality}
            onState={updateState}
          />
        ))}
        {groupedPhase && (
          <div
            className="camera-placeholder camera-group-placeholder"
            role="status"
            aria-live="polite"
          >
            {groupedPhase === 'connecting' ? (
              <LoaderCircle className="camera-loading" size={29} aria-hidden="true" />
            ) : !device.online ? (
              <VideoOff size={30} aria-hidden="true" />
            ) : (
              <Video size={31} aria-hidden="true" />
            )}
            <strong>
              {!device.online
                ? '摄像头已离线'
                : sleeping
                  ? '镜头已关闭'
                  : groupedPhase === 'connecting'
                    ? '正在连接画面…'
                    : '画面未播放'}
            </strong>
          </div>
        )}
        {expanded && (
          <button
            type="button"
            className="camera-exit-fullscreen"
            onClick={() => void fullscreen()}
          >
            退出全屏
          </button>
        )}
      </div>
      <div className="camera-viewing-actions">
        {active ? (
          <button type="button" className="button secondary" onClick={stop}>
            <Square size={15} />
            停止观看
          </button>
        ) : (
          <button
            type="button"
            className="button primary"
            disabled={disabled || !device.online || sleeping}
            onClick={() => start()}
          >
            {failed ? <RefreshCw size={16} /> : <Play size={16} />}
            {failed ? '重新连接' : '查看画面'}
          </button>
        )}
        <button
          type="button"
          className="button secondary camera-fullscreen"
          disabled={!playing}
          onClick={() => void fullscreen()}
        >
          <Expand size={15} />
          全屏
        </button>
      </div>
      {message && (
        <p className="camera-viewing-hint" role="status">
          {message}
        </p>
      )}
      {states.primary?.phase === 'playing' && states.primary.session?.ptz && (
        <CameraPanTilt
          sessionId={states.primary.session.id}
          canReturnHome={states.primary.session.homePosition === true}
          disabled={disabled}
          onError={(cause) => setMessage(cameraErrorMessage(cause, true))}
        />
      )}
    </section>
  );
}
