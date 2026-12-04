import { MessageNotificationPoller } from './message-notification-poller';
import { dataFile } from './data-files';
import { SyncNotifications } from './sync-notifications';
const syncNotifications = new SyncNotifications();
import { homeShortcutEntries } from '../shared/home-actions';
import { HomeShortcutRegistry } from './home-shortcut-registry';
import { WeatherService } from './weather';
import { validateWeatherLocation } from '../shared/weather';
import {
  app,
  BrowserWindow,
  ipcMain,
  Tray,
  Menu,
  nativeImage,
  globalShortcut,
  screen,
  safeStorage,
  dialog,
  shell,
  protocol,
  Notification,
  powerMonitor,
  net,
} from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { allowIpcSource, allowWindowPermission } from './window-permissions';
import { mkdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { HomeService } from './service';
import { DailyTaskScheduler } from './daily-task-scheduler';
import { WindowsAutomation, windowsProcessNames } from './windows-automation';
import { Store } from './store';
import {
  createSettingsBackup,
  parseSettingsBackup,
  readSettingsBackupFile,
} from './settings-backup';
import { AutomaticSettingsBackups, settingsBackupAccount } from './automatic-settings-backups';
import { recoverSettings } from './validation';
import { TrayClickGuard } from './tray-click-guard';
import { SystemNotificationEvents, type SystemNotification } from './system-notifications';
import { orderScope } from '../shared/device-ui';
import { AccountVault } from './account-vault';
import { forgetAccountAfterPersistence } from './account-operations';
import { desktopWindowBounds, trayLayout, TRAY_PANEL_HEIGHT } from './tray-layout';
import { startupVisibility } from './startup-visibility';
import { MijiaClient, type AuthSession } from './protocol';
import type { DevicePropertyRequest } from '../shared/types';
import { APP_NAME, APP_VERSION, RELEASE_REPOSITORY } from '../shared/version';
import { checkRelease, type ReleaseUpdate } from './release-check';
import { CameraPlayer } from './camera-player';
import { createCameraNetworkSetup } from './camera-network';
import { configureCameraFirewall } from './camera-firewall';
import { APP_ID, desktopIconPath, refreshPinnedIcons } from './app-icons';
import {
  applyAutoStartPreference,
  hasSavedSettings,
  initializeAutoStartPreference,
  type StartupContext,
} from './auto-start';
let main: BrowserWindow | null = null,
  trayWindow: BrowserWindow | null = null,
  tray: Tray | null = null,
  quitting = false;
let service: HomeService;
let dailyTaskScheduler: DailyTaskScheduler | undefined;
let windowsAutomation: WindowsAutomation | undefined;
let windowsAutomationTimer: NodeJS.Timeout | undefined;
const weatherService = new WeatherService((url, init) => net.fetch(String(url), init));
let cameraPlayer: CameraPlayer | undefined;
const cameraScope = () =>
  `${service?.snapshot.mode}:${service?.snapshot.account?.id ?? ''}:${service?.snapshot.homeId ?? ''}`;
let activeCameraScope = '';
let trayExpanded = false;
let cameraNetworkBusy = false;
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'mihome-camera',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
]);
let pollTimer: NodeJS.Timeout;
let registeredShortcut = '';
let attemptedShortcut = '';
let accountChange = 0;
const homeShortcuts = new HomeShortcutRegistry(globalShortcut);
function configureHomeActionShortcut(): void {
  const snapshot = service.snapshot,
    scope = orderScope(snapshot);

  if (snapshot.settings.trayShortcut !== attemptedShortcut) {
    homeShortcuts.update(
      scope,
      [],
      () => {},
      () => {},
    );
    return;
  }
  const entries =
    snapshot.mode === 'live'
      ? homeShortcutEntries(snapshot.settings.homeActionShortcuts?.[scope])
      : [];
  homeShortcuts.update(
    scope,
    entries,
    (action) => {
      if (scope !== orderScope(service.snapshot) || service.snapshot.mode !== 'live') return;
      void service
        .runHomeAction(action.action, action.sceneId)
        .then((result) => {
          if (scope === orderScope(service.snapshot))
            service.notice('整屋快捷动作', result.message, result.failed ? 'warning' : 'info');
        })
        .catch((error) => {
          if (scope === orderScope(service.snapshot))
            service.notice(
              '整屋动作未完成',
              error instanceof Error && /^[\u3400-\u9fff]/.test(error.message)
                ? error.message
                : '请稍后重试。',
              'warning',
            );
        });
    },
    (shortcut) =>
      service.notice(
        '整屋动作快捷键未注册',
        `快捷键「${shortcut}」可能被其他应用占用，请在设置中修改。`,
        'warning',
      ),
  );
}
const trayClicks = new TrayClickGuard();
const notificationEvents = new SystemNotificationEvents();
let messagePoller: MessageNotificationPoller | undefined;
let messagePollTimer: NodeJS.Timeout | undefined;
let deviceStateTimer: NodeJS.Timeout | undefined;
function showSystemNotification(event: SystemNotification): void {
  if (process.env.MIHOME_TEST_DATA_DIR || !Notification.isSupported()) return;
  try {
    const notification = new Notification({ title: event.title, body: event.body, icon: icon() });
    notification.on('click', () => {
      showMain();
      main?.webContents.send('open-messages');
    });
    notification.show();
  } catch {}
}
const startupContext: StartupContext = {
  platform: process.platform,
  executable: process.execPath,
  testDataDirectory: process.env.MIHOME_TEST_DATA_DIR,
};
function credentialEncryptionAvailable(): boolean {
  return (
    safeStorage.isEncryptionAvailable() &&
    (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')
  );
}
function icon() {
  return nativeImage.createFromPath(path.join(__dirname, 'icon.png'));
}
function showMain() {
  if (main && !main.isDestroyed()) {
    main.show();
    main.focus();
  }
}
function positionTray() {
  if (!trayWindow) return;
  const zoom = service.snapshot.settings.zoom;
  trayWindow.setBounds(
    trayLayout({
      displays: screen.getAllDisplays(),
      trayBounds: tray?.getBounds(),
      cursor: screen.getCursorScreenPoint(),
      width: trayExpanded ? Math.max(600, 320 * zoom) + 388 * zoom : 600,
      height: TRAY_PANEL_HEIGHT,
    }),
  );
}
function toggleTray() {
  if (trayWindow?.isVisible()) {
    trayWindow.hide();
    return;
  }
  if (!trayWindow) {
    trayWindow = new BrowserWindow({
      icon: icon(),
      width: 600,
      height: TRAY_PANEL_HEIGHT,
      minWidth: 320,
      frame: false,
      show: false,
      skipTaskbar: true,
      resizable: false,
      alwaysOnTop: true,
      transparent: true,
      roundedCorners: true,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    secure(trayWindow);
    void trayWindow.loadFile(path.join(__dirname, '../dist/index.html'), { query: { tray: '1' } });
    trayWindow.on('blur', () => {
      const point = screen.getCursorScreenPoint(),
        bounds = tray?.getBounds();
      if (
        bounds &&
        point.x >= bounds.x &&
        point.x < bounds.x + bounds.width &&
        point.y >= bounds.y &&
        point.y < bounds.y + bounds.height
      )
        trayClicks.blurredOverIcon(Date.now());
      trayWindow?.hide();
    });
    trayWindow.on('close', (event) => {
      if (!quitting) {
        event.preventDefault();
        trayWindow?.hide();
      }
    });
    trayWindow.on('closed', () => {
      trayWindow = null;
    });
  }
  positionTray();
  trayWindow.show();
  trayWindow.focus();
}
function secure(window: BrowserWindow) {
  const owner = window.webContents.id;
  const resetDetails = () => {
    window.webContents.send('window-hidden');
    void cameraPlayer?.stopOwner(owner);
  };
  const refreshSnapshot = () => window.webContents.send('snapshot', service.snapshot);
  window.on('hide', resetDetails);
  window.on('minimize', resetDetails);
  window.on('show', refreshSnapshot);
  window.on('restore', refreshSnapshot);
  window.webContents.on('render-process-gone', () => void cameraPlayer?.stopOwner(owner));
  window.webContents.on('destroyed', () => void cameraPlayer?.stopOwner(owner));
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  const appUrl = pathToFileURL(path.join(__dirname, '../dist/index.html')).href;
  const owned = (id?: number) =>
    [main, trayWindow].some((w) => w && !w.isDestroyed() && w.webContents.id === id);
  window.webContents.session.setPermissionRequestHandler(
    (contents, permission, callback, details) =>
      callback(
        allowWindowPermission(
          permission,
          details.requestingUrl,
          appUrl,
          owned(contents.id),
          details.isMainFrame,
        ),
      ),
  );
  window.webContents.session.setPermissionCheckHandler((contents, permission, _origin, details) =>
    allowWindowPermission(
      permission,
      details.requestingUrl ?? contents?.getURL() ?? '',
      appUrl,
      owned(contents?.id),
      details.isMainFrame,
    ),
  );
}
function configureDesktop() {
  main?.webContents.setZoomFactor(service.snapshot.settings.zoom);
  trayWindow?.webContents.setZoomFactor(service.snapshot.settings.zoom);
  if (trayWindow?.isVisible()) positionTray();
  const settings = service.snapshot.settings;
  applyAutoStartPreference(
    app,
    startupContext,
    settings.autoStart,
    settings.windowsAutomationEnabled === true &&
      settings.windowsRules?.some((rule) => rule.enabled && rule.trigger.kind === 'login'),
  );
  const next = service.snapshot.settings.trayShortcut;
  if (next !== attemptedShortcut) {
    if (registeredShortcut) globalShortcut.unregister(registeredShortcut);
    registeredShortcut = '';
    attemptedShortcut = next;
    if (next) {
      try {
        if (!globalShortcut.register(next, toggleTray))
          service.notice('快捷键未注册', '快捷键可能被其他应用占用，请在设置中修改。', 'warning');
        else registeredShortcut = next;
      } catch {
        service.notice('快捷键格式无效', '请使用 Ctrl+Alt+M 等组合。', 'warning');
      }
    }
  }
  configureHomeActionShortcut();
  clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    const scope = JSON.stringify([
      service.snapshot.mode,
      service.snapshot.account?.id,
      service.snapshot.homeId,
    ]);
    const report = (error?: unknown) => {
      if (
        scope !==
        JSON.stringify([
          service.snapshot.mode,
          service.snapshot.account?.id,
          service.snapshot.homeId,
        ])
      )
        return;
      const event = syncNotifications.update(service.snapshot, error);
      if (event) service.notice(event.title, event.body, event.level);
    };
    void service.refresh({ automatic: true }).then(() => report(), report);
  }, service.snapshot.settings.refreshSeconds * 1000);
}
app.setName(APP_NAME);
const dataDirectory = path.resolve(
  process.env.MIHOME_TEST_DATA_DIR || path.join(app.getPath('appData'), APP_NAME),
);
mkdirSync(dataDirectory, { recursive: true });
app.setPath('userData', dataDirectory);
app.setPath('sessionData', dataDirectory);
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showMain);
  app.on('before-quit', () => {
    quitting = true;
    dailyTaskScheduler?.stop();
    windowsAutomation?.reset(true);
    clearInterval(windowsAutomationTimer);
    messagePoller?.stop();
    clearInterval(messagePollTimer);
    clearInterval(deviceStateTimer);
    cameraPlayer?.shutdown();
    service?.client.close?.();
  });
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    clearInterval(pollTimer);
  });
  void app
    .whenReady()
    .then(async () => {
      app.setAppUserModelId(APP_ID);
      const desktopIcon = desktopIconPath(app.isPackaged, process.resourcesPath, __dirname);
      if (process.platform === 'win32' && app.isPackaged && !process.env.MIHOME_TEST_DATA_DIR)
        await refreshPinnedIcons(
          shell,
          path.join(
            app.getPath('appData'),
            'Microsoft/Internet Explorer/Quick Launch/User Pinned/TaskBar',
          ),
          process.execPath,
          desktopIcon,
        );
      const store = new Store(app.getPath('userData'));
      const accountVault = new AccountVault(store, {
        available: credentialEncryptionAvailable,
        encrypt: (plaintext) => safeStorage.encryptString(plaintext),
        decrypt: (ciphertext) => safeStorage.decryptString(ciphertext),
      });
      await initializeAutoStartPreference(
        app,
        startupContext,
        await hasSavedSettings(store.directory),
        (settings) => store.save('settings.json', settings),
      );
      const launchSettings = recoverSettings(await store.read('settings.json', {})).settings;
      let availableRelease: ReleaseUpdate | undefined;
      const releaseCheck =
        launchSettings.checkUpdatesOnStart && !process.env.MIHOME_TEST_DATA_DIR
          ? checkRelease(RELEASE_REPOSITORY, APP_VERSION, (url, init) =>
              net.fetch(String(url), init),
            ).then((release) => {
              availableRelease = release;
            })
          : Promise.resolve();
      const launchVisibility = startupVisibility(launchSettings, process.argv);
      let authPersistence: Promise<void> = Promise.resolve();
      const saveAuth = (session: AuthSession | undefined) => {
        const task = authPersistence
          .catch(() => {})
          .then(async () => {
            if (session && !credentialEncryptionAvailable())
              throw new Error('Windows 凭据加密暂不可用，无法保存登录。');
            await store.atomic(
              'session.bin',
              session ? safeStorage.encryptString(JSON.stringify(session)) : Buffer.alloc(0),
            );
            if (session) {
              try {
                await accountVault.remember(
                  session,
                  service?.snapshot.account?.id === session.userId
                    ? service.snapshot.account.name
                    : undefined,
                );
              } catch {
                service?.notice(
                  '多账号保存失败',
                  '当前登录仍已保存；账号库暂不可用或已满，可在账号页移除不用的账号后重试。',
                  'warning',
                );
              }
            }
          });
        authPersistence = task;
        return task;
      };
      service = new HomeService(
        store,
        (s) => {
          configureHomeActionShortcut();
          notificationEvents.snapshot(s).forEach(showSystemNotification);
          void messagePoller?.tick();
          const scope = `${s.mode}:${s.account?.id ?? ''}:${s.homeId ?? ''}`;
          if (activeCameraScope !== scope) {
            activeCameraScope = scope;
            void cameraPlayer?.stopAll();
            windowsAutomation?.reset();
          }
          for (const w of [main, trayWindow])
            if (w && !w.isDestroyed() && w.isVisible() && !w.isMinimized())
              w.webContents.send('snapshot', s);
        },
        saveAuth,
        new MijiaClient({
          onSessionRenewed: async (session) => {
            try {
              await saveAuth(session);
            } catch {
              service.notice(
                '登录续期保存失败',
                '本次连接已恢复，但无法保存续期结果，请检查本机存储后重试。',
                'warning',
              );
            }
          },
        }),
        app.isPackaged && process.platform === 'win32' && !process.env.MIHOME_TEST_DATA_DIR
          ? new AutomaticSettingsBackups(
              path.join(path.dirname(process.execPath), 'settings-backups'),
            )
          : undefined,
      );
      const cameraExecutable = app.isPackaged
        ? path.join(process.resourcesPath, 'camera/go2rtc.exe')
        : path.join(__dirname, '../vendor/go2rtc/go2rtc.exe');
      cameraPlayer = new CameraPlayer(
        cameraExecutable,
        (did, quality, lens, homeId) => service.cameraSource(did, quality, lens, homeId),
        cameraScope,
        (owner) =>
          [main, trayWindow].some(
            (w) =>
              w &&
              !w.isDestroyed() &&
              w.webContents.id === owner &&
              w.isVisible() &&
              !w.isMinimized(),
          ),
        app.isPackaged
          ? createCameraNetworkSetup(path.join(process.resourcesPath, 'camera/network.ps1'))
          : undefined,
        (did, homeId, signal) => service.resetCameraPosition(did, homeId, signal),
      );
      protocol.handle('mihome-camera', (request) => cameraPlayer!.response(request));
      const initialBounds = await store.read(
        'window-bounds.json',
        undefined as Electron.Rectangle | undefined,
      );
      const displayFor = (bounds: Electron.Rectangle | undefined) =>
        bounds &&
        [bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isSafeInteger) &&
        bounds.width > 0 &&
        bounds.height > 0 &&
        [bounds.x, bounds.y, bounds.width, bounds.height].every((n) => Math.abs(n) < 100_000)
          ? screen.getDisplayMatching(bounds)
          : screen.getPrimaryDisplay();
      const initialWork = displayFor(initialBounds).workArea;
      main = new BrowserWindow({
        ...desktopWindowBounds(initialBounds, initialWork),
        minWidth: Math.min(1024, initialWork.width),
        minHeight: Math.min(720, initialWork.height),
        show: false,
        frame: false,
        backgroundColor: '#eff3f8',
        title: 'MiHome-Windows',
        icon: icon(),
        webPreferences: {
          preload: path.join(__dirname, 'preload.cjs'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      let rememberBounds: NodeJS.Timeout | undefined;
      const rememberMain = () => {
        clearTimeout(rememberBounds);
        rememberBounds = setTimeout(() => {
          if (
            main &&
            !main.isDestroyed() &&
            !main.isMinimized() &&
            !main.isMaximized() &&
            !main.isFullScreen()
          )
            void store.save('window-bounds.json', main.getBounds()).catch(() => {});
        }, 400);
      };
      const fitDisplays = () => {
        if (trayWindow?.isVisible()) positionTray();
        if (
          !main ||
          main.isDestroyed() ||
          main.isMinimized() ||
          main.isMaximized() ||
          main.isFullScreen()
        )
          return;
        const previous = main.getBounds();
        const work = displayFor(previous).workArea;
        main.setMinimumSize(Math.min(1024, work.width), Math.min(720, work.height));
        const next = desktopWindowBounds(previous, work);
        if (
          next.x !== previous.x ||
          next.y !== previous.y ||
          next.width !== previous.width ||
          next.height !== previous.height
        )
          main.setBounds(next);
      };
      main.on('move', rememberMain);
      main.on('resize', rememberMain);
      main.on('restore', fitDisplays);
      screen.on('display-removed', fitDisplays);
      screen.on('display-metrics-changed', fitDisplays);
      app.once('will-quit', () => {
        clearTimeout(rememberBounds);
        screen.removeListener('display-removed', fitDisplays);
        screen.removeListener('display-metrics-changed', fitDisplays);
      });
      if (process.platform === 'win32')
        main.setAppDetails({
          appId: APP_ID,
          appIconPath: desktopIcon,
          appIconIndex: 0,
          relaunchCommand: `"${process.execPath}"`,
          relaunchDisplayName: APP_NAME,
        });
      secure(main);
      main.on('close', (event) => {
        if (!quitting && service.snapshot.settings.closeToTray) {
          event.preventDefault();
          main?.hide();
        } else if (!quitting) {
          quitting = true;
          app.quit();
        }
      });
      main.on('closed', () => {
        main = null;
      });
      main.webContents.once('did-finish-load', () => {
        if (launchVisibility.main) showMain();
      });
      ipcMain.handle('mihome', async (event, method: unknown, args: unknown) => {
        if (
          !allowIpcSource(
            event.senderFrame?.url ?? '',
            pathToFileURL(path.join(__dirname, '../dist/index.html')).href,
            [main, trayWindow].some(
              (window) => window && !window.isDestroyed() && window.webContents === event.sender,
            ),
            event.senderFrame !== null && event.senderFrame === event.sender.mainFrame,
          ) ||
          typeof method !== 'string' ||
          !/^[a-zA-Z][a-zA-Z0-9]{0,63}$/.test(method) ||
          !Array.isArray(args) ||
          args.length > 5
        )
          throw new Error('请求无效');
        try {
          switch (method) {
            case 'releaseUpdate': {
              await releaseCheck;
              return (
                availableRelease && {
                  version: availableRelease.version,
                  notes: availableRelease.notes,
                }
              );
            }
            case 'openReleaseUpdate':
              if (availableRelease) await shell.openExternal(availableRelease.url);
              return;
            case 'cameraCapabilities':
              return service.cameraCapabilities(args[0] as string);
            case 'dataFile':
              return dataFile(
                service,
                BrowserWindow.fromWebContents(event.sender)!,
                args[0],
                args[1],
              );
            case 'diagnostics':
              return service.diagnostics(args[0] as string);
            case 'exportDiagnostics': {
              const report = service.diagnostics(args[0] as string);
              const result = await dialog.showSaveDialog(
                BrowserWindow.fromWebContents(event.sender)!,
                {
                  title: '导出脱敏诊断',
                  defaultPath: 'MiHome-Windows-diagnostic.json',
                  filters: [{ name: '诊断报告', extensions: ['json'] }],
                },
              );
              if (result.canceled || !result.filePath) return false;
              await writeFile(result.filePath, JSON.stringify(report, null, 2), { mode: 0o600 });
              return true;
            }
            case 'bootstrap':
              return service.send();
            case 'refresh':
              return await service.refresh();
            case 'selectHome':
              return await service.selectHome(args[0] as string);
            case 'setDemo':
              accountChange++;
              return await service.setDemo(args[0] as boolean);
            case 'loginStart': {
              accountChange++;
              const result = await service.loginStart();
              if ('status' in result) configureDesktop();
              return result;
            }
            case 'loginPoll': {
              const result = await service.loginPoll(args[0] as string);
              if (result.status === 'success') configureDesktop();
              return result;
            }
            case 'logout':
              accountChange++;
              return await service.logout();
            case 'accounts':
              return service.snapshot.mode === 'demo' ? [] : await accountVault.list();
            case 'switchAccount': {
              const id = args[0];
              if (typeof id !== 'string' || !id || id.length > 200) throw new Error('账号无效');
              const revision = ++accountChange;
              const session = await accountVault.read(id);
              if (revision !== accountChange) throw new Error('账号选择已改变，请重新操作。');
              if (!session) throw new Error('账号已移除，请重新扫码。');
              const result = await service.activateAccount(session);
              configureDesktop();
              return result;
            }
            case 'forgetAccount': {
              const id = args[0];
              if (typeof id !== 'string' || !id || id.length > 200) throw new Error('账号无效');
              accountChange++;
              if (service.snapshot.account?.id === id || service.client.getSession()?.userId === id)
                await service.logout();
              await forgetAccountAfterPersistence(accountVault, id, authPersistence);
              return service.send();
            }
            case 'speakerMusic':
              return await service.speakerMusic(
                args[0] as string,
                args[1] as string | undefined,
                args[2] as number | undefined,
              );
            case 'playSpeakerMusic':
              return await service.playSpeakerMusic(
                args[0] as string,
                args[1] as import('../shared/speaker-music').SpeakerSelection,
              );
            case 'setSpeakerMode':
              return await service.setSpeakerMode(
                args[0] as string,
                args[1] as import('../shared/speaker-music').SpeakerPlayMode,
              );
            case 'seekSpeaker':
              return await service.seekSpeaker(
                args[0] as string,
                args[1] as number,
                args[2] as string,
              );
            case 'getDevice':
              return await service.getDevice(args[0] as string);
            case 'setTrayExpanded':
              if (event.sender.id !== trayWindow?.webContents.id || typeof args[0] !== 'boolean')
                return;
              trayExpanded = args[0];
              if (trayWindow.isVisible()) positionTray();
              return;
            case 'securityCameras':
              return await service.securityCameras();
            case 'startCamera':
              if (process.platform !== 'win32') throw new Error('当前实时视频组件仅支持 Windows。');
              return await cameraPlayer!.start(
                event.sender.id,
                args[0] as string,
                args[1] as import('../shared/types').CameraQuality,
                args[2] as import('../shared/types').CameraLens | undefined,
                args[3] as string | undefined,
              );
            case 'moveCamera':
              return cameraPlayer!.move(
                event.sender.id,
                args[0] as string,
                args[1] as import('../shared/types').CameraDirection,
              );
            case 'cancelCamera':
              return cameraPlayer!.cancel(
                event.sender.id,
                args[0] as string,
                args[1] as import('../shared/types').CameraLens | undefined,
              );
            case 'stopCamera':
              if (typeof args[0] !== 'string') throw new Error('观看请求无效。');
              return await cameraPlayer!.stop(args[0], event.sender.id);
            case 'configureCameraNetwork': {
              if (
                typeof args[0] !== 'string' ||
                (args[1] !== 'allow' && args[1] !== 'remove') ||
                !BrowserWindow.fromWebContents(event.sender)?.isVisible()
              )
                throw new Error('摄像头网络授权请求无效。');
              if (cameraNetworkBusy) throw new Error('请先完成当前网络授权。');
              const ip = service.cameraNetworkAddress(args[0], args[1]);
              cameraNetworkBusy = true;
              try {
                await configureCameraFirewall(cameraExecutable, ip, args[1], args[0]);
              } finally {
                cameraNetworkBusy = false;
              }
              return;
            }
            case 'setProperty':
              return await service.setProperty(args[0] as DevicePropertyRequest);
            case 'invokeAction':
              return await service.invokeAction(
                args[0] as string,
                args[1] as number,
                args[2] as number,
                args[3] as unknown[],
              );
            case 'runScene':
              return await service.runScene(args[0] as string);
            case 'runHomeAction':
              return await service.runHomeAction(
                args[0] as import('../shared/home-actions').HomeAction,
                args[1] as string | undefined,
              );
            case 'sendVoice':
              return await service.sendVoice(args[0] as string, args[1] as string);
            case 'startWasherDraft':
              return await service.startWasherDraft(
                args[0] as string,
                args[1] as Record<string, unknown>,
              );
            case 'history':
              return await service.history(args[0] as number);
            case 'deviceHistory':
              return await service.deviceHistory(args[0] as string, args[1] as number);
            case 'energyHistory':
              return await service.energyHistory(args[0] as number);
            case 'weatherCities':
              return await weatherService.search(args[0]);
            case 'weather':
              return await weatherService.read(args[0], args[1]);
            case 'selectWeatherCity': {
              const location = validateWeatherLocation(args[0]);
              return await service.saveSettings({
                ...service.snapshot.settings,
                weatherLocation: location,
                weatherCity: location.name,
              });
            }
            case 'messages':
              return await service.messages();
            case 'saveSettings': {
              const s = await service.saveSettings(args[0], args[1], args[2]);
              configureDesktop();
              return s;
            }
            case 'backup': {
              const result = await dialog.showSaveDialog(main!, {
                title: '导出配置备份',
                defaultPath: 'MiHome-Windows-settings.json',
                filters: [{ name: '配置文件', extensions: ['json'] }],
              });
              if (result.canceled || !result.filePath) return false;
              await writeFile(
                result.filePath,
                JSON.stringify(createSettingsBackup(service.snapshot.settings), null, 2),
              );
              return true;
            }
            case 'restore': {
              const scope = orderScope(service.snapshot);
              const result = await dialog.showOpenDialog(main!, {
                title: '恢复配置备份',
                properties: ['openFile'],
                filters: [{ name: '配置文件', extensions: ['json'] }],
              });
              if (result.canceled || !result.filePaths[0]) return null;
              const backup = await readSettingsBackupFile(result.filePaths[0]);
              if (scope !== orderScope(service.snapshot))
                throw new Error('账号或家庭已切换，请重新选择备份。');
              const s = await service.restoreSettings(
                parseSettingsBackup(backup),
                settingsBackupAccount(backup),
              );
              configureDesktop();
              return s;
            }
            case 'minimize':
              BrowserWindow.fromWebContents(event.sender)?.minimize();
              return;
            case 'close':
              BrowserWindow.fromWebContents(event.sender)?.close();
              return;
            case 'showMain':
              showMain();
              trayWindow?.hide();
              return;
            default:
              throw new Error('功能不可用');
          }
        } catch (error) {
          const safe =
            error instanceof Error && /^[\u3400-\u9fff]/.test(error.message)
              ? error.message
              : '操作失败，请刷新后重试。';
          throw new Error(safe);
        }
      });
      await main.loadFile(path.join(__dirname, '../dist/index.html'));
      tray = process.platform === 'win32' ? new Tray(desktopIcon) : new Tray(icon());
      tray.setToolTip('MiHome-Windows');
      tray.on('click', () => {
        if (trayClicks.shouldToggleFromIcon(Date.now())) toggleTray();
      });
      tray.on('double-click', showMain);
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: '打开主窗口', click: showMain },
          { label: '托盘快捷面板', click: toggleTray },
          { type: 'separator' },
          {
            label: '退出 MiHome-Windows',
            click: () => {
              quitting = true;
              app.quit();
            },
          },
        ]),
      );
      let auth: AuthSession | undefined;
      try {
        const bytes = await store.bytes('session.bin');
        if (bytes?.length && credentialEncryptionAvailable())
          auth = JSON.parse(safeStorage.decryptString(bytes));
      } catch {}
      if (auth) {
        try {
          await accountVault.remember(auth);
        } catch {
          service.notice('多账号保存失败', '当前登录仍可使用，账号库暂不可用或已满。', 'warning');
        }
      }
      messagePoller = new MessageNotificationPoller({
        snapshot: () => service.snapshot,
        read: () => service.messages(),
        deliver: (snapshot, messages) => {
          notificationEvents.messages(snapshot, messages).forEach(showSystemNotification);
        },
      });
      messagePollTimer = setInterval(() => void messagePoller?.tick(), 1000);
      deviceStateTimer = setInterval(() => void service.syncDeviceStates(), 15_000);
      await service.init(auth);
      if (process.argv.includes('--demo')) await service.setDemo(true);
      dailyTaskScheduler = new DailyTaskScheduler({
        store,
        tasks: () => service.snapshot.settings.dailyTasks ?? [],
        enabled: () => service.snapshot.settings.dailyTasksEnabled !== false,
        execute: (task, context) => service.executeDailyTask(task, context),
        notify: (notice) => {
          service.notice(notice.title, notice.body, notice.level);
          if (
            service.snapshot.settings.systemNotifications !== false &&
            (notice.level === 'info' || service.snapshot.mode !== 'live')
          )
            showSystemNotification(notice);
        },
      });
      await dailyTaskScheduler.start();
      if (process.platform === 'win32' && !process.env.MIHOME_TEST_DATA_DIR) {
        windowsAutomation = new WindowsAutomation({
          store,
          rules: () => {
            const s = service.snapshot;
            return s.mode === 'live' && s.settings.windowsAutomationEnabled
              ? (s.settings.windowsRules ?? []).filter(
                  (r) => r.enabled && r.accountId === s.account?.id && r.homeId === s.homeId,
                )
              : [];
          },
          processNames: windowsProcessNames,
          idle: () => powerMonitor.getSystemIdleTime(),
          execute: (rule, context) =>
            service.executeAutomation(rule.accountId, rule.homeId, rule.actions, context),
          notify: (rule, completed) =>
            service.notice(
              'Windows 自动化',
              `${rule.name} · ${completed ? '动作已处理' : '执行未完成，请核对设备'}`,
              completed ? 'info' : 'warning',
            ),
        });
        windowsAutomationTimer = setInterval(() => void windowsAutomation?.poll(), 5000);
        windowsAutomationTimer.unref();
        powerMonitor.on('lock-screen', () => void windowsAutomation?.signal('lock'));
        powerMonitor.on('unlock-screen', () => void windowsAutomation?.signal('unlock'));
        if (process.argv.includes('--windows-login')) void windowsAutomation.signal('login');
      }
      powerMonitor.on('suspend', () => {
        dailyTaskScheduler?.suspend();
        windowsAutomation?.reset(true);
      });
      powerMonitor.on('resume', () => {
        void dailyTaskScheduler?.resume();
        windowsAutomation?.reset(false);
        void windowsAutomation?.signal('resume');
      });
      configureDesktop();
      if (launchVisibility.trayPanel) toggleTray();
    })
    .catch(() => {
      void dialog.showErrorBox('MiHome-Windows 无法启动', '初始化失败，请重新启动应用。');
      app.quit();
    });
}
