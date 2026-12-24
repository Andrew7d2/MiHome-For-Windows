export type DeviceKind =
  | 'light'
  | 'climate'
  | 'curtain'
  | 'speaker'
  | 'camera'
  | 'vacuum'
  | 'washer'
  | 'sensor'
  | 'purifier'
  | 'plug'
  | 'switch'
  | 'other';
export type ReadStatus = 'ok' | 'unavailable' | 'stale';
export interface CameraCapabilities {
  protocol: 'CS2' | 'TUTK' | '其他';
  local: boolean;
  hasPeerId: boolean;
  hasRelayParameters: boolean;
  remote: 'unverified' | 'unsupported';
}
export interface PropertyView {
  key: string;
  siid: number;
  piid: number;
  name: string;
  description: string;
  format: string;
  unit?: string;
  access: string[];
  value?: unknown;
  range?: number[];
  values?: { value: number; description: string }[];
  updatedAt?: number;
  status: ReadStatus;
  service?: string;
  serviceDescription?: string;
}
export interface ActionView {
  siid: number;
  aiid: number;
  name: string;
  description: string;
  in: number[];
  out: number[];
  service?: string;
  serviceDescription?: string;
}
export interface Device {
  icon?: string;
  specIssue?: 'unsupported' | 'temporary' | 'invalid' | 'auth' | 'empty';
  did: string;
  name: string;
  model: string;
  online: boolean;
  homeId?: string;
  roomId?: string;
  roomName: string;
  kind: DeviceKind;
  properties: PropertyView[];
  actions: ActionView[];
  specLoaded?: boolean;
  cameraLocal?: boolean;
  speakerPlaying?: boolean | null;
  nowPlaying?: {
    id?: string;
    title: string;
    artist: string;
    cover?: string;
    updatedAt: number;
    stale: boolean;
    lyrics?: import('./lyrics').LyricLine[];
    position?: number;
    positionAt?: number;
    duration?: number;
  };
}
export type SecurityCamera = Device & { homeName: string };
export type CameraQuality = 'sd' | 'hd' | 'full';
export type CameraLens = 'primary' | 'secondary';
export type CameraDirection = 'left' | 'right' | 'up' | 'down' | 'stop' | 'home';
export interface CameraSession {
  id: string;
  url: string;
  ptz?: boolean;
  homePosition?: boolean;
  route?: 'lan' | 'relay';
}
export interface Home {
  id: string;
  name: string;
  rooms: { id: string; name: string }[];
}
export interface Scene {
  id: string;
  name: string;
  homeId: string;
}
export interface SavedAccount {
  id: string;
  name: string;
  lastUsed: number;
}
export type { HomeAction, HomeActionResult, HomeActionShortcut } from './home-actions';
import type { HomeAction, HomeActionResult, HomeActionShortcut } from './home-actions';
import type { ScopedPreferences } from './scoped-settings';
export interface Settings {
  dailyTasksEnabled?: boolean;
  dailyTasks?: import('./daily-tasks').ScheduledTask[];
  windowsAutomationEnabled?: boolean;
  windowsRules?: import('./automation').WindowsRule[];
  traySpeakerTargets?: Record<string, string>;
  maintenanceAlerts?: { enabled: boolean; battery: number; consumable: number };
  scopedPreferences?: ScopedPreferences;
  weatherLocation?: import('./weather').WeatherLocation;
  homeActionShortcuts?: Record<string, HomeActionShortcut | HomeActionShortcut[]>;
  electricityTariff?: import('./tariff').ElectricityTariff;
  theme?: 'system' | 'light' | 'dark';
  hiddenPages?: string[];
  pageOrder?: string[];
  systemNotifications?: boolean;
  returnHomeAfterCamera?: boolean;
  region: 'cn' | 'de' | 'us' | 'sg' | 'ru' | 'i2';
  refreshSeconds: number;
  electricityPrice: number;
  zoom: number;
  autoStart: boolean;
  checkUpdatesOnStart?: boolean;
  silentStart: boolean;
  closeToTray: boolean;
  defaultHomeId: string;
  favoriteIds: string[];
  roomOrders: Record<string, string[]>;
  statusOrders: Record<string, string[]>;
  traySceneIds: Record<string, string[]>;
  trayCameraIds?: Record<string, string[]>;
  sceneOrders?: Record<string, string[]>;
  trayShortcutOrders: Record<string, string[]>;
  trayColumns: 1 | 2;
  deviceOrders: Record<string, string[]>;
  energyOrders: Record<string, string[]>;
  energyBudgets?: Record<string, { amount: number; threshold: number }>;
  controlOrders: Record<string, string[]>;
  environmentSources: Record<string, { temperature: string; humidity: string }>;
  weatherCity: string;
  trayShortcut: string;
}
export interface Notice {
  id: string;
  title: string;
  body: string;
  at: number;
  level: 'info' | 'warning' | 'error';
  read?: boolean;
}
export interface Snapshot {
  scopeGeneration?: number;
  syncStatus?: 'syncing' | 'ready' | 'failed' | 'auth-required';
  syncError?: string;
  settingsWarnings?: string[];
  settingsBackupWarning?: string;
  securityFailures?: { id: string; name: string }[];
  mode: 'demo' | 'live' | 'disconnected';
  account: { id: string; name: string } | null;
  homes: Home[];
  homeId: string;
  devices: Device[];
  scenes: Scene[];
  scenesError?: string;
  settings: Settings;
  lastSync: number | null;
  notices: Notice[];
}
export interface HistoryPoint {
  at: number;
  did: string;
  key: string;
  value: number;
  source: 'local' | 'cloud';
}
export interface DailyEnergyPoint {
  at: number;
  did: string;
  kwh: number;
  source: 'cloud' | 'local';
}
export interface HomeMessage extends Notice {
  homeId: string;
  deviceId?: string;
  category: string;
  read?: boolean;
}
export interface QrLogin {
  id: string;
  image: string;
  url: string;
  expiresAt: number;
}
export type LoginStartResult = QrLogin | { status: 'success'; snapshot: Snapshot };
export interface DevicePropertyRequest {
  did: string;
  siid: number;
  piid: number;
  value: unknown;
}
export interface Bridge {
  releaseUpdate?(): Promise<{ version: string; notes: string } | undefined>;
  openReleaseUpdate?(): Promise<void>;
  cameraCapabilities(did: string): Promise<CameraCapabilities>;
  dataFile(
    operation: 'environment' | 'energy' | 'backup-history' | 'restore-history',
    days?: number,
  ): Promise<boolean>;
  diagnostics(did: string): Promise<import('./diagnostics').DeviceDiagnostic>;
  exportDiagnostics(did: string): Promise<boolean>;
  bootstrap(): Promise<Snapshot>;
  refresh(): Promise<Snapshot>;
  selectHome(id: string): Promise<Snapshot>;
  setDemo(enabled: boolean, scope?: string): Promise<Snapshot>;
  loginStart(): Promise<LoginStartResult>;
  loginPoll(
    id: string,
  ): Promise<{ status: 'waiting' | 'expired' | 'success'; snapshot?: Snapshot }>;
  logout(scope?: string): Promise<Snapshot>;
  accounts(): Promise<SavedAccount[]>;
  switchAccount(id: string): Promise<Snapshot>;
  forgetAccount(id: string, scope?: string): Promise<Snapshot>;
  runHomeAction(action: HomeAction, sceneId?: string, scope?: string): Promise<HomeActionResult>;
  getDevice(did: string): Promise<Device>;
  deviceHistory(did: string, days: number): Promise<import('./device-history').DeviceHistoryResult>;
  speakerMusic(
    did: string,
    listId?: string,
    offset?: number,
  ): Promise<import('./speaker-music').SpeakerMusicPage>;
  playSpeakerMusic(
    did: string,
    selection: import('./speaker-music').SpeakerSelection,
  ): Promise<Device>;
  setSpeakerMode(
    did: string,
    mode: import('./speaker-music').SpeakerPlayMode,
  ): Promise<import('./speaker-music').SpeakerPlayMode>;
  seekSpeaker(did: string, position: number, trackId: string): Promise<Device>;

  securityCameras(): Promise<SecurityCamera[]>;
  startCamera(
    did: string,
    quality: CameraQuality,
    lens?: CameraLens,
    homeId?: string,
  ): Promise<CameraSession>;
  moveCamera(id: string, direction: CameraDirection): Promise<void>;
  cancelCamera(did: string, lens?: CameraLens): Promise<void>;
  stopCamera(id: string): Promise<void>;
  configureCameraNetwork(did: string, mode: 'allow' | 'remove'): Promise<void>;
  setProperty(request: DevicePropertyRequest): Promise<Device>;
  invokeAction(
    did: string,
    siid: number,
    aiid: number,
    input: unknown[],
    scope?: string,
  ): Promise<Device>;
  startWasherDraft(did: string, draft: Record<string, unknown>, scope?: string): Promise<Device>;
  runScene(id: string): Promise<void>;
  sendVoice(did: string, text: string): Promise<void>;
  saveSettings(settings: Settings, base?: Settings, scope?: string): Promise<Snapshot>;
  backup(): Promise<boolean>;
  restore(scope?: string): Promise<Snapshot | null>;
  history(days: number): Promise<HistoryPoint[]>;
  energyHistory(days: number): Promise<DailyEnergyPoint[]>;
  messages(): Promise<HomeMessage[]>;
  weatherCities(query: string): Promise<import('./weather').WeatherLocation[]>;
  weather(
    location: import('./weather').WeatherLocation,
    force?: boolean,
  ): Promise<import('./weather').WeatherReport>;
  selectWeatherCity(location: import('./weather').WeatherLocation): Promise<Snapshot>;
  minimize(): void;
  close(): void;
  showMain(): void;
  setTrayExpanded(expanded: boolean): Promise<void>;
  onOpenMessages?(fn: () => void): () => void;
  onWindowHidden?(fn: () => void): () => void;
  onSnapshot?(fn: (snapshot: Snapshot) => void): () => void;
  readSnapshot?(): Promise<import('./snapshot-sync').FullSnapshot>;
  onSnapshotUpdate?(fn: (update: import('./snapshot-sync').SnapshotUpdate) => void): () => void;
}
declare global {
  interface Window {
    mihome?: Bridge;
  }
}
