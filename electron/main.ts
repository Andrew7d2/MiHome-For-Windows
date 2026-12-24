import { MessageNotificationPoller } from './message-notification-poller';
import { SnapshotWindows } from './snapshot-windows';
import { DesktopRefresh } from './desktop-refresh';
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
import { allowWindowPermission } from './window-permissions';
import { registerIpc } from './ipc-handlers';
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
  writeSettingsBackupFile,
} from './settings-backup';
import { AutomaticSettingsBackups, settingsBackupAccount } from './automatic-settings-backups';
import { recoverSettings } from './validation';
import { TrayClickGuard } from './tray-click-guard';
import { SystemNotificationEvents, type SystemNotification } from './system-notifications';
import { orderScope } from '../shared/device-ui';
import { assertOperationScope, operationScope } from '../shared/operation-scope';
import { publicErrorMessage, UserVisibleError } from '../shared/errors';
import { AccountVault, readStartupSession } from './account-vault';
import { forgetAccountAfterPersistence } from './account-operations';
import { desktopWindowBounds, trayLayout, TRAY_PANEL_HEIGHT } from './tray-layout';
import { startupVisibility } from './startup-visibility';
import { MijiaClient, type AuthSession } from './protocol';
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
const snapshotWindows = new SnapshotWindows();
const windowFile = (role: 'main' | 'tray') =>
  path.join(__dirname, '../dist', role === 'tray' ? 'tray.html' : 'index.html');
function desktopWindow(id?: number) {
  if (main && !main.isDestroyed() && !main.webContents.isDestroyed() && main.webContents.id === id)
    return {
      window: main,
      role: 'main' as const,
      expectedUrl: pathToFileURL(windowFile('main')).href,
    };
  if (
    trayWindow &&
    !trayWindow.isDestroyed() &&
    !trayWindow.webContents.isDestroyed() &&
    trayWindow.webContents.id === id
  )
    return {
      window: trayWindow,
      role: 'tray' as const,
      expectedUrl: pathToFileURL(windowFile('tray')).href,
    };
}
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
const desktopRefresh = new DesktopRefresh({
  scope: () => [
    service.snapshot.mode,
    service.snapshot.account?.id,
    service.snapshot.homeId,
    service.scopeGeneration,
  ],
  online: () => net.isOnline(),
  refresh: () => service.refresh({ automatic: true }),
  report: (error) => {
    const event = syncNotifications.update(service.snapshot, error);
    if (event) service.notice(event.title, event.body, event.level);
  },
});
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
            service.notice('整屋动作未完成', publicErrorMessage(error, '请稍后重试。'), 'warning');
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
let deviceStateTimer: NodeJS.Timeout | undefined;
function showSystemNotification(event: SystemNotification): void {
  if (process.env.MIHOME_TEST_DATA_DIR || !Notification.isSupported()) return;
  try {
    const notification = new Notification({ title: event.title, body: event.body, icon: icon() });
    notification.on('click', () => {
      showMain();
      if (main && !main.isDestroyed() && !main.webContents.isDestroyed())
        main.webContents.send('open-messages');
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
  if (!trayWindow || trayWindow.isDestroyed()) return;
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
  if (trayWindow?.isDestroyed()) trayWindow = null;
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
    void trayWindow.loadFile(windowFile('tray'));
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
    if (!window.isDestroyed() && !window.webContents.isDestroyed())
      window.webContents.send('window-hidden');
    void cameraPlayer?.stopOwner(owner);
  };
  const refreshSnapshot = () => snapshotWindows.send(window, () => service.snapshotFrame());
  window.on('hide', resetDetails);
  window.on('minimize', resetDetails);
  window.on('show', refreshSnapshot);
  window.on('restore', refreshSnapshot);
  window.webContents.on('render-process-gone', () => void cameraPlayer?.stopOwner(owner));
  window.webContents.on('destroyed', () => void cameraPlayer?.stopOwner(owner));
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  const permissionAllowed = (
    id: number | undefined,
    permission: string,
    url: string,
    mainFrame: boolean,
  ) => {
    const source = desktopWindow(id);
    return !!source && allowWindowPermission(permission, url, source.expectedUrl, true, mainFrame);
  };
  window.webContents.session.setPermissionRequestHandler(
    (contents, permission, callback, details) =>
      callback(
        permissionAllowed(contents.id, permission, details.requestingUrl, details.isMainFrame),
      ),
  );
  window.webContents.session.setPermissionCheckHandler((contents, permission, _origin, details) =>
    permissionAllowed(
      contents?.id,
      permission,
      details.requestingUrl ?? contents?.getURL() ?? '',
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
  desktopRefresh.configure(service.snapshot.settings.refreshSeconds);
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
    clearInterval(deviceStateTimer);
    desktopRefresh.stop();
    cameraPlayer?.shutdown();
    service?.client.close?.();
  });
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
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
      const accountCipher = {
        available: credentialEncryptionAvailable,
        encrypt: (plaintext: string) => safeStorage.encryptString(plaintext),
        decrypt: (ciphertext: Buffer) => safeStorage.decryptString(ciphertext),
      };
      const accountVault = new AccountVault(store, accountCipher);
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
              throw new UserVisibleError('Windows 凭据加密暂不可用，无法保存登录。');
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
                  false,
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
        (s, update) => {
          configureHomeActionShortcut();
          notificationEvents.snapshot(s).forEach(showSystemNotification);
          void messagePoller?.tick();
          const scope = `${s.mode}:${s.account?.id ?? ''}:${s.homeId ?? ''}`;
          if (activeCameraScope !== scope) {
            activeCameraScope = scope;
            void cameraPlayer?.stopAll();
            windowsAutomation?.reset();
          }
          for (const window of [main, trayWindow])
            snapshotWindows.send(window, () => service.snapshotFrame(), update);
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
              path.join(path.dirname(process.execPath), 'Backup'),
              path.join(path.dirname(process.execPath), 'settings-backups'),
            )
          : undefined,
      );
      const cameraExecutable = app.isPackaged
        ? path.join(process.resourcesPath, 'camera/go2rtc.exe')
        : path.join(
            process.env.MIHOME_DEV_ROOT ?? path.resolve(__dirname, '..'),
            'vendor/go2rtc/go2rtc.exe',
          );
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
        if (trayWindow && !trayWindow.isDestroyed() && trayWindow.isVisible()) positionTray();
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
      const checkScope = (scope?: string) =>
        assertOperationScope(scope, service.snapshot, service.scopeGeneration);
      const markActiveAccount = async () => {
        const id = service.snapshot.mode === 'live' ? service.snapshot.account?.id : undefined;
        if (id && service.client.getSession()?.userId === id) {
          try {
            await accountVault.markUsed(id);
          } catch {
            service.notice('多账号保存失败', '登录仍可使用，无法更新最近使用时间。', 'warning');
          }
        }
      };
      registerIpc(ipcMain, desktopWindow, {
        async releaseUpdate() {
          await releaseCheck;
          return (
            availableRelease && { version: availableRelease.version, notes: availableRelease.notes }
          );
        },
        async openReleaseUpdate() {
          if (availableRelease) await shell.openExternal(availableRelease.url);
        },
        cameraCapabilities: (_, did) => service.cameraCapabilities(did),
        dataFile: ({ window }, operation, days) => dataFile(service, window, operation, days),
        diagnostics: (_, did) => service.diagnostics(did),
        async exportDiagnostics({ window }, did) {
          const report = service.diagnostics(did);
          const result = await dialog.showSaveDialog(window, {
            title: '导出脱敏诊断',
            defaultPath: 'MiHome-Windows-diagnostic.json',
            filters: [{ name: '诊断报告', extensions: ['json'] }],
          });
          if (result.canceled || !result.filePath) return false;
          await writeFile(result.filePath, JSON.stringify(report, null, 2), { mode: 0o600 });
          return true;
        },
        bootstrap: () => service.snapshotFrame(),
        refresh: () => service.refresh(),
        selectHome: (_, id) => service.selectHome(id),
        setDemo(_, enabled, scope) {
          checkScope(scope);
          accountChange++;
          return service.setDemo(enabled);
        },
        async loginStart() {
          accountChange++;
          const result = await service.loginStart();
          if ('status' in result) {
            await markActiveAccount();
            configureDesktop();
          }
          return result;
        },
        async loginPoll(_, id) {
          const result = await service.loginPoll(id);
          if (result.status === 'success') {
            await markActiveAccount();
            configureDesktop();
          }
          return result;
        },
        logout(_, scope) {
          checkScope(scope);
          accountChange++;
          return service.logout();
        },
        accounts: () => (service.snapshot.mode === 'demo' ? [] : accountVault.list()),
        async switchAccount(_, id) {
          const revision = ++accountChange;
          const session = await accountVault.read(id);
          if (revision !== accountChange)
            throw new UserVisibleError('账号选择已改变，请重新操作。');
          if (!session) throw new UserVisibleError('账号已移除，请重新扫码。');
          const result = await service.activateAccount(session);
          if (revision === accountChange) await markActiveAccount();
          configureDesktop();
          return result;
        },
        async forgetAccount(_, id, scope) {
          checkScope(scope);
          const revision = ++accountChange;
          if (service.snapshot.account?.id === id || service.client.getSession()?.userId === id)
            await service.logout();
          if (revision !== accountChange)
            throw new UserVisibleError('账号选择已改变，请重新操作。');
          await forgetAccountAfterPersistence(accountVault, id, authPersistence);
          return service.send();
        },
        speakerMusic: (_, did, listId, offset) => service.speakerMusic(did, listId, offset),
        playSpeakerMusic: (_, did, selection) => service.playSpeakerMusic(did, selection),
        setSpeakerMode: (_, did, mode) => service.setSpeakerMode(did, mode),
        seekSpeaker: (_, did, position, trackId) => service.seekSpeaker(did, position, trackId),
        getDevice: (_, did) => service.getDevice(did),
        setTrayExpanded({ window }, expanded) {
          trayExpanded = expanded;
          if (window.isVisible()) positionTray();
        },
        securityCameras: () => service.securityCameras(),
        startCamera({ window }, did, quality, lens, homeId) {
          if (process.platform !== 'win32')
            throw new UserVisibleError('当前实时视频组件仅支持 Windows。');
          return cameraPlayer!.start(window.webContents.id, did, quality, lens, homeId);
        },
        moveCamera: ({ window }, id, direction) =>
          cameraPlayer!.move(window.webContents.id, id, direction),
        async cancelCamera({ window }, did, lens) {
          await cameraPlayer!.cancel(window.webContents.id, did, lens);
        },
        stopCamera: ({ window }, id) => cameraPlayer!.stop(id, window.webContents.id),
        async configureCameraNetwork(_, did, mode) {
          if (cameraNetworkBusy) throw new UserVisibleError('请先完成当前网络授权。');
          const ip = service.cameraNetworkAddress(did, mode);
          cameraNetworkBusy = true;
          try {
            await configureCameraFirewall(cameraExecutable, ip, mode, did);
          } finally {
            cameraNetworkBusy = false;
          }
        },
        setProperty: (_, request) => service.setProperty(request),
        invokeAction: (_, did, siid, aiid, input, scope) => {
          checkScope(scope);
          return service.invokeAction(did, siid, aiid, input, undefined, scope);
        },
        runScene: (_, id) => service.runScene(id),
        runHomeAction: (_, action, sceneId, scope) => {
          checkScope(scope);
          return service.runHomeAction(action, sceneId, undefined, scope);
        },
        sendVoice: (_, did, text) => service.sendVoice(did, text),
        startWasherDraft: (_, did, draft, scope) => {
          checkScope(scope);
          return service.startWasherDraft(did, draft, scope);
        },
        history: (_, days) => service.history(days),
        deviceHistory: (_, did, days) => service.deviceHistory(did, days),
        energyHistory: (_, days) => service.energyHistory(days),
        weatherCities: (_, query) => weatherService.search(query),
        weather: (_, location, force) => weatherService.read(location, force),
        selectWeatherCity(_, rawLocation) {
          const location = validateWeatherLocation(rawLocation);
          return service.saveSettings({
            ...service.snapshot.settings,
            weatherLocation: location,
            weatherCity: location.name,
          });
        },
        messages: () => service.messages(),
        async saveSettings(_, settings, base, scope) {
          const s = await service.saveSettings(settings, base, scope);
          configureDesktop();
          return s;
        },
        async backup({ window }) {
          const scope = operationScope(service.snapshot, service.scopeGeneration);
          const result = await dialog.showSaveDialog(main ?? window, {
            title: '导出配置备份',
            defaultPath: 'MiHome-Windows-settings.json',
            filters: [{ name: '配置文件', extensions: ['json'] }],
          });
          if (result.canceled || !result.filePath) return false;
          if (window.isDestroyed() || window.webContents.isDestroyed()) return false;
          checkScope(scope);
          await writeSettingsBackupFile(
            result.filePath,
            createSettingsBackup(service.snapshot.settings),
          );
          return true;
        },
        async restore({ window }, scope) {
          checkScope(scope);
          const result = await dialog.showOpenDialog(main ?? window, {
            title: '恢复配置备份',
            properties: ['openFile'],
            filters: [{ name: '配置文件', extensions: ['json'] }],
          });
          if (result.canceled || !result.filePaths[0]) return null;
          if (window.isDestroyed() || window.webContents.isDestroyed()) return null;
          const backup = await readSettingsBackupFile(result.filePaths[0]);
          checkScope(scope);
          const s = await service.restoreSettings(
            parseSettingsBackup(backup),
            settingsBackupAccount(backup),
          );
          configureDesktop();
          return s;
        },
        minimize: ({ window }) => window.minimize(),
        close: ({ window }) => window.close(),
        showMain() {
          showMain();
          trayWindow?.hide();
        },
      });
      await main.loadFile(windowFile('main'));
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
      const auth = await readStartupSession(store, accountCipher);
      messagePoller = new MessageNotificationPoller({
        snapshot: () => service.snapshot,
        read: () => service.messages(),
        deliver: (snapshot, messages) => {
          notificationEvents.messages(snapshot, messages).forEach(showSystemNotification);
        },
      });
      messagePoller.start();
      deviceStateTimer = setInterval(() => {
        desktopRefresh.observeNetwork();
        void service.syncDeviceStates();
      }, 15_000);
      await service.init(auth);
      if (
        auth &&
        service.snapshot.mode === 'live' &&
        service.snapshot.account?.id === auth.userId
      ) {
        try {
          await accountVault.remember(service.client.getSession() ?? auth);
        } catch {
          service.notice('多账号保存失败', '当前登录仍可使用，账号库暂不可用或已满。', 'warning');
        }
      }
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
        desktopRefresh.suspend();
        dailyTaskScheduler?.suspend();
        windowsAutomation?.reset(true);
      });
      powerMonitor.on('resume', () => {
        void dailyTaskScheduler?.resume();
        windowsAutomation?.reset(false);
        void windowsAutomation?.signal('resume');
        desktopRefresh.resume();
      });
      configureDesktop();
      if (launchVisibility.trayPanel) toggleTray();
    })
    .catch(() => {
      void dialog.showErrorBox('MiHome-Windows 无法启动', '初始化失败，请重新启动应用。');
      app.quit();
    });
}
