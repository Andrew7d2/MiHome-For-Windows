import { HOME_ACTIONS, homePowerProperties } from '../shared/home-actions';
import { switchValues } from '../shared/device-ui';
import { deviceDiagnostic } from '../shared/diagnostics';
import { demoSpeakerMusic } from '../shared/demo-speaker-music';
import {
  speakerModeCode,
  validateSpeakerSelection,
  validateSpeakerSeek,
  type SpeakerPlayMode,
} from '../shared/speaker-music';
import type { Bridge, Snapshot } from '../shared/types';
import { demoSnapshot, disconnectedSnapshot, demoHistory } from '../shared/demo';
import { isReadOnlyAction, isReadOnlyTelemetry } from '../shared/control-policy';
let current: Snapshot =
  typeof location !== 'undefined' && location.search.includes('demo=1')
    ? demoSnapshot()
    : disconnectedSnapshot();
const listeners = new Set<(s: Snapshot) => void>();
const copy = () => structuredClone(current);
const emit = () => {
  listeners.forEach((fn) => fn(copy()));
  return copy();
};
const unsupported = async (): Promise<never> => {
  throw new Error('请在 MiHome-Windows 桌面版中使用此功能。');
};
const find = (did: string) => {
  const d = current.devices.find((d) => d.did === did);
  if (!d) throw new Error('设备已不存在');
  return d;
};
const demoMusicModes = new Map<string, SpeakerPlayMode>();
export const browserBridge: Bridge = {
  deviceHistory: async () => ({ status: 'unavailable', records: [], partial: false }),
  cameraCapabilities: unsupported,
  dataFile: unsupported,
  diagnostics: async (did) => deviceDiagnostic(find(did)),
  exportDiagnostics: unsupported,
  weatherCities: unsupported,
  weather: unsupported,
  selectWeatherCity: async (location) => {
    current.settings = {
      ...current.settings,
      weatherLocation: location,
      weatherCity: location.name,
    };
    return emit();
  },
  setTrayExpanded: async () => {},
  bootstrap: async () => copy(),
  refresh: async () => {
    current.lastSync = Date.now();
    return emit();
  },
  selectHome: async (id) => {
    current.homeId = id;
    return emit();
  },
  setDemo: async (enabled) => {
    current = enabled ? demoSnapshot(current.settings) : disconnectedSnapshot(current.settings);
    return emit();
  },
  accounts: async () => [],
  switchAccount: unsupported,
  forgetAccount: unsupported,
  runHomeAction: async (action, sceneId) => {
    if (current.mode !== 'demo') throw new Error('请先连接家庭');
    if (action === 'scene') {
      if (!current.scenes.some((scene) => scene.id === sceneId)) throw new Error('场景已不存在');
      await browserBridge.runScene(sceneId!);
      return { succeeded: 1, failed: 0, message: '场景已执行（演示）' };
    }
    if (!Object.hasOwn(HOME_ACTIONS, action)) throw new Error('快捷动作无效');
    let count = 0;
    for (const device of current.devices.filter((d) => d.online)) {
      const properties = homePowerProperties(device, action);
      for (const power of properties) {
        power.value = switchValues(power)![0];
        power.status = 'ok';
        power.updatedAt = Date.now();
      }
      if (properties.length) count++;
    }
    emit();
    return { succeeded: count, failed: 0, message: `已关闭 ${count} 台设备（演示）` };
  },
  loginStart: unsupported,
  loginPoll: unsupported,
  logout: async () => {
    current = disconnectedSnapshot(current.settings);
    return emit();
  },
  getDevice: async (did) => structuredClone(find(did)),
  speakerMusic: async (did, listId, offset) => {
    find(did);
    return demoSpeakerMusic(listId, offset, demoMusicModes.get(did));
  },
  playSpeakerMusic: async (did, selection) => {
    validateSpeakerSelection(selection);
    const song = demoSpeakerMusic(selection.listId).tracks.find(
      (song) => song.id === selection.trackId && song.index === selection.index,
    );
    if (!song) throw new Error('歌曲已不可用');
    const device = find(did);
    device.nowPlaying = {
      id: song.id,
      duration: 240000,
      position: 0,
      positionAt: Date.now(),
      title: song.title,
      artist: song.artist,
      updatedAt: Date.now(),
      stale: false,
    };
    emit();
    return structuredClone(device);
  },
  setSpeakerMode: async (did, mode) => {
    speakerModeCode(mode);
    find(did);
    demoMusicModes.set(did, mode);
    return mode;
  },

  seekSpeaker: async (did, position, trackId) => {
    validateSpeakerSeek(position, trackId);
    const device = find(did);
    if (
      device.nowPlaying?.id !== trackId ||
      !device.nowPlaying.duration ||
      position >= device.nowPlaying.duration
    )
      throw new Error('当前歌曲或进度已变化');
    device.nowPlaying.position = position;
    device.nowPlaying.positionAt = Date.now();
    emit();
    return structuredClone(device);
  },
  securityCameras: async () =>
    current.devices
      .filter((d) => d.kind === 'camera')
      .map((d) => ({
        ...structuredClone(d),
        homeName: current.homes.find((h) => h.id === d.homeId)?.name || '当前家庭',
      })),
  startCamera: unsupported,
  moveCamera: unsupported,
  cancelCamera: async () => {},
  stopCamera: async () => {},
  configureCameraNetwork: unsupported,
  setProperty: async (request) => {
    const d = find(request.did);
    const p = d.properties.find((p) => p.siid === request.siid && p.piid === request.piid);
    if (p && isReadOnlyTelemetry(p)) throw new Error('耗材寿命和电池读数只读，无法手动设置');
    if (!p?.access.includes('write')) throw new Error('属性不可写入');
    p.value = request.value;
    p.status = 'ok';
    p.updatedAt = Date.now();
    emit();
    return structuredClone(d);
  },
  invokeAction: async (did, siid, aiid) => {
    const d = find(did);
    const a = d.actions.find((a) => a.siid === siid && a.aiid === aiid);
    if (!a) throw new Error('动作不可用');
    if (isReadOnlyAction(a, d.properties)) throw new Error('耗材寿命和电池读数只读，无法手动设置');
    const status = d.properties.find((p) => p.name === 'status');
    if (status) status.value = a.name.startsWith('start') ? 2 : 1;
    emit();
    return structuredClone(d);
  },
  runScene: async (id) => {
    if (id.includes('sleep') || id.includes('away'))
      for (const d of current.devices.filter((d) => d.kind === 'light'))
        for (const p of d.properties.filter((p) => p.name === 'on')) p.value = false;
    emit();
  },
  sendVoice: async () => {},
  saveSettings: async (settings) => {
    current.settings = structuredClone(settings);
    return emit();
  },
  startWasherDraft: async (did, draft) => {
    const d = find(did);
    if (d.properties.some((p) => p.key in draft && isReadOnlyTelemetry(p)))
      throw new Error('耗材寿命和电池读数只读，无法手动设置');
    for (const p of d.properties) if (p.key in draft) p.value = draft[p.key];
    const status = d.properties.find((p) => p.name === 'status');
    if (status) status.value = 2;
    emit();
    return structuredClone(d);
  },
  backup: async () => {
    const blob = new Blob(
      [
        JSON.stringify(
          { format: 'MiHome-Windows-settings-v1', settings: current.settings },
          null,
          2,
        ),
      ],
      { type: 'application/json' },
    );
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'MiHome-Windows-settings.json';
    a.click();
    URL.revokeObjectURL(a.href);
    return true;
  },
  restore: unsupported,
  history: async (days) =>
    current.mode === 'demo'
      ? demoHistory().filter((p) => p.at > Date.now() - days * 86400_000)
      : [],
  energyHistory: async () => [],
  messages: async () => [],
  minimize: () => {},
  close: () => {},
  showMain: () => {},
  onSnapshot: (fn) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};
export const bridge: Bridge =
  (typeof window !== 'undefined' ? window.mihome : undefined) ?? browserBridge;
