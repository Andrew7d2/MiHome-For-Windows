import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Camera, Home, MapPin, Moon, RefreshCw, ShieldCheck, WifiOff } from 'lucide-react';
import type { Device, Snapshot } from '../../shared/types';
import { bridge } from '../bridge';
import { Empty, SectionHeading } from './ui';
import { CameraControls } from './CameraControls';
import { orderScope } from '../../shared/device-ui';

type SecurityCamera = Device & { homeName: string };

function cameraPower(device: Device) {
  return device.properties.find(
    (property) =>
      property.siid === 2 &&
      property.piid === 1 &&
      property.name === 'on' &&
      property.access.includes('read') &&
      typeof property.value === 'boolean' &&
      property.status !== 'unavailable',
  );
}

function cameraStatus(device: Device) {
  if (!device.online) return { text: '离线', className: 'offline', icon: WifiOff };
  const power = cameraPower(device);
  if (power?.value === false)
    return {
      text: power.status === 'ok' ? '休眠中' : '上次状态：休眠',
      className: 'sleeping',
      icon: Moon,
    };
  return { text: '在线', className: 'online', icon: ShieldCheck };
}

export function SecurityPage({
  snapshot,
  busy,
  onOpen,
  onSave,
}: {
  snapshot: Snapshot;
  busy: boolean;
  onOpen: (device: Device) => Promise<void>;
  onSave?: (settings: Snapshot['settings']) => Promise<void>;
}) {
  const scope = JSON.stringify([
    snapshot.mode,
    snapshot.account?.id ?? '',
    snapshot.homes.map((home) => home.id).sort(),
  ]);
  const request = useRef(0);
  const latestDevices = useRef(snapshot.devices);
  useLayoutEffect(() => {
    latestDevices.current = snapshot.devices;
  }, [snapshot.devices]);
  const [result, setResult] = useState<{
    scope: string;
    cameras: SecurityCamera[];
    loading: boolean;
    error: string;
    baseline?: Device[];
  }>({ scope, cameras: [], loading: true, error: '' });
  const refresh = useCallback(async () => {
    const revision = ++request.current;
    setResult((previous) => ({
      scope,
      cameras: previous.scope === scope ? previous.cameras : [],
      loading: true,
      error: '',
    }));
    try {
      const cameras = await bridge.securityCameras();
      if (revision !== request.current) return;
      const unique = new Map(cameras.map((device) => [device.did, device]));
      setResult({
        scope,
        cameras: [...unique.values()],
        loading: false,
        error: '',
        baseline: latestDevices.current,
      });
    } catch {
      if (revision !== request.current) return;
      setResult((previous) => ({
        scope,
        cameras: previous.scope === scope ? previous.cameras : [],
        loading: false,
        error: '暂时无法加载摄像头，请稍后重试。',
      }));
    }
  }, [scope]);

  useEffect(() => {
    const requests = request;
    void refresh();
    return () => {
      requests.current++;
    };
  }, [refresh]);

  const current = result.scope === scope;
  const cameras = current
    ? result.cameras.map((camera) => {
        const device = snapshot.devices.find(
          (d) => d.did === camera.did && d.homeId === camera.homeId && d.model === camera.model,
        );
        const baseline = result.baseline?.find(
          (d) => d.did === camera.did && d.homeId === camera.homeId,
        );
        const updatedAt = (d: Device) => Math.max(0, ...d.properties.map((p) => p.updatedAt ?? 0));
        return device && device !== baseline && updatedAt(device) >= updatedAt(camera)
          ? { ...camera, ...device }
          : camera;
      })
    : [];
  const loading = !current || result.loading;
  const error = current ? result.error : '';
  const sleeping = cameras.filter(
    (device) => device.online && cameraPower(device)?.value === false,
  ).length;

  return (
    <div className="security-page">
      <section className="panel security-overview" aria-label="家庭安防">
        <SectionHeading title="家里的每一处，随时安心" subtitle="集中查看各个家庭的摄像头">
          <button
            className="button secondary small"
            disabled={busy || loading}
            onClick={() => void refresh()}
          >
            <RefreshCw size={15} className={loading ? 'security-loading' : ''} />
            {loading ? '正在刷新' : '刷新摄像头'}
          </button>
        </SectionHeading>
        <div className="security-overview-counts" aria-live="polite">
          <span>
            <b>{cameras.length}</b> 台摄像头
          </span>
          <span>
            <i className="status-dot" />
            <b>{cameras.filter((device) => device.online).length}</b> 台在线
          </span>
          <span>
            <Moon size={15} />
            <b>{sleeping}</b> 台休眠
          </span>
        </div>
      </section>

      {!!snapshot.securityFailures?.length && (
        <div className="security-error" role="status">
          未能读取：{snapshot.securityFailures.map((home) => home.name).join('、')}
          。其他家庭已正常显示，可点击刷新重试。
        </div>
      )}
      {error && (
        <div className="security-error" role="alert">
          <span>{error}</span>
          <button
            className="button secondary small"
            disabled={busy || loading}
            onClick={() => void refresh()}
          >
            重试
          </button>
        </div>
      )}

      {cameras.length > 0 ? (
        <div className="security-camera-grid" aria-label="摄像头列表" aria-busy={loading}>
          {cameras.map((device) => {
            const status = cameraStatus(device);
            const StatusIcon = status.icon;
            const trayScope = orderScope({ ...snapshot, homeId: device.homeId ?? '' });
            const ids = snapshot.settings.trayCameraIds?.[trayScope] ?? [];
            const inTray = ids.includes(device.did);
            return (
              <article className="panel security-camera-card" key={`${scope}:${device.did}`}>
                <div className="security-camera-heading">
                  <span className="security-camera-icon">
                    <Camera size={27} strokeWidth={1.6} />
                  </span>
                  <div>
                    <h3>{device.name}</h3>
                    <span className={`security-camera-status ${status.className}`}>
                      <StatusIcon size={13} />
                      {status.text}
                    </span>
                  </div>
                </div>
                <div className="security-camera-location">
                  <span>
                    <Home size={14} />
                    {device.homeName || '未命名家庭'}
                  </span>
                  <span>
                    <MapPin size={14} />
                    {device.roomName || '未分配房间'}
                  </span>
                </div>
                <CameraControls device={device} disabled={busy} />
                {onSave && device.homeId && (
                  <label className="security-camera-location">
                    <input
                      type="checkbox"
                      checked={inTray}
                      disabled={busy}
                      onChange={() =>
                        void onSave({
                          ...snapshot.settings,
                          trayCameraIds: {
                            ...snapshot.settings.trayCameraIds,
                            [trayScope]: inTray
                              ? ids.filter((id) => id !== device.did)
                              : [...ids, device.did],
                          },
                        })
                      }
                    />
                    在托盘显示
                  </label>
                )}
                <button
                  type="button"
                  className="button secondary small camera-settings-button"
                  disabled={busy || loading}
                  aria-label={`摄像头设置 ${device.name}`}
                  onClick={() => void onOpen(device)}
                >
                  摄像头设置
                </button>
              </article>
            );
          })}
        </div>
      ) : loading ? (
        <section className="panel security-empty" role="status">
          <RefreshCw className="security-loading" size={25} />
          <p>正在加载摄像头…</p>
        </section>
      ) : !error ? (
        <section className="panel">
          <Empty
            icon={Camera}
            title="暂无摄像头"
            body="在米家添加摄像头后，点击刷新即可在这里查看。"
          />
        </section>
      ) : null}
    </div>
  );
}
