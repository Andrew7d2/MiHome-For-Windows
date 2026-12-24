import { errorMessage } from '../../shared/errors';
import {
  useEffect,
  useLayoutEffect,
  useEffectEvent,
  useRef,
  useState,
  type ComponentProps,
} from 'react';
import { operationScope } from '../../shared/operation-scope';
import type {
  ActionView,
  Device,
  PropertyView,
  Scene,
  Settings,
  Snapshot,
} from '../../shared/types';
import { bridge } from '../bridge';
import type { SettingsPage } from '../components/SettingsPage';
import type { Confirmation } from '../lib/navigation';
import type { useSession } from './useHomeData';
import { orderScope } from '../../shared/device-ui';
import { isSpeakerDevice } from '../../shared/speaker';

export function useHomeActions({
  snapshot,
  setSnapshot,
  setError,
  setToast,
  perform,
  startLogin,
}: ReturnType<typeof useSession>) {
  const [selectedRoom, setSelectedRoom] = useState<string | null>(null);

  const [selectedDevice, setSelectedDevice] = useState<Device | null>(null);

  const [deviceLoading, setDeviceLoading] = useState(false);

  const deviceRequest = useRef(0);
  const deviceIntent = useRef(0);
  const pendingSecurityCamera = useRef<Device | null>(null);
  const securityRequest = useRef(0);
  const latestSnapshot = useRef(snapshot);
  useLayoutEffect(() => {
    latestSnapshot.current = snapshot;
  }, [snapshot]);
  type CameraVisit = {
    mode: Snapshot['mode'];
    account: string;
    origin: string;
    target: string;
    closed: boolean;
    cancelled: boolean;
    selection: number;
    selecting: boolean;
  };
  const cameraVisit = useRef<CameraVisit | null>(null);
  const returningHome = useRef<CameraVisit | null>(null);
  const sameAccount = (value: Snapshot | null, visit: CameraVisit) =>
    value?.mode === visit.mode && (value?.account?.id ?? '') === visit.account;
  const discardCameraVisit = () => {
    if (cameraVisit.current) cameraVisit.current.cancelled = true;
    if (returningHome.current) returningHome.current.cancelled = true;
    cameraVisit.current = null;
    returningHome.current = null;
    pendingSecurityCamera.current = null;
    securityRequest.current++;
  };
  useEffect(() => discardCameraVisit(), [snapshot?.mode, snapshot?.account?.id]);

  const returnToOriginalHome = async (visit: CameraVisit, confirmed = latestSnapshot.current) => {
    const current = latestSnapshot.current;
    if (
      visit.cancelled ||
      visit.origin === visit.target ||
      !sameAccount(current, visit) ||
      !sameAccount(confirmed, visit) ||
      current?.settings.returnHomeAfterCamera === false ||
      confirmed?.homeId !== visit.target ||
      !confirmed.homes.some((home) => home.id === visit.origin)
    )
      return;
    const revision = securityRequest.current;
    returningHome.current = visit;
    try {
      const next = await bridge.selectHome(visit.origin);
      if (revision === securityRequest.current && sameAccount(latestSnapshot.current, visit))
        setSnapshot(next);
    } catch (cause) {
      if (revision === securityRequest.current && sameAccount(latestSnapshot.current, visit))
        setError(errorMessage(cause));
    } finally {
      if (returningHome.current === visit) returningHome.current = null;
    }
  };

  const scope = operationScope(snapshot);
  const [pendingConfirm, setPendingConfirm] = useState<(Confirmation & { scope: string }) | null>(
    null,
  );
  const confirm = pendingConfirm?.scope === scope ? pendingConfirm : null;
  const setConfirm = (value: Confirmation | null) =>
    setPendingConfirm(value && { ...value, scope });
  const [confirmationError, setConfirmationError] = useState('');
  const submittingConfirmation = useRef(false);

  useLayoutEffect(() => {
    setPendingConfirm((value) => (value?.scope === scope ? value : null));
  }, [scope]);
  useEffect(() => setConfirmationError(''), [confirm]);
  useEffect(() => {
    setSelectedDevice((current) =>
      current
        ? (snapshot?.devices.find((device) => device.did === current.did) ?? current)
        : current,
    );
  }, [snapshot?.devices]);

  useEffect(() => {
    deviceRequest.current++;
    setDeviceLoading(false);
    setSelectedDevice(null);
    setSelectedRoom(null);
  }, [snapshot?.mode, snapshot?.account?.id, snapshot?.homeId]);

  const loadPendingDevice = useEffectEvent((device: Device) => {
    void loadDevice(device);
  });
  useEffect(() => {
    const pending = pendingSecurityCamera.current;
    if (!pending || pending.homeId !== snapshot?.homeId) return;
    const device = snapshot?.devices.find((device) => device.did === pending.did);
    if (!device) return;
    pendingSecurityCamera.current = null;
    loadPendingDevice(device);
  }, [snapshot?.mode, snapshot?.homeId, snapshot?.devices]);

  const enterDemo = () => {
    const action = async () => {
      setSnapshot(await bridge.setDemo(true, scope));
      setToast('已进入演示模式，所有数据与操作均为模拟');
    };
    if (snapshot?.mode === 'live')
      setConfirm({
        title: '切换到演示模式',
        body: '当前账号会断开连接。演示设备和数据仅保存在本地，不会控制真实设备。',
        action,
      });
    else void perform('demo', action);
  };

  const openDevice = async (d: Device) => {
    const intent = ++deviceIntent.current;
    pendingSecurityCamera.current = null;
    if (returningHome.current || cameraVisit.current?.closed || cameraVisit.current?.selecting) {
      const current = latestSnapshot.current;
      if (!current) return;
      const revision = securityRequest.current + 1;
      try {
        await selectHome(d.homeId ?? current.homeId, true);
      } catch (cause) {
        if (revision === securityRequest.current) setError(errorMessage(cause));
        return;
      }
      if (
        revision !== securityRequest.current ||
        intent !== deviceIntent.current ||
        latestSnapshot.current?.mode !== current.mode ||
        latestSnapshot.current?.account?.id !== current.account?.id
      )
        return;
    }
    return loadDevice(d, intent);
  };

  const loadDevice = async (d: Device, intent = ++deviceIntent.current) => {
    if (intent !== deviceIntent.current) return;
    const request = ++deviceRequest.current;
    setSelectedRoom((current) =>
      current && current !== (d.roomName || '未分配房间') ? null : current,
    );
    setSelectedDevice(d);
    setDeviceLoading(true);
    setError('');
    try {
      const device = await bridge.getDevice(d.did);
      if (request === deviceRequest.current) setSelectedDevice(device);
    } catch (e) {
      if (request === deviceRequest.current) setError(errorMessage(e));
    } finally {
      if (request === deviceRequest.current) setDeviceLoading(false);
    }
  };

  const openSecurityCamera = async (device: Device) => {
    const intent = ++deviceIntent.current;
    const revision = ++securityRequest.current;
    const previous = cameraVisit.current ?? returningHome.current;
    const replacingNavigation =
      !!previous && (previous.selecting || returningHome.current === previous);
    if (!device.homeId || (snapshot?.homeId === device.homeId && !replacingNavigation))
      return loadDevice(device, intent);
    if (!snapshot) return;
    const visit =
      previous &&
      !previous.closed &&
      sameAccount(snapshot, previous) &&
      snapshot.homeId === previous.target
        ? previous
        : {
            mode: snapshot.mode,
            account: snapshot.account?.id ?? '',
            origin:
              previous && sameAccount(snapshot, previous) && replacingNavigation
                ? previous.origin
                : snapshot.homeId,
            target: device.homeId,
            closed: false,
            cancelled: false,
            selection: revision,
            selecting: true,
          };
    if (previous && previous !== visit) previous.cancelled = true;
    returningHome.current = null;
    visit.target = device.homeId;
    visit.selection = revision;
    visit.selecting = true;
    cameraVisit.current = visit;
    pendingSecurityCamera.current = device;
    try {
      const next = await bridge.selectHome(device.homeId);
      if (visit.selection === revision) visit.selecting = false;
      if (revision !== securityRequest.current) {
        if (
          visit.selection === revision &&
          visit.closed &&
          cameraVisit.current === visit &&
          next.homeId === visit.target
        ) {
          cameraVisit.current = null;
          await returnToOriginalHome(visit, next);
        }
        return;
      }
      if (!sameAccount(next, visit) || !sameAccount(latestSnapshot.current, visit)) return;
      if (
        next.homeId !== device.homeId ||
        !next.devices.some((current) => current.did === device.did)
      ) {
        pendingSecurityCamera.current = null;
        setError('摄像头已移除或家庭已变化，请刷新安防页面。');
        return;
      }
      setSnapshot(next);
    } catch (error) {
      if (visit.selection === revision) visit.selecting = false;
      if (visit.closed && cameraVisit.current === visit && visit.selection === revision)
        cameraVisit.current = null;
      if (revision !== securityRequest.current) return;
      pendingSecurityCamera.current = null;
      if (cameraVisit.current === visit) cameraVisit.current = null;
      setError(error instanceof Error ? error.message : '暂时无法打开摄像头，请重试。');
    }
  };

  const selectHome = async (id: string, preserveDeviceIntent = false) => {
    if (!preserveDeviceIntent) deviceIntent.current++;
    discardCameraVisit();
    deviceRequest.current++;
    setSelectedDevice(null);
    setSelectedRoom(null);
    setDeviceLoading(false);
    const revision = securityRequest.current;
    const mode = snapshot?.mode;
    const account = snapshot?.account?.id;
    const next = await bridge.selectHome(id);
    if (
      revision === securityRequest.current &&
      latestSnapshot.current?.mode === mode &&
      latestSnapshot.current?.account?.id === account
    )
      setSnapshot(next);
  };

  const saveSettings = (base: Snapshot, settings: Settings) =>
    bridge.saveSettings(settings, base.settings, orderScope(base));

  const favorite = async (did: string) => {
    if (!snapshot) return;
    const ids = snapshot.settings.favoriteIds;
    await perform('favorite', async () =>
      setSnapshot(
        await saveSettings(snapshot, {
          ...snapshot.settings,
          favoriteIds: ids.includes(did) ? ids.filter((x) => x !== did) : [...ids, did],
        }),
      ),
    );
  };

  const writeLock = useRef(false);
  const requestWrite = async (d: Device, p: PropertyView, value: unknown): Promise<boolean> => {
    if (writeLock.current) return false;
    writeLock.current = true;
    const request = deviceRequest.current;
    let success = false;
    try {
      await perform('property', async () => {
        const device = await bridge.setProperty({ did: d.did, siid: p.siid, piid: p.piid, value });
        if (request === deviceRequest.current)
          setSelectedDevice((current) => (current?.did === d.did ? device : current));
        success = true;
      });
    } finally {
      writeLock.current = false;
    }
    return success;
  };
  const saveOrder = async (
    key:
      | 'deviceOrders'
      | 'controlOrders'
      | 'roomOrders'
      | 'statusOrders'
      | 'energyOrders'
      | 'trayShortcutOrders',
    ids: string[],
    did?: string,
  ) => {
    if (!snapshot) return;
    await perform('order', async () =>
      setSnapshot(
        await saveSettings(snapshot, {
          ...snapshot.settings,
          [key]: { ...snapshot.settings[key], [orderScope(snapshot, did)]: ids },
        }),
      ),
    );
  };

  const requestAction = (d: Device, a: ActionView, input: unknown[]) =>
    setConfirm({
      title: a.description || a.name,
      body: `将在「${d.name}」执行此操作。${snapshot?.mode === 'demo' ? '这是模拟操作。' : '执行后可能立即影响设备。'}${input.length ? ' 参数：' + input.map(String).join('、') : ''}`,
      action: async () => {
        const device = latestSnapshot.current?.devices.find((item) => item.did === d.did);
        if (
          !device ||
          device.model !== d.model ||
          !device.actions.some((item) => item.siid === a.siid && item.aiid === a.aiid)
        )
          throw new Error('设备或操作已变化，请重新确认。');
        setSelectedDevice(await bridge.invokeAction(d.did, a.siid, a.aiid, input, scope));
        if (!isSpeakerDevice(d)) setToast('动作已提交，设备结果请刷新核对');
      },
    });

  const immediateLock = useRef(false);
  async function submit(
    label: string,
    work: () => Promise<unknown>,
    message?: string,
  ): Promise<boolean> {
    if (immediateLock.current) return false;
    immediateLock.current = true;
    let success = false;
    try {
      await perform(label, async () => {
        await work();
        if (message) setToast(message);
        success = true;
      });
    } finally {
      immediateLock.current = false;
    }
    return success;
  }
  const requestScene = (scene: Scene) =>
    void submit('scene', () => bridge.runScene(scene.id), `「${scene.name}」已提交`);
  const requestSpeakerAction = (device: Device, action: ActionView, input: unknown[]) =>
    void submit('speaker', () =>
      bridge.invokeAction(device.did, action.siid, action.aiid, input, scope),
    );

  const closeDetails = () => {
    setPendingConfirm(null);
    deviceIntent.current++;
    const visit = cameraVisit.current;
    pendingSecurityCamera.current = null;
    securityRequest.current++;
    deviceRequest.current++;
    setDeviceLoading(false);
    setSelectedRoom(null);
    setSelectedDevice(null);
    if (visit && !visit.closed) {
      visit.closed = true;
      if (!visit.selecting) {
        cameraVisit.current = null;
        void returnToOriginalHome(visit);
      }
    }
  };

  const backToRoom = () => {
    deviceIntent.current++;
    deviceRequest.current++;
    setDeviceLoading(false);
    setSelectedDevice(null);
  };

  const requestWasher = (d: Device, draft: Record<string, unknown>) =>
    setConfirm({
      title: `开始「${d.name}」洗涤`,
      body: `按当前洗涤计划设置模式与参数，核对后开始洗涤。${snapshot?.mode === 'demo' ? '这是模拟操作。' : '确认后会控制真实洗衣机，请先检查衣物与机盖。'}`,
      action: async () => {
        if (
          !latestSnapshot.current?.devices.some(
            (device) => device.did === d.did && device.model === d.model,
          )
        )
          throw new Error('设备已变化，请重新确认。');
        setSelectedDevice(await bridge.startWasherDraft(d.did, draft, scope));
        setToast('洗涤开始指令已提交，运行状态请以设备为准');
      },
    });

  const requestVoice = (d: Device, text: string) =>
    submit('voice', () => bridge.sendVoice(d.did, text), '文字指令已提交');
  const settingsActions: Omit<ComponentProps<typeof SettingsPage>, 'snapshot' | 'busy'> = {
    save: async (settings) => {
      if (!snapshot) return;
      await perform('settings', async () => {
        setSnapshot(await saveSettings(snapshot, settings));
        setToast('设置已保存');
      });
    },
    login: () => void startLogin(),
    logout: () =>
      setConfirm({
        title: '断开米家账号',
        body: '断开后停止当前账号的设备控制，已保存的加密会话仍保留。可在账号页移除本机保存的账号。',
        action: async () => {
          setSnapshot(await bridge.logout(scope));
          setToast('账号已断开');
        },
      }),
    backup: () =>
      void perform('backup', async () => {
        if (await bridge.backup()) setToast('备份已保存');
      }),
    restore: () =>
      setConfirm({
        title: '导入本地备份',
        body: '选择备份文件后，会替换当前本地设置。备份不会包含账号登录凭据。',
        action: async () => {
          const s = await bridge.restore(scope);
          if (s) {
            setSnapshot(s);
            setToast('本地设置已恢复');
          }
        },
      }),
  };
  const requestTrayScene = requestScene;
  const executeConfirmation = () => {
    if (
      !confirm ||
      confirmationError ||
      submittingConfirmation.current ||
      confirm.scope !== operationScope(latestSnapshot.current)
    )
      return;
    submittingConfirmation.current = true;
    void perform(
      'confirm',
      async () => {
        await confirm.action();
        setPendingConfirm((value) => (value === confirm ? null : value));
      },
      (message) => {
        if (confirm.scope === operationScope(latestSnapshot.current)) setConfirmationError(message);
      },
    ).finally(() => {
      submittingConfirmation.current = false;
    });
  };
  return {
    selectedRoom,
    selectedDevice,
    setSelectedRoom,
    setSelectedDevice,
    deviceLoading,
    confirm,
    confirmationError,
    setConfirm,
    enterDemo,
    openDevice,
    openSecurityCamera,
    selectHome,
    favorite,
    requestWrite,
    saveOrder,
    requestAction,
    requestSpeakerAction,
    requestScene,
    closeDetails,
    backToRoom,
    requestWasher,
    requestVoice,
    settingsActions,
    requestTrayScene,
    executeConfirmation,
  };
}
