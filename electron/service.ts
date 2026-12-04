import { securityCatalogue } from './security-catalogue';
import { restoreSavedCameraPosition } from './camera-position';
import { deviceDiagnostic } from '../shared/diagnostics';
import {
  scheduledPowerProperties,
  validateDailyTasks,
  type ScheduledTask,
} from '../shared/daily-tasks';
import { automationActions, automationProperty, type AutomationAction } from '../shared/automation';
import type { DailyTaskContext } from './daily-task-scheduler';
import { selectSettings, captureSettings } from '../shared/scoped-settings';
import { mergeSettingsDraft } from '../shared/settings-draft';
import { mergeAccountSettings, type AutomaticSettingsBackups } from './automatic-settings-backups';
import { demoSpeakerMusic } from '../shared/demo-speaker-music';
import { deviceIconUrl } from '../shared/device-icon';
import {
  validateSpeakerSelection,
  validateSpeakerSeek,
  speakerModeCode,
  type SpeakerSelection,
  type SpeakerPlayMode,
} from '../shared/speaker-music';
import { isBattery, orderScope, switchValues } from '../shared/device-ui';
import {
  homePowerProperties,
  HOME_ACTIONS,
  type HomeAction,
  type HomeActionResult,
} from '../shared/home-actions';
import {
  isSpeakerDevice,
  isPlaybackState,
  playbackLabel,
  playbackTarget,
  speakerPlaying,
} from '../shared/speaker';
import { isReadOnlyAction, isReadOnlyTelemetry } from '../shared/control-policy';
import { randomUUID } from 'node:crypto';
import { qrCode as QRCode } from './qr-code';
import type {
  Device,
  DevicePropertyRequest,
  HistoryPoint,
  DailyEnergyPoint,
  Notice,
  LoginStartResult,
  Settings,
  Snapshot,
  SecurityCamera,
  CameraQuality,
  CameraLens,
  Scene,
} from '../shared/types';
import { defaultSettings, demoHistory, demoSnapshot, disconnectedSnapshot } from '../shared/demo';
import { Store } from './store';
import { validateProperty, validateSettings, recoverSettings } from './validation';
import { collectSamples, retention } from '../shared/analytics';
import {
  dayStart,
  energyDashboard,
  localDailyEnergy,
  mergeDailyEnergy,
  reconcileDailyEnergy,
} from '../shared/energy';
import { cloudDailyEnergy } from './energy-history';
import { tariffCycleKey } from '../shared/tariff';
import { MijiaClient } from './protocol';
import type {
  AuthSession,
  CloudDevice,
  DeviceSpec,
  PropertyQuery,
  PropertyResult,
} from './protocol';
import { validatePropertyValue, identifier } from './protocol/spec';
import { applyWasherDraftAndStart } from './washer';
import { publicCameraSpec } from './camera-public-spec';
import { clearEnvironmentHistoryCache, environmentHistory } from './cloud-history';
import { readDeviceHistory } from './device-history';
import type { DeviceHistoryResult } from '../shared/device-history';
import {
  deviceListEntry,
  projectDeviceState,
  successfulReadValues,
  type DeviceReadState,
} from './device-state';

type LoginPollResult =
  { status: 'waiting' | 'expired' } | { status: 'success'; snapshot: Snapshot };
type AccountProfile = NonNullable<Snapshot['account']>;
type ControlBoundary = { signal: AbortSignal; beforeWrite: () => void };
type CameraVerification = { device: Device; assertCurrent: () => void };
type DeviceReadOptions = {
  loadSpec?: () => Promise<DeviceSpec>;
  readProperties?: (queries: PropertyQuery[]) => Promise<PropertyResult[]>;
  speakerState?: (did: string, metadata?: boolean) => ReturnType<MijiaClient['getSpeakerState']>;
  publish?: () => void;
};
const PROFILE_CACHE_MS = 5 * 60_000;

export class HomeService {
  snapshot: Snapshot = disconnectedSnapshot();
  private raw = new Map<string, CloudDevice>();
  private specs = new Map<string, DeviceSpec>();
  private generation = 0;
  private qrId = '';
  private readLocks = new Map<string, Promise<Device>>();
  private writes = new Map<string, Promise<unknown>>();
  private washerStarts = new Set<string>();
  private demoMusic = new Map<string, { mode: SpeakerPlayMode; currentId?: string }>();
  private refreshPromise: Promise<Snapshot> | null = null;
  private refreshGeneration = -1;
  private stateSyncBusy = false;
  private stateSyncAfter = 0;

  async syncDeviceStates(): Promise<void> {
    if (
      this.snapshot.mode !== 'live' ||
      this.refreshPromise ||
      this.stateSyncBusy ||
      Date.now() < this.stateSyncAfter
    )
      return;
    this.stateSyncBusy = true;
    this.stateSyncAfter = Date.now() + 15_000;
    const generation = this.generation;
    try {
      await this.refreshDeviceStates(
        [...this.raw.values()].filter((device) => this.specs.has(device.did)),
        generation,
      );
    } catch {
      if (generation === this.generation) this.stateSyncAfter = Date.now() + 60_000;
    } finally {
      this.stateSyncBusy = false;
    }
  }
  private queuedRefresh: { generation: number; task: Promise<Snapshot> } | null = null;
  private homePersistence: Promise<void> = Promise.resolve();
  private settingsPersistence: Promise<unknown> = Promise.resolve();
  private energyPersistence: Promise<void> = Promise.resolve();
  private energyRequest = 0;
  private energyRevisions = new Map<string, { request: number; at: number }>();
  private profiles = new Map<string, { at: number; profile: AccountProfile }>();
  private profileRequests = new Map<string, { generation: number; task: Promise<void> }>();
  private sceneCache = new Map<string, Scene[]>();
  private sceneScope = '';
  private speakerMetadata = new Map<string, { generation: number; trackId: string; at: number }>();
  private sampleSignatures = new Map<string, string>();
  private deviceHistoryTasks = new Map<string, Promise<DeviceHistoryResult>>();
  private cameraChecks = new Map<string, Promise<CameraVerification>>();
  private modelSpecs = new Map<string, DeviceSpec>();
  private modelSpecRequests = new Map<string, Promise<DeviceSpec>>();
  private deviceCatalogueCache = new Map<string, Device[]>();
  private settingsWarnings: string[] = [];
  private settingsBackupWarnings = new Map<string, string>();
  private homeActionTask?: {
    generation: number;
    action: HomeAction;
    sceneId?: string;
    task: Promise<HomeActionResult>;
  };

  constructor(
    readonly store: Store,
    private emit: (snapshot: Snapshot) => void,
    private saveAuth: (session: AuthSession | undefined) => Promise<void>,
    readonly client: MijiaClient = new MijiaClient(),
    private settingsBackups?: AutomaticSettingsBackups,
  ) {}

  send(): Snapshot {
    this.snapshot.settingsWarnings = [...this.settingsWarnings];
    this.snapshot.settingsBackupWarning =
      this.snapshot.mode === 'live' && this.snapshot.account
        ? this.settingsBackupWarnings.get(this.snapshot.account.id)
        : undefined;
    this.emit(structuredClone(this.snapshot));
    return structuredClone(this.snapshot);
  }

  notice(title: string, body: string, level: Notice['level'] = 'info'): void {
    this.snapshot.notices.unshift({ id: randomUUID(), at: Date.now(), title, body, level });
    this.snapshot.notices = this.snapshot.notices.slice(0, 50);
    this.send();
  }

  async init(session?: AuthSession): Promise<Snapshot> {
    let raw: unknown;
    let recoveryWarning: string | undefined;
    try {
      raw = await this.store.read('settings.json', defaultSettings, { strict: true });
    } catch (error) {
      const original = await this.store.bytes('settings.json');
      if (!original) throw error;
      const backup = `settings-recovery-${randomUUID()}.json`;
      await this.store.atomic(backup, original);
      raw = defaultSettings;
      recoveryWarning = `保存的设置无法读取，原文件已保留为 ${backup}，本次使用默认设置。`;
    }
    const { settings, warnings } = recoverSettings(raw);
    if (recoveryWarning) warnings.unshift(recoveryWarning);
    this.settingsWarnings = warnings;
    this.snapshot = disconnectedSnapshot(settings);
    this.snapshot.settingsWarnings = warnings;
    if (!session) return this.send();
    try {
      this.client.setSession(session);
    } catch {
      this.notice('需要重新登录', '保存的登录信息暂不可用，请重新扫码。', 'warning');
      return this.send();
    }
    await this.enterAccount(session.userId, this.generation);
    try {
      await this.refresh();
    } catch {
      this.notice('暂时无法同步家庭', this.snapshot.syncError ?? '请稍后刷新重试。', 'warning');
    }
    return this.send();
  }

  private requireLive(): void {
    if (
      this.snapshot.mode !== 'live' ||
      !this.snapshot.account ||
      this.client.getSession()?.userId !== this.snapshot.account.id
    )
      throw new Error('请先登录米家账号');
  }

  private assertCurrent(generation: number, message = '家庭已切换，请重新打开设备'): void {
    if (generation !== this.generation) throw new Error(message);
  }

  private scope(): string {
    return this.store.scope(this.snapshot.account?.id ?? 'none', this.snapshot.homeId);
  }

  async setDemo(enabled: boolean): Promise<Snapshot> {
    if (typeof enabled !== 'boolean') throw new Error('模式无效');
    this.generation++;
    this.sceneCache.clear();
    this.deviceCatalogueCache.clear();
    this.sceneScope = '';
    this.qrId = '';
    this.client.setSession(undefined);
    clearEnvironmentHistoryCache(this.client);
    const settings = this.snapshot.settings;
    this.raw.clear();
    this.specs.clear();
    this.readLocks.clear();
    this.snapshot = enabled ? demoSnapshot(settings) : disconnectedSnapshot(settings);
    this.send();
    await this.saveAuth(undefined);
    return this.send();
  }

  async logout(): Promise<Snapshot> {
    const generation = ++this.generation;
    this.sceneCache.clear();
    this.deviceCatalogueCache.clear();
    this.sceneScope = '';
    this.qrId = '';
    this.client.setSession(undefined);
    clearEnvironmentHistoryCache(this.client);
    await this.saveAuth(undefined);
    if (generation !== this.generation) return this.send();
    this.raw.clear();
    this.specs.clear();
    this.snapshot = disconnectedSnapshot(this.snapshot.settings);
    return this.send();
  }

  async activateAccount(session: AuthSession): Promise<Snapshot> {
    const generation = ++this.generation;
    await this.settingsPersistence.catch(() => {});
    this.assertCurrent(generation, '账号选择已改变，请重新操作。');
    const previous = {
      snapshot: structuredClone(this.snapshot),
      session: this.client.getSession(),
      raw: new Map(this.raw),
      specs: new Map(this.specs),
      scenes: new Map(this.sceneCache),
      sceneScope: this.sceneScope,
    };
    this.qrId = '';
    this.sceneCache.clear();
    this.deviceCatalogueCache.clear();
    this.sceneScope = '';
    this.raw.clear();
    this.specs.clear();
    this.readLocks.clear();
    clearEnvironmentHistoryCache(this.client);
    this.client.setSession(session);
    this.snapshot = disconnectedSnapshot(this.snapshot.settings);
    try {
      await this.enterAccount(session.userId, generation);
      await this.startRefresh();
      this.assertCurrent(generation, '账号选择已改变，请重新操作。');
      return this.send();
    } catch (error) {
      if (generation === this.generation) {
        ++this.generation;
        this.client.setSession(previous.session);
        this.snapshot = previous.snapshot;
        this.raw = previous.raw;
        this.specs = previous.specs;
        this.sceneCache = previous.scenes;
        this.sceneScope = previous.sceneScope;
        await this.saveAuth(previous.session);
        this.notice('账号切换失败', '已恢复原账号和家庭，请稍后重试。', 'warning');
      }
      throw error;
    }
  }
  async messages(): Promise<import('../shared/types').HomeMessage[]> {
    if (this.snapshot.mode !== 'live' || !this.snapshot.homeId) return [];
    const generation = this.generation,
      homeId = this.snapshot.homeId;
    const messages = await this.client.getHomeMessages(
      homeId,
      this.snapshot.devices.map((d) => d.did),
    );
    return generation === this.generation && homeId === this.snapshot.homeId ? messages : [];
  }

  async loginStart(): Promise<LoginStartResult> {
    const generation = ++this.generation;
    this.sceneCache.clear();
    this.deviceCatalogueCache.clear();
    this.sceneScope = '';
    const id = randomUUID();
    this.qrId = id;
    this.client.setSession(undefined);
    clearEnvironmentHistoryCache(this.client);
    this.raw.clear();
    this.specs.clear();
    this.readLocks.clear();
    this.snapshot = disconnectedSnapshot(this.snapshot.settings);
    this.send();
    await this.saveAuth(undefined);
    this.assertCurrent(generation, '登录已取消，请重新扫码');
    const result = await this.client.beginQrLogin();
    this.assertLoginAttempt(generation, id);
    if (result.status === 'authenticated') {
      return { status: 'success', snapshot: await this.acceptLogin() };
    }
    const image = await QRCode.toDataURL(result.loginUrl, { width: 264, margin: 2 });
    this.assertLoginAttempt(generation, id);
    return { id, url: result.loginUrl, image, expiresAt: result.expiresAt };
  }

  private assertLoginAttempt(generation: number, id: string): void {
    this.assertCurrent(generation, '登录已取消，请重新扫码');
    if (id !== this.qrId) throw new Error('登录已取消，请重新扫码');
  }

  async loginPoll(id: string): Promise<LoginPollResult> {
    if (id !== this.qrId || !id) return { status: 'expired' };
    const result = await this.client.pollQrLogin();
    if (id !== this.qrId) return { status: 'expired' };
    if (result.status !== 'authenticated')
      return { status: result.status === 'expired' ? 'expired' : 'waiting' };
    return { status: 'success', snapshot: await this.acceptLogin() };
  }

  private async acceptLogin(): Promise<Snapshot> {
    const generation = this.generation;
    const session = this.client.getSession();
    if (!session) throw new Error('登录会话不可用');
    await this.saveAuth(session);
    this.assertCurrent(generation, '登录已取消，请重新扫码');
    if (this.client.getSession()?.userId !== session.userId)
      throw new Error('登录已取消，请重新扫码');
    const authenticatedGeneration = ++this.generation;
    this.sceneCache.clear();
    this.deviceCatalogueCache.clear();
    this.sceneScope = '';
    this.qrId = '';
    this.raw.clear();
    this.specs.clear();
    this.readLocks.clear();
    await this.enterAccount(session.userId, authenticatedGeneration);
    try {
      await this.refresh();
    } catch {
      this.assertCurrent(authenticatedGeneration, '登录已取消，请重新扫码');
      this.notice(
        '账号已连接，家庭同步失败',
        this.snapshot.syncError ?? '登录已保存。请点击刷新重试。',
        'warning',
      );
    }
    this.assertCurrent(authenticatedGeneration, '登录已取消，请重新扫码');
    return this.send();
  }

  async selectHome(id: string): Promise<Snapshot> {
    if (!this.snapshot.homes.some((home) => home.id === id)) throw new Error('家庭已不存在');
    const generation = ++this.generation;
    this.client.cancelPendingRequests?.();
    this.readLocks.clear();
    if (this.snapshot.mode !== 'live') {
      this.snapshot.homeId = id;
      return this.refresh();
    }
    const accountId = this.snapshot.account!.id;
    let catalogueReady!: () => void;
    const catalogue = new Promise<void>((resolve) => {
      catalogueReady = resolve;
    });
    const refresh = this.startRefresh(id, catalogueReady);
    await Promise.race([catalogue, refresh]);
    if (generation !== this.generation || this.snapshot.homeId !== id) return this.send();
    const key = `last-home-${this.store.scope(accountId, '')}.json`;
    const save = this.homePersistence
      .catch(() => {})
      .then(async () => {
        if (
          generation === this.generation &&
          this.snapshot.homeId === id &&
          this.snapshot.account?.id === accountId
        )
          await this.store.save(key, id);
      });
    this.homePersistence = save;
    await save;
    return this.send();
  }

  async refresh(options: { automatic?: boolean } = {}): Promise<Snapshot> {
    if (this.snapshot.mode === 'disconnected') return this.send();
    if (this.snapshot.mode === 'demo') {
      this.snapshot.lastSync = Date.now();
      return this.send();
    }
    const generation = this.generation;
    if (!this.refreshPromise && this.queuedRefresh?.generation === generation)
      return this.queuedRefresh.task;
    if (this.refreshPromise) {
      if (options.automatic && this.refreshGeneration === generation) return this.refreshPromise;
      if (this.queuedRefresh?.generation === generation) return this.queuedRefresh.task;
      const task: Promise<Snapshot> = this.refreshPromise
        .catch(() => {})
        .then(() => {
          if (this.queuedRefresh === queued) this.queuedRefresh = null;
          if (generation !== this.generation || this.snapshot.mode !== 'live') return this.send();
          return this.startRefresh();
        });
      const queued = { generation, task };
      this.queuedRefresh = queued;
      try {
        return await task;
      } finally {
        if (this.queuedRefresh === queued) this.queuedRefresh = null;
      }
    }
    if (this.snapshot.mode !== 'live') return this.send();
    return this.startRefresh();
  }

  private async startRefresh(
    selectedHome?: string,
    catalogueReady?: () => void,
  ): Promise<Snapshot> {
    if (this.refreshPromise && this.refreshGeneration === this.generation)
      return this.refreshPromise;
    this.snapshot.syncStatus = 'syncing';
    this.snapshot.syncError = undefined;
    this.send();
    const task = this.refreshLive(selectedHome, catalogueReady);
    this.refreshGeneration = this.generation;
    this.refreshPromise = task;
    try {
      return await task;
    } catch (error) {
      if (
        this.refreshPromise === task &&
        this.refreshGeneration === this.generation &&
        this.snapshot.mode === 'live'
      ) {
        const auth = (error as { kind?: string })?.kind === 'auth';
        this.snapshot.syncStatus = auth ? 'auth-required' : 'failed';
        this.snapshot.syncError = auth
          ? '登录验证已失效，自动续期未成功，请重新扫码登录。'
          : this.snapshot.homes.length
            ? '家庭同步失败，已保留上次的家庭和设备，请稍后刷新重试。'
            : '家庭尚未同步成功，请检查网络后刷新。账号信息仍已保留。';
        this.send();
      }
      throw error;
    } finally {
      if (this.refreshPromise === task) this.refreshPromise = null;
    }
  }

  private async refreshLive(selectedHome?: string, catalogueReady?: () => void): Promise<Snapshot> {
    this.requireLive();
    let generation = this.generation;
    const accountId = this.snapshot.account!.id;
    this.refreshAccountProfile(generation);
    const homes = selectedHome ? this.snapshot.homes : await this.client.listHomes();
    if (generation !== this.generation) return this.send();
    const key = `last-home-${this.store.scope(accountId, '')}.json`;
    const previousHome = selectedHome ? '' : await this.store.read<string>(key, '');
    if (generation !== this.generation) return this.send();
    const accountSettings = selectSettings(this.snapshot.settings, accountId);
    const homeId =
      [selectedHome, this.snapshot.homeId, accountSettings.defaultHomeId, previousHome].find(
        (id) => id && homes.some((home) => home.id === id),
      ) ??
      homes[0]?.id ??
      '';
    // 设备目录读取成功后统一替换家庭。
    const devices = homeId ? await this.client.listDevices(homeId) : [];
    await this.settingsPersistence.catch(() => {});
    if (generation !== this.generation) return this.send();
    if (this.snapshot.homeId && this.snapshot.homeId !== homeId) {
      if (!selectedHome) {
        generation = ++this.generation;
        this.refreshGeneration = generation;
        this.client.cancelPendingRequests?.();
        this.refreshAccountProfile(generation);
      }
      this.readLocks.clear();
      this.raw.clear();
      this.specs.clear();
    }
    this.snapshot.homes = homes.map((home) => ({
      id: home.id,
      name: home.name,
      rooms: home.rooms.map((room) => ({ id: room.id, name: room.name })),
    }));
    this.snapshot.homeId = homeId;
    this.snapshot.settings = selectSettings(this.snapshot.settings, accountId, homeId);
    this.restoreSceneScope();
    if (!this.snapshot.homeId) {
      this.snapshot.devices = [];
      this.snapshot.scenes = [];
      this.raw.clear();
      this.specs.clear();
    } else {
      this.updateDeviceCatalogue(devices);
      this.send();
      catalogueReady?.();
      this.refreshDeviceArtwork(devices, generation);
      await Promise.all([
        this.refreshScenes(generation),
        this.refreshDeviceStates(devices, generation),
      ]);
      if (generation !== this.generation) return this.send();
      try {
        await this.sample();
      } catch {
        if (generation === this.generation)
          this.notice(
            '历史记录保存失败',
            '设备状态已同步，但本地历史无法更新。原文件已保留，请检查存储或从备份恢复。',
            'warning',
          );
      }
    }
    if (generation !== this.generation) return this.send();
    this.snapshot.lastSync = Math.max(Date.now(), (this.snapshot.lastSync ?? 0) + 1);
    if (generation === this.generation) {
      await this.saveAuth(this.client.getSession());
      if (generation === this.generation)
        await this.queueSettings(async () => {
          if (generation !== this.generation) return;
          const settings = this.snapshot.settings;
          await this.store.save('settings.json', settings);
          await this.saveAutomaticSettingsBackup(accountId, settings);
        });
    }
    if (generation === this.generation) {
      this.snapshot.syncStatus = 'ready';
      this.snapshot.syncError = undefined;
    }
    return this.send();
  }

  /* 账号资料读取独立于家庭同步。 */
  private refreshAccountProfile(generation: number): void {
    const id = this.snapshot.account?.id;
    if (!id || typeof this.client.getAccountProfile !== 'function') return;
    const current = () =>
      generation === this.generation &&
      this.snapshot.mode === 'live' &&
      this.snapshot.account?.id === id &&
      this.client.getSession()?.userId === id;
    if (!current()) return;
    const cached = this.profiles.get(id);
    const age = cached ? Date.now() - cached.at : Infinity;
    if (cached && age >= 0 && age < PROFILE_CACHE_MS) {
      this.snapshot.account = { ...cached.profile };
      this.send();
      return;
    }
    if (this.profileRequests.get(id)?.generation === generation) return;
    const task = Promise.resolve()
      .then(() => (current() ? this.client.getAccountProfile() : undefined))
      .then((profile) => {
        if (
          !current() ||
          profile?.id !== id ||
          typeof profile.name !== 'string' ||
          profile.name.length > 200
        )
          return;
        const publicProfile = { id, name: profile.name };
        this.profiles.set(id, { at: Date.now(), profile: publicProfile });
        while (this.profiles.size > 20) this.profiles.delete(this.profiles.keys().next().value!);
        this.snapshot.account = { ...publicProfile };
        this.send();
      })
      .catch(() => {})
      .finally(() => {
        if (this.profileRequests.get(id)?.task === task) this.profileRequests.delete(id);
      });
    this.profileRequests.set(id, { generation, task });
  }

  private updateDeviceCatalogue(devices: CloudDevice[]): void {
    const previousHome = this.snapshot.devices[0]?.homeId;
    if (previousHome && previousHome !== this.snapshot.homeId) {
      const scope = this.store.scope(this.snapshot.account!.id, previousHome);
      this.deviceCatalogueCache.delete(scope);
      this.deviceCatalogueCache.set(scope, structuredClone(this.snapshot.devices));
      while (this.deviceCatalogueCache.size > 20)
        this.deviceCatalogueCache.delete(this.deviceCatalogueCache.keys().next().value!);
    }
    const existing = new Map(this.snapshot.devices.map((device) => [device.did, device]));
    const cached = new Map(
      (this.deviceCatalogueCache.get(this.scope()) ?? []).map((device) => [device.did, device]),
    );
    this.raw = new Map(devices.map((device) => [device.did, device]));
    this.snapshot.devices = devices.map((device) => {
      const previous =
        existing.get(device.did)?.homeId === device.homeId
          ? existing.get(device.did)
          : cached.get(device.did);
      const previousType = (previous as (Device & Pick<CloudDevice, 'specType'>) | undefined)
        ?.specType;
      const old =
        previous?.model === device.model &&
        previous.homeId === device.homeId &&
        previousType === device.specType
          ? previous
          : undefined;
      const storedSpec = this.specs.get(device.did);
      if (
        storedSpec &&
        (storedSpec.model !== device.model ||
          (device.specType && storedSpec.specType !== device.specType))
      )
        this.specs.delete(device.did);
      const spec = this.specs.get(device.did) ?? this.modelSpecs.get(this.specIdentity(device));
      if (spec) this.specs.set(device.did, spec);
      let entry = deviceListEntry(device, old);
      if (spec)
        entry = projectDeviceState(
          entry,
          entry.kind === 'camera' ? publicCameraSpec(spec) : spec,
          { status: 'skipped' },
          Date.now(),
        );
      if (
        existing.get(device.did) === old &&
        old?.homeId === device.homeId &&
        device.online &&
        old.specLoaded
      ) {
        entry.properties = structuredClone(old.properties);
        entry.specLoaded = true;
      }
      return entry;
    });
  }

  private specIdentity(device: { model: string; specType?: string }): string {
    return JSON.stringify([device.model, device.specType ?? '']);
  }

  private async loadDeviceSpec(
    device: CloudDevice,
    generation = this.generation,
  ): Promise<DeviceSpec> {
    const key = this.specIdentity(device),
      cached = this.modelSpecs.get(key),
      requestKey = JSON.stringify([generation, key]);
    if (cached) return cached;
    let task = this.modelSpecRequests.get(requestKey);
    if (!task) {
      const pending = this.client
        .getSpec({ model: device.model, specType: device.specType })
        .then((spec) => {
          if (
            spec.model === device.model &&
            (!device.specType || spec.specType === device.specType)
          )
            this.modelSpecs.set(key, spec);
          while (this.modelSpecs.size > 256)
            this.modelSpecs.delete(this.modelSpecs.keys().next().value!);
          return spec;
        })
        .finally(() => {
          if (this.modelSpecRequests.get(requestKey) === pending)
            this.modelSpecRequests.delete(requestKey);
        });
      this.modelSpecRequests.set(requestKey, pending);
      task = pending;
    }
    return task;
  }

  /* 公开图标异步加载。 */
  private refreshDeviceArtwork(devices: CloudDevice[], generation: number): void {
    if (typeof this.client.getDeviceArtwork !== 'function') return;
    const models = [
      ...new Set(
        devices
          .filter(
            (device) =>
              !deviceIconUrl(device.icon) &&
              device.model.length <= 160 &&
              /^[a-z\d_-]+(?:\.[a-z\d_-]+)+$/i.test(device.model),
          )
          .map((device) => device.model),
      ),
    ].slice(0, 256);
    if (!models.length) return;
    const account = this.snapshot.account?.id,
      homeId = this.snapshot.homeId;
    void Promise.resolve()
      .then(() => this.client.getDeviceArtwork(models))
      .then((artwork) => {
        if (
          generation !== this.generation ||
          this.snapshot.mode !== 'live' ||
          this.snapshot.account?.id !== account ||
          this.snapshot.homeId !== homeId
        )
          return;
        let changed = false;
        for (const device of this.snapshot.devices) {
          const source = deviceIconUrl(artwork[device.model]);
          if (source && source !== device.icon) {
            device.icon = source;
            const raw = this.raw.get(device.did);
            if (raw?.model === device.model) raw.icon = source;
            changed = true;
          }
        }
        if (changed) this.send();
      })
      .catch(() => {});
  }

  private restoreSceneScope(): void {
    const scope = this.scope();
    if (scope === this.sceneScope) return;
    this.sceneScope = scope;
    this.snapshot.scenes = structuredClone(this.sceneCache.get(scope) ?? []);
    this.snapshot.scenesError = undefined;
  }

  private async refreshScenes(generation: number): Promise<void> {
    const homeId = this.snapshot.homeId,
      accountId = this.snapshot.account?.id,
      scope = this.scope();
    const current = () =>
      generation === this.generation &&
      this.snapshot.mode === 'live' &&
      homeId === this.snapshot.homeId &&
      accountId === this.snapshot.account?.id;
    try {
      const scenes = await this.client.listScenes(homeId);
      if (current()) {
        const safe = scenes.filter((scene) => scene.homeId === homeId);
        this.snapshot.scenes = structuredClone(safe);
        this.snapshot.scenesError = undefined;
        this.sceneCache.delete(scope);
        this.sceneCache.set(scope, structuredClone(safe));
        while (this.sceneCache.size > 20)
          this.sceneCache.delete(this.sceneCache.keys().next().value!);
      }
    } catch (error) {
      if (current()) {
        this.snapshot.scenes = structuredClone(
          this.sceneCache.get(scope) ??
            this.snapshot.scenes.filter((scene) => scene.homeId === homeId),
        );
        this.snapshot.scenesError = this.snapshot.scenes.length
          ? '场景刷新失败，已保留这个家庭上次同步的场景，请稍后刷新。'
          : '暂时无法读取这个家庭的场景，请稍后刷新。';
      }
      if ((error as { kind?: string })?.kind === 'auth') throw error;
    }
  }

  private async refreshDeviceStates(devices: CloudDevice[], generation: number): Promise<void> {
    const readProperties = this.batchDeviceReads(generation);
    let speakerActive = 0;
    const speakerQueue: (() => void)[] = [];
    const speakerState: NonNullable<DeviceReadOptions['speakerState']> = async (did, metadata) => {
      if (speakerActive >= 3) await new Promise<void>((resolve) => speakerQueue.push(resolve));
      else speakerActive++;
      try {
        this.assertCurrent(generation);
        return await this.client.getSpeakerState(did, metadata);
      } finally {
        const next = speakerQueue.shift();
        if (next) next();
        else speakerActive--;
      }
    };
    let publication = false;
    const publish = () => {
      if (publication) return;
      publication = true;
      queueMicrotask(() => {
        publication = false;
        if (generation === this.generation) this.send();
      });
    };
    let failure: unknown, rejectFailure!: (error: unknown) => void;
    const failed = new Promise<never>((_, reject) => {
      rejectFailure = reject;
    });
    const stop = (error: unknown) => {
      if ((error as { kind?: string })?.kind === 'auth' && !failure) {
        failure = error;
        rejectFailure(error);
      }
    };
    const reads: Promise<void>[] = [];
    const read = (device: CloudDevice, loadSpec?: () => Promise<DeviceSpec>) => {
      const known = this.specs.get(device.did);
      if (
        !device.online &&
        known &&
        !known.properties.some(
          (property) => property.access.includes('read') && isBattery(property),
        )
      )
        return;
      reads.push(
        this.readWithLock(device.did, { loadSpec, readProperties, speakerState, publish }).then(
          () => {},
          stop,
        ),
      );
    };
    const groups = new Map<string, CloudDevice[]>();
    for (const device of devices) {
      if (this.specs.has(device.did)) read(device);
      else {
        const key = this.specIdentity(device),
          group = groups.get(key) ?? [];
        group.push(device);
        groups.set(key, group);
      }
    }
    const pending = [...groups.values()];
    let cursor = 0;
    const worker = async () => {
      while (cursor < pending.length && generation === this.generation && !failure) {
        const group = pending[cursor++];
        try {
          const spec = await this.loadDeviceSpec(group[0], generation);
          if (generation === this.generation && !failure)
            for (const device of group) read(device, async () => spec);
        } catch (error) {
          if (generation === this.generation)
            for (const device of group)
              read(device, async () => {
                throw error;
              });
          stop(error);
        }
      }
    };
    const complete = Promise.all(Array.from({ length: Math.min(8, pending.length) }, worker)).then(
      () => Promise.all(reads),
    );
    await Promise.race([complete, failed]);
  }

  private batchDeviceReads(generation: number): NonNullable<DeviceReadOptions['readProperties']> {
    const pending: {
      queries: PropertyQuery[];
      resolve: (results: PropertyResult[]) => void;
      reject: (error: unknown) => void;
    }[] = [];
    let active = 0,
      scheduled = false;
    let failure: unknown;
    const activeDevices = new Set<string>();
    const pump = () => {
      scheduled = false;
      if (generation !== this.generation || failure) {
        for (const request of pending.splice(0))
          request.reject(failure ?? new Error('家庭已切换，请重新打开设备'));
        return;
      }
      while (active < 3 && pending.length) {
        const batch: typeof pending = [];
        const devices = new Set<string>();
        let count = 0;
        while (pending.length && batch.length < 10) {
          const index = pending.findIndex((request) => {
            const did = request.queries[0].did;
            return (
              !activeDevices.has(did) && !devices.has(did) && count + request.queries.length <= 50
            );
          });
          if (index < 0) break;
          const [next] = pending.splice(index, 1);
          count += next.queries.length;
          devices.add(next.queries[0].did);
          batch.push(next);
        }
        if (!batch.length) break;
        for (const did of devices) activeDevices.add(did);
        active++;
        void (async () => {
          try {
            const results = await this.client.readProperties(
              batch.flatMap((request) => request.queries),
            );
            for (const request of batch)
              request.resolve(results.filter((result) => result.did === request.queries[0].did));
          } catch (error) {
            if ((error as { kind?: string })?.kind === 'auth') failure = error;
            for (const request of batch) request.reject(error);
          } finally {
            for (const did of devices) activeDevices.delete(did);
            active--;
            pump();
          }
        })();
      }
    };
    return async (queries) => {
      if (failure) throw failure;
      const chunks: Promise<PropertyResult[]>[] = [];
      for (let index = 0; index < queries.length; index += 50) {
        const chunk = queries.slice(index, index + 50);
        chunks.push(
          new Promise<PropertyResult[]>((resolve, reject) => {
            pending.push({ queries: chunk, resolve, reject });
          }).catch((error) => {
            if (generation !== this.generation || (error as { kind?: string })?.kind === 'auth')
              throw error;
            return chunk.map((query) => ({ ...query, code: -1 }));
          }),
        );
      }
      if (!scheduled) {
        scheduled = true;
        setImmediate(pump);
      }
      return (await Promise.all(chunks)).flat();
    };
  }

  async getDevice(did: string): Promise<Device> {
    return this.readWithLock(did);
  }

  private async readWithLock(did: string, options: DeviceReadOptions = {}): Promise<Device> {
    const generation = this.generation;
    const writing = this.writes.get(did);
    if (writing) await writing.catch(() => {});
    this.assertCurrent(generation);
    const device = this.snapshot.devices.find((device) => device.did === did);
    if (!device) throw new Error('设备已不存在');
    if (this.snapshot.mode === 'demo') return structuredClone(device);
    this.requireLive();
    const existing = this.readLocks.get(did);
    if (existing) return existing;
    const task = this.readDevice(did, false, options);
    this.readLocks.set(did, task);
    try {
      return await task;
    } finally {
      if (this.readLocks.get(did) === task) this.readLocks.delete(did);
    }
  }

  /* 列出授权家庭的摄像头，不启动画面。 */
  async securityCameras(): Promise<SecurityCamera[]> {
    if (this.snapshot.mode === 'demo')
      return this.snapshot.devices
        .filter((d) => d.kind === 'camera')
        .map((d) => ({
          ...structuredClone(d),
          homeName: this.snapshot.homes.find((h) => h.id === d.homeId)?.name || '演示家庭',
        }));
    this.requireLive();
    const generation = this.generation;
    const result = await securityCatalogue(this.client, () => this.assertCurrent(generation));
    this.snapshot.securityFailures = result.failures;
    this.send();
    return result.cameras;
  }

  async cameraCapabilities(did: string) {
    this.requireLive();
    const generation = this.generation;
    const device = this.snapshot.devices.find(
      (d) => d.did === did && d.kind === 'camera' && d.homeId === this.snapshot.homeId,
    );
    if (!device) throw new Error('摄像头已不存在');
    const result = await this.client.cameraCapabilities(did, this.snapshot.homeId);
    this.assertCurrent(generation);
    return result;
  }

  diagnostics(did: string) {
    const device = this.snapshot.devices.find(
      (d) => d.did === did && (!d.homeId || d.homeId === this.snapshot.homeId),
    );
    if (!device) throw new Error('设备已不存在');
    return deviceDiagnostic(
      device,
      this.snapshot.mode === 'live' ? this.client.deviceDiagnostic?.(did) : undefined,
    );
  }

  async cameraSource(
    did: string,
    quality: CameraQuality,
    lens: CameraLens = 'primary',
    homeId = this.snapshot.homeId,
  ): Promise<string> {
    this.requireLive();
    const generation = this.generation,
      accountId = this.snapshot.account!.id,
      key = JSON.stringify([generation, accountId, homeId, did]);
    let task = this.cameraChecks.get(key);
    if (!task) {
      const pending = this.verifyCamera(did, homeId, generation, accountId).finally(() => {
        if (this.cameraChecks.get(key) === pending) this.cameraChecks.delete(key);
      });
      this.cameraChecks.set(key, pending);
      task = pending;
    }
    const { device, assertCurrent } = await task;
    assertCurrent();
    const power = device.properties.find((p) => p.siid === 2 && p.piid === 1 && p.name === 'on');
    if (power && power.status !== 'ok') throw new Error('暂时无法确认摄像头状态，请刷新后再查看。');
    if (power && power.value !== true && power.value !== 1)
      throw new Error('摄像头正在休眠，请先打开摄像开关。');
    if (device.model === 'isa.camera.cw501d') {
      const lensPower = device.properties.find(
        (p) => p.siid === (lens === 'primary' ? 19 : 20) && p.name === 'on',
      );
      if (lensPower && lensPower.status !== 'ok')
        throw new Error('暂时无法确认摄像头状态，请刷新后再查看。');
      if (lensPower?.status === 'ok' && (lensPower.value === false || lensPower.value === 0))
        throw new Error('当前镜头已关闭，请在摄像头设置中打开。');
    }
    const source = await this.client.getCameraSource(did, device.homeId!, quality, lens);
    assertCurrent();
    return source;
  }

  private async verifyCamera(
    did: string,
    homeId: string,
    generation: number,
    accountId: string,
  ): Promise<CameraVerification> {
    const selectedHome = homeId === this.snapshot.homeId,
      catalogue = this.snapshot.homes;
    let raw: CloudDevice | undefined;
    const current = () => {
      this.assertCurrent(generation);
      if (
        this.snapshot.mode !== 'live' ||
        this.snapshot.account?.id !== accountId ||
        this.client.getSession()?.userId !== accountId ||
        (this.snapshot.homes !== catalogue &&
          !this.snapshot.homes.some((home) => home.id === homeId))
      )
        throw new Error('账号或家庭授权已变化，请重新打开。');
      if (selectedHome && raw) {
        const latest = this.raw.get(did),
          device = this.snapshot.devices.find((device) => device.did === did);
        if (
          !latest ||
          latest.model !== raw.model ||
          latest.specType !== raw.specType ||
          latest.homeId !== homeId ||
          !latest.online ||
          device?.kind !== 'camera' ||
          device.homeId !== homeId ||
          !device.online
        )
          throw new Error('摄像头离线或家庭已变化，请重新打开。');
      }
    };
    const writing = this.writes.get(did);
    if (writing) await writing.catch(() => {});
    current();
    if (selectedHome) raw = this.raw.get(did);
    else {
      const homes = await this.client.listHomes();
      current();
      if (!homeId || !homes.some((home) => home.id === homeId))
        throw new Error('家庭授权已变化，请刷新安防页面。');
      const rows = await this.client.listDevices(homeId);
      current();
      raw = rows.find((row) => row.did === did && row.homeId === homeId);
    }
    if (!raw || raw.homeId !== homeId || deviceListEntry(raw).kind !== 'camera')
      throw new Error('摄像头已不存在，请刷新安防页面。');
    if (!raw.online) throw new Error('摄像头离线或家庭已变化，请重新打开。');
    current();
    const camera = raw,
      knownSpec = selectedHome ? this.specs.get(did) : undefined,
      spec = publicCameraSpec(knownSpec ?? (await this.client.getSpec(raw)));
    current();
    spec.properties = spec.properties.filter(
      (p) =>
        p.name === 'on' &&
        ((p.siid === 2 && p.piid === 1) ||
          (camera.model === 'isa.camera.cw501d' && (p.siid === 19 || p.siid === 20))),
    );
    spec.actions = [];
    const queries = spec.properties
      .filter((p) => p.access.includes('read'))
      .map((p) => ({ did, siid: p.siid, piid: p.piid }));
    let read: DeviceReadState = { status: 'skipped' };
    try {
      if (queries.length)
        read = { status: 'received', results: await this.client.readProperties(queries) };
    } catch (error) {
      current();
      if ((error as { kind?: string })?.kind === 'auth') throw error;
      throw new Error('暂时无法确认摄像头状态，请刷新后再查看。');
    }
    current();
    return {
      device: projectDeviceState(deviceListEntry(raw), spec, read, Date.now()),
      assertCurrent: current,
    };
  }

  async resetCameraPosition(
    did: string,
    homeId: string | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    this.requireLive();
    identifier(did);
    const target = homeId ?? this.snapshot.homeId;
    identifier(target);
    const generation = this.generation,
      account = this.snapshot.account?.id;
    const current = () => {
      if (signal.aborted) throw new Error('观看已取消。');
      this.assertCurrent(generation);
      this.requireLive();
      if (
        !account ||
        this.snapshot.account?.id !== account ||
        this.client.getSession()?.userId !== account
      )
        throw new Error('账号已变化，请重新打开摄像头。');
    };
    current();
    return this.serialized(did, async () => {
      current();
      await restoreSavedCameraPosition(this.client, did, target, {
        signal,
        assertCurrent: current,
      });
    });
  }

  /* 网络地址仅供主进程授权使用。 */
  cameraNetworkAddress(did: string, mode: 'allow' | 'remove' = 'allow'): string {
    this.requireLive();
    const device = this.snapshot.devices.find((candidate) => candidate.did === did);
    if (
      !device ||
      device.kind !== 'camera' ||
      !device.homeId ||
      device.homeId !== this.snapshot.homeId
    )
      throw new Error('摄像头或家庭已变化，请重新打开。');
    return mode === 'remove' ? '' : this.client.getCameraNetworkAddress(did, device.homeId);
  }

  /* 写锁内直接回读，避免自等待。 */
  private async readDevice(
    did: string,
    speakerOnly = false,
    options: DeviceReadOptions = {},
  ): Promise<Device> {
    const publish = options.publish ?? (() => this.send());
    speakerOnly &&= typeof this.client.getSpeakerState === 'function';
    const raw = this.raw.get(did);
    if (!raw) throw new Error('设备已不存在');
    const generation = this.generation;
    let spec = this.specs.get(did);
    if (!spec) {
      try {
        spec = await (options.loadSpec ? options.loadSpec() : this.loadDeviceSpec(raw, generation));
      } catch (error) {
        if (generation === this.generation) {
          const device = this.snapshot.devices.find((device) => device.did === did);
          if (device) {
            const kind = (error as { kind?: string })?.kind;
            device.specIssue =
              kind === 'unsupported'
                ? 'unsupported'
                : kind === 'auth'
                  ? 'auth'
                  : ['response', 'validation'].includes(kind ?? '')
                    ? 'invalid'
                    : 'temporary';
            device.specLoaded = false;
            publish();
          }
        }
        throw error;
      }
    }
    this.assertCurrent(generation);
    this.specs.set(did, spec);
    const previous = this.snapshot.devices.find((device) => device.did === did);
    if (!previous) throw new Error('设备已移除');
    const displaySpec = previous.kind === 'camera' ? publicCameraSpec(spec) : spec;
    const queries = displaySpec.properties
      .filter(
        (property) =>
          !speakerOnly && property.access.includes('read') && (raw.online || isBattery(property)),
      )
      .map((property) => ({ did, siid: property.siid, piid: property.piid }));
    let read: DeviceReadState = { status: 'skipped' };
    if (queries.length) {
      try {
        read = {
          status: 'received',
          results: await (options.readProperties
            ? options.readProperties(queries)
            : this.client.readProperties(queries)),
        };
      } catch (error) {
        if ((error as { kind?: string })?.kind === 'auth') throw error;
        read = { status: 'failed' };
      }
    }
    const next =
      speakerOnly && previous.specLoaded
        ? structuredClone(previous)
        : projectDeviceState(previous, displaySpec, read, Date.now());
    if (speakerOnly)
      for (const property of next.properties)
        if (property.name === 'volume')
          property.status = property.value === undefined ? 'unavailable' : 'stale';
    next.specIssue =
      !displaySpec.properties.some(
        (property) => property.access.includes('read') || property.access.includes('write'),
      ) && !displaySpec.actions.length
        ? 'empty'
        : undefined;
    if (next.kind === 'camera') next.cameraLocal = this.client.isCameraLocal?.(did);
    if (isSpeakerDevice(next) && next.online && typeof this.client.getSpeakerState === 'function') {
      try {
        const playback = await (options.speakerState
          ? options.speakerState(did, false)
          : this.client.getSpeakerState(did, false));
        this.assertCurrent(generation);
        next.speakerPlaying = playback.status === 1;
        next.nowPlaying = playback.track
          ? { ...playback.track, updatedAt: Date.now(), stale: false }
          : undefined;
        for (const property of next.properties) {
          if (isPlaybackState(property.name)) {
            const choice = property.values?.find((option) =>
              playback.status === 1
                ? playbackLabel(option.description) === true
                : playback.status === 2
                  ? /^(pause|paused|暂停|已暂停)$/i.test(option.description.trim())
                  : /^(stop|stopped|idle|停止|已停止|空闲)$/i.test(option.description.trim()),
            );
            if (choice) {
              property.value = choice.value;
              property.status = 'ok';
              property.updatedAt = Date.now();
            } else property.status = 'stale';
          }
          if (
            property.name === 'volume' &&
            playback.volume !== undefined &&
            (!property.range ||
              (playback.volume >= property.range[0] && playback.volume <= property.range[1]))
          ) {
            property.value = playback.volume;
            property.status = 'ok';
            property.updatedAt = Date.now();
          }
        }
      } catch {
        next.speakerPlaying = null;
        if (next.nowPlaying) next.nowPlaying = { ...next.nowPlaying, stale: true };
        for (const property of next.properties.filter((p) => isPlaybackState(p.name)))
          property.status = property.value === undefined ? 'unavailable' : 'stale';
      }
    }
    if (!next.online && next.nowPlaying) next.nowPlaying = { ...next.nowPlaying, stale: true };
    this.assertCurrent(generation);
    next.icon = deviceIconUrl(this.raw.get(did)?.icon) ?? next.icon;
    const index = this.snapshot.devices.findIndex((device) => device.did === did);
    if (index < 0) throw new Error('设备已移除');
    this.snapshot.devices[index] = next;
    publish();
    this.enrichSpeaker(next, generation, options);
    return structuredClone(next);
  }

  private enrichSpeaker(device: Device, generation: number, options: DeviceReadOptions = {}): void {
    const trackId = device.nowPlaying?.id;
    if (
      !isSpeakerDevice(device) ||
      !device.online ||
      !trackId ||
      device.nowPlaying?.stale ||
      typeof this.client.getSpeakerState !== 'function'
    )
      return;
    const saved = this.speakerMetadata.get(device.did);
    if (
      saved?.generation === generation &&
      saved.trackId === trackId &&
      Date.now() - saved.at < 30_000
    )
      return;
    const entry = { generation, trackId, at: Date.now() };
    this.speakerMetadata.set(device.did, entry);
    while (this.speakerMetadata.size > 100)
      this.speakerMetadata.delete(this.speakerMetadata.keys().next().value!);
    const state = options.speakerState
      ? options.speakerState(device.did)
      : this.client.getSpeakerState(device.did);
    void state
      .then(({ track }) => {
        if (
          generation !== this.generation ||
          this.speakerMetadata.get(device.did) !== entry ||
          track?.id !== trackId
        )
          return;
        const current = this.snapshot.devices.find((d) => d.did === device.did)?.nowPlaying;
        if (!current || current.id !== trackId || current.stale) return;
        const { title, artist, cover, lyrics } = track;
        Object.assign(current, { title, artist, cover, lyrics });
        if (options.publish) options.publish();
        else this.send();
      })
      .catch(() => {});
  }

  private async serialized<T>(did: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.writes.get(did);
    const task = (async () => {
      if (previous) await previous.catch(() => {});
      const reading = this.readLocks.get(did);
      if (reading) await reading.catch(() => {});
      return operation();
    })();
    this.writes.set(did, task);
    try {
      return await task;
    } finally {
      if (this.writes.get(did) === task) this.writes.delete(did);
    }
  }

  private musicDevice(did: string): Device {
    if (typeof did !== 'string' || !did || did.length > 200) throw new Error('音箱请求无效');
    const device = this.snapshot.devices.find((d) => d.did === did);
    if (!device || !device.online || !isSpeakerDevice(device)) throw new Error('音箱离线或已移除');
    if (this.snapshot.mode !== 'demo') this.requireLive();
    return device;
  }
  async speakerMusic(did: string, listId = 'queue', offset = 0) {
    const generation = this.generation;
    this.musicDevice(did);
    if (this.snapshot.mode === 'demo') {
      if (!Number.isInteger(offset) || offset < 0 || offset > 10000)
        throw new Error('音乐列表请求无效');
      const state = this.demoMusic.get(did);
      return {
        ...demoSpeakerMusic(listId, offset, state?.mode),
        ...(state?.currentId ? { currentId: state.currentId } : {}),
      };
    }
    const page = await this.client.getSpeakerMusic(did, listId, offset);
    this.assertCurrent(generation, '家庭已切换，请重新打开音乐列表');
    return page;
  }
  async playSpeakerMusic(did: string, selection: SpeakerSelection): Promise<Device> {
    validateSpeakerSelection(selection);
    const generation = this.generation;
    return this.serialized(did, async () => {
      this.assertCurrent(generation, '家庭已切换，请重新操作');
      const device = this.musicDevice(did);
      if (this.snapshot.mode === 'demo') {
        const song = demoSpeakerMusic(selection.listId).tracks.find(
          (song) => song.id === selection.trackId && song.index === selection.index,
        );
        if (!song) throw new Error('歌曲已不可用');
        const old = this.demoMusic.get(did);
        this.demoMusic.set(did, { mode: old?.mode ?? 'list', currentId: song.id });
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
        const state = device.properties.find((p) => isPlaybackState(p.name));
        const value = state?.values?.find((v) => playbackLabel(v.description) === true)?.value;
        if (state && value !== undefined) {
          state.value = value;
          state.status = 'ok';
          state.updatedAt = Date.now();
        }
        this.send();
        return structuredClone(device);
      }
      await this.client.playSpeakerMusic(did, selection);
      this.assertCurrent(generation, '家庭已切换，请在原音箱核对播放结果');
      return await this.readDevice(did, true);
    });
  }
  async setSpeakerMode(did: string, mode: SpeakerPlayMode): Promise<SpeakerPlayMode> {
    speakerModeCode(mode);
    const generation = this.generation;
    return this.serialized(did, async () => {
      this.assertCurrent(generation, '家庭已切换，请重新操作');
      this.musicDevice(did);
      if (this.snapshot.mode === 'demo') {
        this.demoMusic.set(did, { ...this.demoMusic.get(did), mode });
        return mode;
      }
      const confirmed = await this.client.setSpeakerMode(did, mode);
      this.assertCurrent(generation, '家庭已切换，请在原音箱核对播放模式');
      return confirmed;
    });
  }

  async seekSpeaker(did: string, position: number, trackId: string): Promise<Device> {
    validateSpeakerSeek(position, trackId);
    const generation = this.generation;
    return this.serialized(did, async () => {
      this.assertCurrent(generation, '家庭已切换，请重新操作');
      const device = this.musicDevice(did);
      if (this.snapshot.mode === 'demo') {
        if (
          device.nowPlaying?.id !== trackId ||
          !device.nowPlaying.duration ||
          position >= device.nowPlaying.duration
        )
          throw new Error('当前歌曲或进度已变化');
        device.nowPlaying.position = position;
        device.nowPlaying.positionAt = Date.now();
        this.send();
        return structuredClone(device);
      }
      await this.client.seekSpeaker(did, position, trackId);
      this.assertCurrent(generation, '家庭已切换，请在原音箱核对播放进度');
      return await this.readDevice(did, true);
    });
  }

  async setProperty(request: DevicePropertyRequest, boundary?: ControlBoundary): Promise<Device> {
    if (!request || typeof request.did !== 'string') throw new Error('设备请求无效');
    const generation = this.generation;
    return this.serialized(request.did, async () => {
      this.assertCurrent(generation, '家庭已切换，请重新操作');
      const device = this.snapshot.devices.find((device) => device.did === request.did);
      if (!device || !device.online) throw new Error('设备离线或已移除');
      const property = device.properties.find(
        (property) => property.siid === request.siid && property.piid === request.piid,
      );
      if (!property) throw new Error('请先读取设备规格');
      if (isReadOnlyTelemetry(property)) throw new Error('耗材寿命和电池读数只读，无法手动设置');
      validateProperty(property, request.value);
      if (this.snapshot.mode === 'demo') {
        property.value = request.value;
        property.status = 'ok';
        property.updatedAt = Date.now();
        this.send();
        return structuredClone(device);
      }
      this.requireLive();
      const spec = this.specs.get(device.did)!;
      const query = { did: device.did, siid: property.siid, piid: property.piid };
      const definition = spec.properties.find((item) => item.key === property.key)!;
      if (boundary)
        await this.client.writeScheduledProperty(query, request.value, definition, boundary);
      else await this.client.writeProperty(query, request.value, definition);
      this.assertCurrent(generation, '家庭已切换，操作结果请在原家庭中核对');
      if (!property.access.includes('read')) {
        this.notice('设置已提交', '此属性不支持读取，暂时无法确认实际结果。', 'warning');
        return structuredClone(device);
      }
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt) await new Promise((resolve) => setTimeout(resolve, 700));
        this.assertCurrent(generation, '家庭已切换，操作结果请在原家庭中核对');
        let next: Device;
        if (
          isSpeakerDevice(device) &&
          property.name === 'volume' &&
          typeof this.client.getSpeakerState === 'function'
        ) {
          next = await this.readDevice(device.did, true);
        } else {
          const definition = spec.properties.find((item) => item.key === property.key)!;
          let read: DeviceReadState;
          try {
            read = {
              status: 'received',
              results: await this.client.readProperties([
                { did: device.did, siid: property.siid, piid: property.piid },
              ]),
            };
          } catch (error) {
            if ((error as { kind?: string })?.kind === 'auth') throw error;
            read = { status: 'failed' };
          }
          this.assertCurrent(generation, '家庭已切换，操作结果请在原家庭中核对');
          const current = this.snapshot.devices.find((item) => item.did === device.did)!;
          const confirmed = projectDeviceState(
            current,
            { ...spec, properties: [definition] },
            read,
            Date.now(),
          ).properties[0];
          current.properties = current.properties.map((item) =>
            item.key === property.key ? confirmed : item,
          );
          this.send();
          next = structuredClone(current);
        }
        const actual = next.properties.find((item) => item.key === property.key);
        if (
          actual?.status === 'ok' &&
          (Object.is(actual.value, request.value) ||
            (typeof actual.value === 'number' &&
              typeof request.value === 'number' &&
              Math.abs(actual.value - request.value) < 1e-6))
        )
          return next;
      }
      throw new Error('设置已提交，但设备尚未回读确认，请稍后刷新核对。');
    });
  }

  async invokeAction(
    did: string,
    siid: number,
    aiid: number,
    input: unknown[],
    boundary?: ControlBoundary,
  ): Promise<Device> {
    const generation = this.generation;
    return this.serialized(did, async () => {
      this.assertCurrent(generation, '家庭已切换，请重新操作');
      const device = this.snapshot.devices.find((device) => device.did === did);
      if (!device || !device.online) throw new Error('设备离线或已移除');
      const action = device.actions.find((action) => action.siid === siid && action.aiid === aiid);
      if (!action) throw new Error('设备动作不可用');
      if (device.kind === 'camera' && /^(start-p2p-stream|stop-stream)$/.test(action.name))
        throw new Error('请使用实时画面的查看和停止按钮。');
      if (isReadOnlyAction(action, device.properties))
        throw new Error('耗材寿命和电池读数只读，无法手动设置');
      if (!Array.isArray(input) || input.length !== action.in.length)
        throw new Error('动作参数无效');
      const speaker = isSpeakerDevice(device);
      const target = speaker ? playbackTarget(action) : null;
      if (this.snapshot.mode === 'demo') {
        const status = device.properties.find((property) =>
          target !== null ? isPlaybackState(property.name) : property.name === 'status',
        );
        if (status) {
          const value =
            target !== null
              ? status.values?.find((option) => playbackLabel(option.description) === target)?.value
              : action.name.startsWith('start')
                ? 2
                : 1;
          if (value !== undefined) {
            status.value = value;
            status.status = 'ok';
            status.updatedAt = Date.now();
          }
        }
        this.send();
        return structuredClone(device);
      }
      this.requireLive();
      const spec = this.specs.get(did)!;
      boundary?.beforeWrite();
      if (!boundary && target !== null && typeof this.client.controlSpeaker === 'function')
        await this.client.controlSpeaker(did, target ? 'play' : 'pause');
      else
        await this.client.runAction(
          { did, siid, aiid },
          input,
          spec.actions.find((item) => item.siid === siid && item.aiid === aiid)!,
          spec,
          boundary,
        );
      this.assertCurrent(generation, '家庭已切换，操作结果请在原家庭中核对');
      this.notice('动作已提交', '设备结果请刷新核对。');
      for (let attempt = 0; ; attempt++) {
        if (attempt) await new Promise((resolve) => setTimeout(resolve, 700 * attempt));
        this.assertCurrent(generation, '家庭已切换，操作结果请在原家庭中核对');
        const next = await this.readDevice(did, speaker);
        if (target === null || speakerPlaying(next) === target) return next;
        if (attempt === 2) {
          if (next.speakerPlaying !== undefined) next.speakerPlaying = null;
          for (const property of next.properties.filter((p) => isPlaybackState(p.name)))
            property.status = 'stale';
          this.snapshot.devices[this.snapshot.devices.findIndex((d) => d.did === did)] = next;
          this.send();
          throw new Error('播放指令已提交，但播放状态尚未确认，请稍后刷新。');
        }
      }
    });
  }

  async runScene(id: string, boundary?: ControlBoundary): Promise<void> {
    const generation = this.generation;
    if (
      !this.snapshot.scenes.some(
        (scene) => scene.id === id && scene.homeId === this.snapshot.homeId,
      )
    )
      throw new Error('场景不可用');
    if (this.snapshot.mode === 'demo') {
      if (/sleep|away/.test(id)) {
        for (const device of this.snapshot.devices.filter((device) => device.kind === 'light')) {
          for (const property of device.properties.filter((property) => property.name === 'on'))
            property.value = false;
        }
      }
      this.send();
      return;
    }
    this.requireLive();
    boundary?.beforeWrite();
    await this.client.runScene(id, this.snapshot.homeId, boundary);
    this.assertCurrent(generation, '家庭已切换，场景结果请在原家庭中核对。');
    this.notice('场景已提交', '云端接受了执行请求，设备结果请刷新核对。');
  }

  async runHomeAction(
    action: HomeAction,
    sceneId?: string,
    boundary?: ControlBoundary,
  ): Promise<HomeActionResult> {
    if (!Object.hasOwn(HOME_ACTIONS, action)) throw new Error('整屋快捷动作无效');
    if (sceneId !== undefined && (typeof sceneId !== 'string' || !sceneId || sceneId.length > 200))
      throw new Error('场景无效');
    if (this.snapshot.mode === 'disconnected') throw new Error('请先登录米家账号');
    const generation = this.generation;
    const pending = this.homeActionTask;
    if (pending && pending.generation === generation) {
      if (!boundary && pending.action === action && pending.sceneId === sceneId)
        return pending.task;
      throw new Error('另一个整屋动作正在执行，请稍后再试。');
    }
    const task = this.executeHomeAction(action, sceneId, generation, boundary);
    const operation = { generation, action, sceneId, task };
    this.homeActionTask = operation;
    try {
      return await task;
    } finally {
      if (this.homeActionTask === operation) this.homeActionTask = undefined;
    }
  }

  private async executeHomeAction(
    action: HomeAction,
    sceneId: string | undefined,
    generation: number,
    boundary?: ControlBoundary,
  ): Promise<HomeActionResult> {
    if (action === 'scene') {
      if (!sceneId) throw new Error('请选择要执行的米家场景');
      await this.runScene(sceneId, boundary);
      this.assertCurrent(generation, '家庭已切换，场景结果请在原家庭中核对。');
      return { succeeded: 1, failed: 0, message: '米家场景已提交，设备结果请刷新核对。' };
    }
    const lights = this.snapshot.devices.filter(
      (device) =>
        ['light', 'plug', 'climate'].includes(device.kind) &&
        (!device.homeId || device.homeId === this.snapshot.homeId) &&
        (action === 'away' ||
          device.kind ===
            (
              { 'lights-off': 'light', 'plugs-off': 'plug', 'climate-off': 'climate' } as Record<
                string,
                string
              >
            )[action]),
    );
    let succeeded = 0,
      failed = 0;
    for (const light of lights) {
      boundary?.beforeWrite();
      this.assertCurrent(generation, '家庭已切换，整屋动作已停止。');
      try {
        if (!light.online) {
          failed++;
          continue;
        }
        const fresh = await this.getDevice(light.did);
        this.assertCurrent(generation, '家庭已切换，整屋动作已停止。');
        const properties = homePowerProperties(fresh, action);
        if (!properties.length) {
          failed++;
          continue;
        }
        for (const property of properties) {
          const off = switchValues(property)![0];
          if (property.status === 'ok' && Object.is(property.value, off)) continue;
          this.assertCurrent(generation, '家庭已切换，整屋动作已停止。');
          await this.setProperty(
            {
              did: light.did,
              siid: property.siid,
              piid: property.piid,
              value: off,
            },
            boundary,
          );
          this.assertCurrent(generation, '家庭已切换，整屋动作已停止。');
        }
        succeeded++;
      } catch {
        this.assertCurrent(generation, '家庭已切换，整屋动作已停止。');
        failed++;
      }
    }
    return {
      succeeded,
      failed,
      message: !lights.length
        ? '当前家庭没有符合条件的设备。'
        : `${succeeded} 台设备已确认关闭${failed ? `，${failed} 台离线、不支持或未能确认。` : '。'}`,
    };
  }

  async startWasherDraft(did: string, draft: Record<string, unknown>): Promise<Device> {
    const generation = this.generation;
    const operationKey = JSON.stringify([this.snapshot.account?.id, this.snapshot.homeId, did]);
    if (this.washerStarts.has(operationKey)) throw new Error('此洗衣机正在确认操作，请等待完成');
    this.washerStarts.add(operationKey);
    const pending = new Set<Promise<unknown>>();
    const track = <T>(request: Promise<T>): Promise<T> => {
      pending.add(request);
      const settled = () => pending.delete(request);
      void request.then(settled, settled);
      return request;
    };
    const check = () => this.assertCurrent(generation, '家庭已切换，洗衣启动流程已停止。');
    try {
      return await this.serialized(did, async () => {
        check();
        const device = this.snapshot.devices.find((device) => device.did === did);
        if (!device || device.model !== 'mibx2.washer.t19' || !device.online)
          throw new Error('洗衣机当前不可用');
        if (this.snapshot.mode === 'demo') {
          for (const property of device.properties) {
            if (property.key in draft) {
              if (isReadOnlyTelemetry(property))
                throw new Error('耗材寿命和电池读数只读，无法手动设置');
              validateProperty(property, draft[property.key]);
              property.value = draft[property.key];
            }
          }
          const status = device.properties.find((property) => property.name === 'status');
          if (status) status.value = 2;
          this.send();
          return structuredClone(device);
        }
        this.requireLive();
        const spec = this.specs.get(did);
        if (!spec) throw new Error('请先读取洗衣机规格');
        await applyWasherDraftAndStart({
          device,
          spec,
          draft,
          check,
          write: async (property, value) => {
            check();
            await track(
              this.client.writeProperty(
                { did, siid: property.siid, piid: property.piid },
                value,
                property,
              ),
            );
            check();
          },
          read: async (properties) => {
            check();
            const results = await track(
              this.client.readProperties(
                properties.map((property) => ({ did, siid: property.siid, piid: property.piid })),
              ),
            );
            check();
            return successfulReadValues(did, properties, results);
          },
          run: async (action) => {
            check();
            await track(
              this.client.runAction(
                { did, siid: action.siid, aiid: action.aiid },
                [],
                action,
                spec,
              ),
            );
            check();
          },
        });
        check();
        this.notice('洗涤开始指令已提交', '模式和所选参数已回读核对，运行状态请以设备为准。');
        return this.readDevice(did);
      });
    } finally {
      if (pending.size)
        void Promise.allSettled(pending).then(() => this.washerStarts.delete(operationKey));
      else this.washerStarts.delete(operationKey);
    }
  }

  async sendVoice(did: string, text: string): Promise<void> {
    if (typeof text !== 'string' || !text.trim() || text.length > 500)
      throw new Error('请输入有效指令');
    const device = await this.getDevice(did);
    const action = device.actions.find((action) => action.name === 'execute-text-directive');
    if (!action || ![1, 2].includes(action.in.length))
      throw new Error('此音箱没有已确认的文字指令能力');
    const input: unknown[] = [text];
    if (action.in.length === 2) {
      const quiet = this.specs
        .get(did)
        ?.properties.find(
          (property) => property.siid === action.siid && property.piid === action.in[1],
        );
      if (!quiet || !(quiet.format === 'bool' || /^u?int/.test(quiet.format)))
        throw new Error('此音箱的文字指令参数暂不支持');
      input.push(validatePropertyValue(quiet, quiet.format === 'bool' ? false : 0, false));
    }
    await this.invokeAction(did, action.siid, action.aiid, input);
  }

  async executeAutomation(
    accountId: string,
    homeId: string,
    actions: AutomationAction[],
    context: DailyTaskContext,
  ): Promise<void> {
    const generation = this.generation;
    const current = () => {
      context.assertDue();
      if (context.signal.aborted) throw new Error('自动化已取消');
      this.assertCurrent(generation);
      this.requireLive();
      if (this.snapshot.account?.id !== accountId || this.snapshot.homeId !== homeId)
        throw new Error('自动化对应的账号或家庭未连接');
    };
    const boundary = { signal: context.signal, beforeWrite: current };
    for (const action of actions) {
      current();
      if (action.kind === 'scene') {
        await this.runScene(action.sceneId, boundary);
      } else if (action.kind === 'home') {
        const result = await this.runHomeAction(action.action, undefined, boundary);
        if (result.failed) throw new Error('家庭快捷动作有设备未确认');
      } else {
        const device = await this.getDevice(action.did);
        current();
        if (!device.online || device.homeId !== homeId || device.model !== action.model)
          throw new Error('自动化设备已变化或离线');
        if (action.kind === 'property') {
          const property = device.properties.find(
            (p) => p.siid === action.siid && p.piid === action.piid,
          );
          if (!property || !automationProperty(device, property))
            throw new Error('自动化属性已不可用');
          if (property.status !== 'ok' || !Object.is(property.value, action.value))
            await this.setProperty(action, boundary);
        } else {
          const allowed = automationActions(device).some(
            (a) => a.siid === action.siid && a.aiid === action.aiid,
          );
          if (!allowed) throw new Error('自动化设备动作已不可用');
          await this.invokeAction(device.did, action.siid, action.aiid, [], boundary);
        }
      }
      current();
    }
  }

  async executeDailyTask(input: ScheduledTask, context: DailyTaskContext): Promise<void> {
    const task = validateDailyTasks([input])[0];
    const generation = this.generation;
    const current = () => {
      context.assertDue();
      if (context.signal.aborted) throw new Error('定时任务已取消');
      if (this.snapshot.settings.dailyTasksEnabled === false) throw new Error('每日任务已关闭');
      this.assertCurrent(generation);
      this.requireLive();
      if (
        this.snapshot.account?.id !== task.accountId ||
        this.client.getSession()?.userId !== task.accountId
      )
        throw new Error('定时任务对应账号未连接');
    };
    current();
    if (task.action === 'operations')
      return this.executeAutomation(task.accountId, task.homeId, task.actions, {
        signal: context.signal,
        assertDue: current,
      });
    await this.serialized(task.did, async () => {
      current();
      const homes = await this.client.listHomes();
      current();
      if (!homes.some((home) => home.id === task.homeId)) throw new Error('定时任务家庭授权已变化');
      const rows = await this.client.listDevices(task.homeId);
      current();
      const raw = rows.find(
        (device) =>
          device.did === task.did && device.homeId === task.homeId && device.model === task.model,
      );
      if (!raw || !raw.online) throw new Error('定时设备离线或已变化');
      const spec = await this.client.getSpec(raw);
      current();
      const candidate = projectDeviceState(
        deviceListEntry(raw),
        publicCameraSpec(spec),
        { status: 'skipped' },
        Date.now(),
      );
      const property = scheduledPowerProperties(candidate).find(
        (property) => property.siid === task.siid && property.piid === task.piid,
      );
      if (!property) throw new Error('定时任务电源开关已变化');
      const results = await this.client.readProperties([
        { did: task.did, siid: task.siid, piid: task.piid },
      ]);
      current();
      const confirmed = projectDeviceState(
        candidate,
        publicCameraSpec(spec),
        { status: 'received', results },
        Date.now(),
      );
      const power = scheduledPowerProperties(confirmed).find(
        (property) => property.siid === task.siid && property.piid === task.piid,
      );
      if (!power || power.status !== 'ok') throw new Error('无法确认定时设备电源状态');
      const values = switchValues(power)!;
      current();
      await this.client.writeScheduledProperty(
        { did: task.did, siid: task.siid, piid: task.piid },
        values[task.action === 'on' ? 1 : 0],
        spec.properties.find(
          (property) => property.siid === task.siid && property.piid === task.piid,
        )!,
        { signal: context.signal, beforeWrite: current },
      );
      current();
    });
  }

  private queueSettings<T>(work: () => Promise<T>): Promise<T> {
    const task = this.settingsPersistence.catch(() => {}).then(work);
    this.settingsPersistence = task;
    return task;
  }

  private async enterAccount(accountId: string, generation: number): Promise<void> {
    await this.queueSettings(async () => {
      this.assertCurrent(generation, '账号已切换，请重新操作');
      let settings = this.snapshot.settings;
      let backupFailed = false;
      const accounts = settings.scopedPreferences?.accounts ?? {};
      if (this.settingsBackups && !Object.hasOwn(accounts, accountId)) {
        try {
          const backup = await this.settingsBackups.load(accountId);
          if (backup)
            settings = validateSettings(
              mergeAccountSettings(settings, backup, accountId, !Object.keys(accounts).length),
            );
        } catch {
          backupFailed = true;
        }
      }
      this.assertCurrent(generation, '账号已切换，请重新操作');
      this.snapshot = disconnectedSnapshot(selectSettings(settings, accountId));
      this.snapshot.mode = 'live';
      this.snapshot.account = { id: accountId, name: '' };
      if (backupFailed)
        this.notice(
          '自动备份恢复失败',
          '请检查安装目录中的设置备份，或在设置页导入备份。',
          'warning',
        );
      else this.send();
    });
  }

  private async saveAutomaticSettingsBackup(accountId: string, settings: Settings): Promise<void> {
    if (!this.settingsBackups) return;
    try {
      await this.settingsBackups.save(accountId, settings);
      this.settingsBackupWarnings.delete(accountId);
    } catch {
      this.settingsBackupWarnings.set(
        accountId,
        '应用设置已保存，自动备份写入失败。请检查安装目录的写入权限和剩余空间。',
      );
    }
  }

  async restoreSettings(raw: unknown, backupAccount?: string): Promise<Snapshot> {
    return this.persistSettings(raw, { restoring: true, backupAccount });
  }

  async saveSettings(raw: unknown, base?: unknown, scope?: unknown): Promise<Snapshot> {
    if (scope !== undefined && scope !== orderScope(this.snapshot))
      throw new Error('账号或家庭已切换，请重新保存设置');
    return this.persistSettings(raw, {
      base: base === undefined ? undefined : validateSettings(base),
    });
  }

  private async persistSettings(
    raw: unknown,
    {
      restoring = false,
      backupAccount,
      base = this.snapshot.settings,
    }: { restoring?: boolean; backupAccount?: string; base?: Settings } = {},
  ): Promise<Snapshot> {
    const generation = this.generation;
    const { mode, account, homeId } = this.snapshot;
    const accountId = mode === 'live' ? account?.id : undefined;
    const sameScope = () =>
      this.snapshot.mode === mode &&
      this.snapshot.account?.id === account?.id &&
      this.snapshot.homeId === homeId;
    let settings = validateSettings(raw);
    return this.queueSettings(async () => {
      this.assertCurrent(generation, '账号或家庭已切换，请重新保存设置');
      if (!sameScope()) throw new Error('账号或家庭已切换，请重新保存设置');
      const local = this.snapshot.settings;
      if (!restoring && local !== base)
        settings = validateSettings(mergeSettingsDraft(base, settings, local).settings);
      if (backupAccount !== undefined) {
        if (backupAccount !== accountId) throw new Error('请登录此设置备份所属的米家账号。');
        const restoreGlobals = Object.keys(local.scopedPreferences?.accounts ?? {}).every(
          (id) => id === backupAccount,
        );
        settings = validateSettings(
          mergeAccountSettings(local, settings, backupAccount, restoreGlobals),
        );
      }
      if (accountId)
        settings = captureSettings(
          restoring ? selectSettings(settings, accountId, homeId) : settings,
          accountId,
          homeId,
        );
      await this.store.save('settings.json', settings);
      if (sameScope()) {
        this.snapshot.settings = settings;
        this.settingsWarnings = [];
      }
      if (accountId) await this.saveAutomaticSettingsBackup(accountId, settings);
      return this.send();
    });
  }

  async deviceHistory(did: string, days: number): Promise<DeviceHistoryResult> {
    identifier(did);
    if (![1, 7, 30].includes(days)) throw new Error('设备记录仅支持 1、7 或 30 天。');
    const device = this.snapshot.devices.find((item) => item.did === did);
    if (!device || device.homeId !== this.snapshot.homeId)
      throw new Error('设备或家庭已变化，请重新打开。');
    if (this.snapshot.mode === 'demo')
      return { status: 'unavailable', records: [], partial: false };
    this.requireLive();
    const generation = this.generation,
      account = this.snapshot.account?.id,
      home = this.snapshot.homeId;
    const current = () =>
      generation === this.generation &&
      this.snapshot.mode === 'live' &&
      this.snapshot.account?.id === account &&
      this.snapshot.homeId === home &&
      this.raw.get(did)?.model === device.model &&
      this.raw.get(did)?.homeId === home;
    if (!current()) throw new Error('设备或家庭已变化，请重新打开。');
    const key = JSON.stringify([generation, account, home, did, days]);
    const running = this.deviceHistoryTasks.get(key);
    if (running) return structuredClone(await running);
    if (this.deviceHistoryTasks.size >= 8) throw new Error('设备记录正在读取，请稍后重试。');
    const task = (async () => {
      const spec = this.specs.get(did) ?? (await this.client.getSpec(this.raw.get(did)!));
      if (!current()) throw new Error('账号或家庭已变化，设备记录读取已取消。');
      return readDeviceHistory(
        this.client,
        structuredClone(device),
        spec,
        days,
        Date.now(),
        current,
      );
    })();
    this.deviceHistoryTasks.set(key, task);
    try {
      return structuredClone(await task);
    } finally {
      if (this.deviceHistoryTasks.get(key) === task) this.deviceHistoryTasks.delete(key);
    }
  }

  async energyHistory(days: number): Promise<DailyEnergyPoint[]> {
    if (!Number.isInteger(days) || days < 1 || days > 400) throw new Error('用电历史范围无效');
    const now = Date.now();
    const devices = structuredClone(this.snapshot.devices);
    if (this.snapshot.mode === 'demo') return localDailyEnergy(demoHistory(), devices, now);
    if (this.snapshot.mode !== 'live') return [];
    const generation = this.generation;
    const request = ++this.energyRequest;
    const dailyKey = `daily-energy-${this.scope()}.json`;
    const historyKey = `history-${this.scope()}.json`;
    const specs = new Map(this.specs);
    const data = await this.store.read<HistoryPoint[]>(historyKey, [], { strict: true });
    if (generation !== this.generation) return [];
    const local = localDailyEnergy(Array.isArray(data) ? data : [], devices, now);
    const cloud = await cloudDailyEnergy(this.client, devices, specs, days, now);
    if (generation !== this.generation) return [];
    let result: DailyEnergyPoint[] = [];
    const commit = this.energyPersistence
      .catch(() => {})
      .then(async () => {
        if (generation !== this.generation) return;
        const revisionKey = (point: DailyEnergyPoint) =>
          JSON.stringify([dailyKey, point.did, dayStart(point.at), point.source]);
        const incoming = mergeDailyEnergy([...local, ...cloud], now).filter(
          (point) => (this.energyRevisions.get(revisionKey(point))?.request ?? 0) <= request,
        );
        const committedAt = Date.now();

        result = await this.store.update<DailyEnergyPoint[]>(dailyKey, [], (latest) => {
          this.assertCurrent(generation);
          return reconcileDailyEnergy(latest, incoming, committedAt);
        });
        for (const point of incoming) {
          if (
            result.some(
              (row) =>
                row.did === point.did &&
                row.source === point.source &&
                row.at === point.at &&
                row.kwh === point.kwh,
            )
          )
            this.energyRevisions.set(revisionKey(point), { request, at: point.at });
        }
        for (const [key, revision] of this.energyRevisions)
          if (revision.at < committedAt - 401 * 86_400_000) this.energyRevisions.delete(key);
      });
    this.energyPersistence = commit;
    await commit.catch((error) => {
      if (generation === this.generation) throw error;
    });
    if (generation !== this.generation) return [];
    await this.checkEnergyBudget(generation, result, data).catch(() => {});
    if (generation !== this.generation) return [];
    const deviceIds = new Set(devices.map((device) => device.did));
    return result.filter(
      (point) => deviceIds.has(point.did) && point.at >= now - days * 86_400_000,
    );
  }

  async history(days: number): Promise<HistoryPoint[]> {
    if (![1, 7, 30, 400].includes(days)) throw new Error('历史范围无效');
    if (this.snapshot.mode === 'demo') return demoHistory();
    if (this.snapshot.mode !== 'live') return [];
    const generation = this.generation;
    const now = Date.now();
    const devices = structuredClone(this.snapshot.devices);
    const key = `history-${this.scope()}.json`;
    const data = await this.store.read<HistoryPoint[]>(key, [], { strict: true });
    if (generation !== this.generation) return [];
    let cloud: HistoryPoint[] = [];
    if (days <= 30) {
      try {
        cloud = await environmentHistory(this.client, devices, days, now);
      } catch {}
    }
    if (generation !== this.generation) return [];
    return retention([...(Array.isArray(data) ? data : []), ...cloud], now).filter(
      (point) => point.at >= now - days * 86_400_000,
    );
  }

  private async sample(): Promise<void> {
    if (this.snapshot.mode !== 'live') return;
    const generation = this.generation;
    const key = `history-${this.scope()}.json`;
    const now = Date.now();
    const points = collectSamples(structuredClone(this.snapshot.devices), now);
    // 相同采样时间和读数不重复写入。

    const signature = JSON.stringify([Math.floor(now / 86_400_000), points]);
    if (this.sampleSignatures.get(key) === signature) return;
    const history = await this.store.update<HistoryPoint[]>(key, [], (history) => {
      this.assertCurrent(generation);
      return retention([...history, ...points], now);
    });
    if (generation !== this.generation) return;
    this.sampleSignatures.delete(key);
    this.sampleSignatures.set(key, signature);
    while (this.sampleSignatures.size > 20)
      this.sampleSignatures.delete(this.sampleSignatures.keys().next().value!);
    if (this.snapshot.settings.energyBudgets?.[orderScope(this.snapshot)]) {
      try {
        const daily = await this.store.read<DailyEnergyPoint[]>(
          `daily-energy-${this.scope()}.json`,
          [],
          { strict: true },
        );
        if (generation === this.generation)
          await this.checkEnergyBudget(
            generation,
            reconcileDailyEnergy(daily, localDailyEnergy(history, this.snapshot.devices, now), now),
            history,
          );
      } catch {
        // Budget notification depends on readable records and a durable monthly receipt.
      }
    }
  }

  private async checkEnergyBudget(
    generation: number,
    daily: DailyEnergyPoint[],
    history: HistoryPoint[],
  ) {
    if (generation !== this.generation || this.snapshot.mode !== 'live' || !this.snapshot.homeId)
      return;
    const { devices, settings } = this.snapshot;
    const scope = orderScope(this.snapshot);
    const budget = settings.energyBudgets?.[scope];
    if (!budget) return;
    const now = Date.now();
    const { monthCost } = energyDashboard(
      devices,
      daily,
      settings.electricityPrice,
      now,
      settings.electricityTariff,
      history,
      scope,
    );
    if (monthCost === null || monthCost < (budget.amount * budget.threshold) / 100) return;
    const month = tariffCycleKey(now, 'month');
    let notify = false;
    await this.store.update(`energy-budget-${this.scope()}.json`, '', (prior) => {
      this.assertCurrent(generation);
      if (typeof prior !== 'string' || (prior && !/^\d{4}-\d{2}$/.test(prior)))
        throw new Error('预算记录无效');
      if (prior >= month || this.snapshot.settings.energyBudgets?.[scope] !== budget) return prior;
      notify = true;
      return month;
    });
    if (notify && generation === this.generation)
      this.notice(
        '电费预算提醒',
        `本月已记录用电估算费用 ${monthCost.toFixed(2)} 元，达到 ${budget.threshold}% 预算阈值。`,
        'warning',
      );
  }
}
