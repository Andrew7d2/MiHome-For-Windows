import './workspace-tools.css';
import { CommandPalette } from './components/CommandPalette';
import { HOME_ACTIONS } from '../shared/home-actions';
import { WeatherDrawer } from './components/WeatherDrawer';
import { useWeather } from './hooks/useWeather';
import { MessagesDrawer } from './components/MessagesDrawer';
import { useTheme } from './hooks/useTheme';
import { SpeakerMusicDrawer } from './components/SpeakerMusicDrawer';
import { BrandIcon } from './components/BrandIcon';
import { AlertCircle, ArrowUpRight, Check, FlaskConical, QrCode, WifiOff, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { Device } from '../shared/types';
import { bridge } from './bridge';
import { APP_NAME } from '../shared/version';
import { Header, Sidebar } from './components/AppShell';
import { DetailDrawer } from './components/DetailDrawer';
import { DeviceCard } from './components/DeviceCards';
import { ConfirmationDialog, LoginDialog } from './components/Dialogs';
import { TrayContent } from './components/TrayContent';
import { FloatingSpeaker } from './components/FloatingSpeaker';
import { Empty } from './components/ui';
import { useHomeActions } from './hooks/useHomeActions';
import { RunningDevices } from './components/RunningDevices';
import { useDailyEnergy, useHomeMessages } from './hooks/useDashboardData';
import { useMessageReads } from './hooks/useMessageReads';
import { headerReading, reorderSubset } from '../shared/dashboard';
import { useHistory, useSession } from './hooks/useHomeData';
import { powerProperty, quickPowerValue, timeString } from './lib/device';
import { type Page } from './lib/navigation';
import { PageContent } from './pages/PageContent';
import { ordered, orderScope } from '../shared/device-ui';
import { trayFavoritesOrderId, trayFavoriteDeviceOrder } from '../shared/tray-favorites';
import { trayShortcutsOrderId } from '../shared/tray-shortcuts';
import { selectTraySpeaker } from '../shared/tray-speaker';

const trayMode = new URLSearchParams(location.search).get('tray') === '1';

export default function App() {
  const session = useSession();
  const {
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
  } = useHomeActions(session);
  const {
    snapshot,
    setSnapshot,
    busy,
    error,
    setError,
    toast,
    setToast,
    now,
    perform,
    loginOpen,
    setLoginOpen,
    qr,
    setQr,
    loginStatus,
    startLogin,
  } = session;

  const [page, setRawPage] = useState<Page>('home');
  useEffect(() => {
    if (page !== 'settings' && snapshot?.settings.hiddenPages?.includes(page))
      setRawPage('settings');
  }, [page, snapshot?.settings.hiddenPages]);
  useLayoutEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  }, [page]);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [settingsRevision, setSettingsRevision] = useState(0);
  const [messagesOpen, setMessagesOpen] = useState(false);
  const [weatherOpen, setWeatherOpen] = useState(false);
  const weatherState = useWeather(snapshot?.settings.weatherLocation);
  useTheme(snapshot?.settings.theme ?? 'system');
  const leaveSettings = (action: () => void) => {
    if (page !== 'settings' || !settingsDirty) {
      action();
      return;
    }
    setConfirm({
      title: '设置尚未保存',
      body: '离开后将放弃本次修改。你也可以取消，返回设置页保存。',
      action: async () => {
        setSettingsDirty(false);
        setSettingsRevision((value) => value + 1);
        action();
      },
    });
  };
  const setPage = (next: Page) => {
    if (next === 'messages') {
      openMessages();
      return;
    }
    if (next === page) {
      setMessagesOpen(false);
      setWeatherOpen(false);
      return;
    }
    leaveSettings(() => {
      setMessagesOpen(false);
      setWeatherOpen(false);
      setRawPage(next);
    });
  };
  const openWeather = () => {
    closeDetails();
    setRunningGroup('');
    setMusicDid(null);
    setMessagesOpen(false);
    setWeatherOpen(true);
  };
  const openMessages = () => {
    setWeatherOpen(false);
    closeDetails();
    setRunningGroup('');
    setMusicDid(null);
    setMessagesOpen(true);
  };
  useEffect(() => bridge.onOpenMessages?.(openMessages), []);

  const { history, historyBusy, historyDays, setHistoryDays } = useHistory(
    snapshot,
    page,
    setError,
  );

  const { dailyEnergy, energyBusy, energyError } = useDailyEnergy(snapshot, page);
  const cloudMessages = useHomeMessages(snapshot);
  const messageReads = useMessageReads(snapshot, cloudMessages.messages);
  const [runningGroup, setRunningGroup] = useState('');
  const [musicDid, setMusicDid] = useState<string | null>(null);
  useEffect(
    () =>
      bridge.onWindowHidden?.(() => {
        closeDetails();
        setRunningGroup('');
        setMusicDid(null);
        setMessagesOpen(false);
        setWeatherOpen(false);
      }),
    [],
  );
  const musicDevice = snapshot?.devices.find((device) => device.did === musicDid);
  const trayMusicTarget = snapshot?.settings.traySpeakerTargets?.[orderScope(snapshot)] ?? '';
  useEffect(() => {
    if (trayMode) setMusicDid(null);
  }, [trayMusicTarget]);
  useEffect(() => {
    if (trayMode && musicDid && (!musicDevice || !musicDevice.online)) setMusicDid(null);
  }, [musicDid, musicDevice?.did, musicDevice?.online]);
  useEffect(() => {
    setMusicDid(null);
    setMessagesOpen(false);
    setWeatherOpen(false);
  }, [snapshot?.homeId, snapshot?.mode, snapshot?.account?.id]);
  useEffect(() => {
    if (selectedDevice || selectedRoom || runningGroup) {
      setMusicDid(null);
      setMessagesOpen(false);
      setWeatherOpen(false);
    }
  }, [selectedDevice, selectedRoom, runningGroup]);

  const shell = useRef<HTMLDivElement>(null);
  const drawerOpen = !!(
    selectedRoom ||
    selectedDevice ||
    runningGroup ||
    musicDevice ||
    messagesOpen ||
    weatherOpen
  );
  useEffect(() => {
    if (trayMode) void bridge.setTrayExpanded?.(drawerOpen).catch(() => {});
  }, [drawerOpen]);
  useLayoutEffect(() => {
    const element = shell.current;
    const header = element?.querySelector<HTMLElement>('.topbar');
    const main = element?.querySelector<HTMLElement>('.main-shell');
    if (!element || !header || !main) return;
    const update = () => {
      const zoom = parseFloat(getComputedStyle(element).zoom) || 1;
      element.style.setProperty(
        '--shell-header-height',
        `${header.getBoundingClientRect().height / zoom}px`,
      );
      element.style.setProperty(
        '--drawer-offset',
        `${parseFloat(getComputedStyle(main).marginRight) || 0}px`,
      );
    };
    const observer = new ResizeObserver(update);
    observer.observe(header);
    observer.observe(main);
    update();
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [drawerOpen, snapshot?.mode]);
  useEffect(
    () => setRunningGroup(''),
    [page, snapshot?.mode, snapshot?.account?.id, snapshot?.homeId],
  );
  const [query, setQuery] = useState('');
  const [roomFilter, setRoomFilter] = useState('all');
  const [kindFilter, setKindFilter] = useState('all');

  useEffect(() => setRoomFilter('all'), [snapshot?.mode, snapshot?.homeId]);

  const home = snapshot?.homes.find((h) => h.id === snapshot.homeId);
  const devices = useMemo(
    () =>
      snapshot
        ? ordered(
            snapshot.devices,
            snapshot.settings.deviceOrders[orderScope(snapshot)] ?? [],
            (d) => d.did,
          )
        : [],
    [snapshot],
  );
  const unsortedRooms = Array.from(
    new Set([
      ...(home?.rooms.map((r) => r.name) || []),
      ...devices.map((d) => d.roomName || '未分配房间'),
    ]),
  ).filter(Boolean);
  const roomKey = (name: string) => {
    const room = home?.rooms.find((room) => room.name === name);
    return JSON.stringify(room ? ['id', room.id] : ['name', name]);
  };
  const roomNames = ordered(
    unsortedRooms,
    snapshot?.settings.roomOrders?.[orderScope(snapshot)] ?? [],
    roomKey,
  );
  const roomDevices = (name: string) =>
    devices.filter((d) => (d.roomName || '未分配房间') === name);
  const filteredDevices = useMemo(
    () =>
      devices.filter(
        (d) =>
          (roomFilter === 'all' || (d.roomName || '未分配房间') === roomFilter) &&
          (kindFilter === 'all' || d.kind === kindFilter) &&
          `${d.name} ${d.model} ${d.roomName}`.toLowerCase().includes(query.toLowerCase()),
      ),
    [devices, roomFilter, kindFilter, query],
  );
  const favorites = devices.filter((d) => snapshot?.settings.favoriteIds.includes(d.did));
  const temperatureReading = snapshot ? headerReading(snapshot, 'temperature') : undefined;
  const humidityReading = snapshot ? headerReading(snapshot, 'humidity') : undefined;
  const temperature = temperatureReading?.value ?? null;
  const humidity = humidityReading?.value ?? null;
  useEffect(() => setRunningGroup(''), [snapshot?.mode, snapshot?.homeId]);
  const hour = new Date(now).getHours();
  const greeting =
    hour < 6
      ? '夜深了'
      : hour < 11
        ? '早上好'
        : hour < 14
          ? '中午好'
          : hour < 18
            ? '下午好'
            : '晚上好';
  const connected = snapshot && snapshot.mode !== 'disconnected';
  const modeLabel =
    snapshot?.mode === 'demo'
      ? '演示模式'
      : snapshot?.mode === 'live'
        ? snapshot.syncStatus === 'auth-required'
          ? '登录需验证'
          : snapshot.syncStatus === 'failed'
            ? '同步失败'
            : snapshot.syncStatus === 'syncing'
              ? '正在同步家庭'
              : '已连接米家'
        : '未连接';
  const card = (d: Device, compact = false) => (
    <DeviceCard
      key={d.did}
      device={d}
      favorite={!!snapshot?.settings.favoriteIds.includes(d.did)}
      compact={compact}
      busy={!!busy}
      onOpen={() => void openDevice(d)}
      onFavorite={() => void favorite(d.did)}
      onPower={() => {
        const p = powerProperty(d);
        const value = p ? quickPowerValue(p) : undefined;
        if (p && value !== undefined) void requestWrite(d, p, value);
        else void openDevice(d);
      }}
    />
  );
  const loginCTA = (
    <div className="empty-actions">
      <button className="button primary" onClick={() => void startLogin()}>
        <QrCode size={17} />
        连接米家账号
      </button>
      <button className="button secondary" onClick={enterDemo}>
        <FlaskConical size={17} />
        体验演示
      </button>
    </div>
  );
  const disconnected = (
    <Empty
      icon={WifiOff}
      title="让家，连接起来"
      body="连接你的米家账号，房间和设备会自动出现在这里。也可以先体验完整的演示界面。"
    >
      {loginCTA}
    </Empty>
  );
  if (!snapshot)
    return (
      <div className="startup">
        <div className="brand-symbol">
          <BrandIcon size={32} />
        </div>
        <h1>{APP_NAME}</h1>
        <p>{error || '正在准备你的家…'}</p>
        {error ? (
          <button className="button primary" onClick={() => window.location.reload()}>
            重新加载
          </button>
        ) : (
          <span className="loader" />
        )}
      </div>
    );
  return (
    <div
      ref={shell}
      className={`app-shell ${trayMode ? 'tray-mode' : ''} ${drawerOpen ? 'has-drawer' : ''}`}
      style={{ '--user-zoom': window.mihome ? 1 : snapshot.settings.zoom } as CSSProperties}
    >
      <Sidebar
        snapshot={snapshot}
        page={page}
        busy={busy}
        now={now}
        modeLabel={modeLabel}
        connected={!!connected}
        setPage={setPage}
        setQuery={setQuery}
        startLogin={startLogin}
        onWeather={openWeather}
        weather={weatherState.weather}
        weatherLocation={snapshot.settings.weatherLocation}
        unreadCount={messageReads.unreadCount}
        onSelectHome={(id) => leaveSettings(() => void perform('home', () => selectHome(id)))}
      />
      <div className="main-shell">
        <Header
          snapshot={snapshot}
          page={page}
          busy={busy}
          trayMode={trayMode}
          connected={!!connected}
          temperature={temperature}
          unreadCount={messageReads.unreadCount}
          humidity={humidity}
          temperatureRoom={temperatureReading?.device.roomName?.trim() || '未分配房间'}
          humidityRoom={humidityReading?.device.roomName?.trim() || '未分配房间'}
          temperatureSource={
            temperatureReading
              ? `${temperatureReading.device.name}${temperatureReading.stale ? ' · 上次读数' : ''}`
              : '暂无读数'
          }
          humiditySource={
            humidityReading
              ? `${humidityReading.device.name}${humidityReading.stale ? ' · 上次读数' : ''}`
              : '暂无读数'
          }
          setPage={setPage}
          onMessages={openMessages}
          onCloseWindow={() => leaveSettings(() => bridge.close())}
          onRefresh={() =>
            void perform('refresh', async () => {
              setSnapshot(await bridge.refresh());
              setToast('家庭数据已刷新');
            })
          }
        />
        <CommandPalette
          key={orderScope(snapshot)}
          snapshot={snapshot}
          busy={!!busy}
          onDevice={openDevice}
          onRoom={(room) =>
            leaveSettings(() => {
              closeDetails();
              setSelectedRoom(room);
            })
          }
          onScene={requestScene}
          onWrite={requestWrite}
        />
        {snapshot?.mode === 'demo' && (
          <div className="demo-banner">
            <FlaskConical size={15} />
            <span>演示模式 · 所有设备、数值与操作均为模拟</span>
            <button onClick={() => void startLogin()}>
              连接真实家庭
              <ArrowUpRight size={13} />
            </button>
          </div>
        )}
        {error && (
          <div className="error-banner" role="alert">
            <AlertCircle size={18} />
            <span>{error}</span>
            <button aria-label="关闭错误提示" onClick={() => setError('')}>
              <X size={15} />
            </button>
          </div>
        )}
        {snapshot.mode === 'live' && snapshot.syncError && !error && (
          <div className="error-banner sync-banner" role="alert">
            <AlertCircle size={18} />
            <span>{snapshot.syncError}</span>
            <button
              className="button secondary small"
              disabled={!!busy}
              onClick={() =>
                snapshot.syncStatus === 'auth-required'
                  ? void startLogin()
                  : void perform('refresh', async () => setSnapshot(await bridge.refresh()))
              }
            >
              {snapshot.syncStatus === 'auth-required' ? '重新登录' : '重新同步'}
            </button>
          </div>
        )}
        <main className="page-content">
          {trayMode ? (
            <TrayContent
              key={orderScope(snapshot, trayFavoritesOrderId(snapshot.homeId))}
              connected={!!connected}
              speakerSelection={selectTraySpeaker(
                { ...snapshot, devices },
                snapshot.settings.traySpeakerTargets,
              )}
              busy={!!busy}
              onWrite={requestWrite}
              onAction={requestSpeakerAction}
              onVoice={requestVoice}
              onOpenMusic={(device) => {
                setMessagesOpen(false);
                setWeatherOpen(false);
                closeDetails();
                setRunningGroup('');
                setMusicDid(device.did);
              }}
              favorites={favorites}
              columns={snapshot.settings.trayColumns ?? 2}
              onColumns={(columns) =>
                void settingsActions.save({ ...snapshot.settings, trayColumns: columns })
              }
              favoriteOrder={trayFavoriteDeviceOrder(
                snapshot.settings.deviceOrders[
                  orderScope(snapshot, trayFavoritesOrderId(snapshot.homeId))
                ],
                snapshot.settings.trayShortcutOrders?.[
                  orderScope(snapshot, trayShortcutsOrderId(snapshot.homeId))
                ],
              )}
              onFavoriteOrder={(ids) =>
                void saveOrder('deviceOrders', ids, trayFavoritesOrderId(snapshot.homeId))
              }
              scenes={ordered(
                snapshot.scenes,
                snapshot.settings.sceneOrders?.[orderScope(snapshot)] ?? [],
                (scene) => scene.id,
              )}
              scenesError={snapshot.scenesError}
              sceneIds={snapshot.settings.traySceneIds?.[orderScope(snapshot)]}
              cards={(d) => card(d, true)}
              loginCTA={loginCTA}
              runScene={requestTrayScene}
              cameras={devices.filter(
                (device) =>
                  device.kind === 'camera' &&
                  device.homeId === snapshot.homeId &&
                  snapshot.settings.trayCameraIds?.[orderScope(snapshot)]?.includes(device.did),
              )}
              onOpenCamera={(device) => {
                setWeatherOpen(false);
                setMessagesOpen(false);
                setMusicDid(null);
                void openDevice(device);
              }}
            />
          ) : (
            <>
              <PageContent
                {...{
                  snapshot: { ...snapshot, notices: messageReads.notices },
                  home,
                  devices,
                  favorites,
                  connected: !!connected,
                  greeting,
                  roomNames,
                  roomDevices,
                  selectedRoom,
                  onOpenRoom: (name: string) => {
                    setRunningGroup('');
                    setSelectedRoom(name);
                    setSelectedDevice(null);
                  },
                  openDevice,
                  openSecurityCamera,
                  card,
                  startLogin,
                  setPage,
                  disconnected,
                  query,
                  setQuery,
                  roomFilter,
                  setRoomFilter,
                  kindFilter,
                  setKindFilter,
                  filteredDevices,
                  orderBusy: !!busy,
                  onDeviceOrder: (ids: string[]) => void saveOrder('deviceOrders', ids),
                  onEnergyOrder: (ids: string[]) => void saveOrder('energyOrders', ids),
                  onRoomOrder: (names: string[]) =>
                    void saveOrder('roomOrders', names.map(roomKey)),
                  onStatusOrder: (ids: string[]) => void saveOrder('statusOrders', ids),
                  dailyEnergy,
                  energyBusy,
                  energyError,
                  cloudMessages: { ...cloudMessages, messages: messageReads.messages },
                  unreadCount: messageReads.totalUnreadCount,
                  onMarkAllRead: () =>
                    void perform('message-read', async () => messageReads.markAllRead()),
                  onShowDevices: (group: string) => {
                    closeDetails();
                    if (['battery', 'consumables'].includes(group)) setPage('consumables');
                    else setRunningGroup(group);
                  },
                  history,
                  historyBusy,
                  historyDays,
                  setHistoryDays,
                  onScene: requestScene,
                  onHomeAction: (action) =>
                    setConfirm({
                      title: action === 'lights-off' ? '关闭当前家庭的灯光' : HOME_ACTIONS[action],
                      body:
                        action === 'lights-off'
                          ? '将关闭当前家庭中在线且提供开关控制的灯具。逐台核对结果，离线或不支持的设备会跳过。'
                          : '将关闭当前家庭对应的在线设备。“离开家”包括灯光、普通插座、空调和风扇；排除计量插座及指示灯，逐台核对结果。',
                      action: async () => {
                        const result = await bridge.runHomeAction(action);
                        setToast(result.message);
                      },
                    }),
                }}
                page={page}
                busy={!!busy}
                settingsActions={{
                  ...settingsActions,
                  onDirtyChange: setSettingsDirty,
                  draftRevision: settingsRevision,
                }}
              />
            </>
          )}
        </main>
        <footer className="page-footer">
          <span>
            <span className={`status-dot ${connected ? '' : 'muted'}`} />
            {modeLabel}
          </span>
          <span>最近同步 {timeString(snapshot.lastSync)}</span>
        </footer>
      </div>
      {weatherOpen && (
        <WeatherDrawer
          location={snapshot.settings.weatherLocation}
          weather={weatherState.weather}
          error={weatherState.error}
          loading={weatherState.busy}
          onRefresh={weatherState.reload}
          onClose={() => setWeatherOpen(false)}
          onSelect={async (location) => {
            setSnapshot(await bridge.selectWeatherCity(location));
          }}
        />
      )}
      {messagesOpen && (
        <MessagesDrawer
          snapshot={{ ...snapshot, notices: messageReads.notices }}
          cloudMessages={{ ...cloudMessages, messages: messageReads.messages }}
          unreadCount={messageReads.totalUnreadCount}
          onMarkAllRead={() => void perform('message-read', async () => messageReads.markAllRead())}
          onClose={() => setMessagesOpen(false)}
        />
      )}
      {musicDevice && (
        <SpeakerMusicDrawer
          key={musicDevice.did}
          device={musicDevice}
          onClose={() => setMusicDid(null)}
        />
      )}
      <DetailDrawer
        cameraPreview={trayMode || page !== 'security'}
        selectedRoom={selectedRoom}
        selectedDevice={selectedDevice}
        roomNames={roomNames}
        roomDevices={roomDevices}
        loading={deviceLoading}
        busy={!!busy}
        mode={snapshot.mode}
        controlOrder={
          selectedDevice
            ? (snapshot.settings.controlOrders[orderScope(snapshot, selectedDevice.did)] ?? [])
            : []
        }
        onRoomOrder={(ids) =>
          void saveOrder(
            'deviceOrders',
            reorderSubset(
              devices.map((device) => device.did),
              ids,
            ),
          )
        }
        onControlOrder={(ids) =>
          selectedDevice && void saveOrder('controlOrders', ids, selectedDevice.did)
        }
        openDevice={openDevice}
        onClose={closeDetails}
        onBack={backToRoom}
        onWrite={requestWrite}
        onAction={requestAction}
        onWasher={requestWasher}
        onVoice={requestVoice}
      />
      {runningGroup && (
        <RunningDevices
          group={runningGroup}
          busy={!!busy}
          onWrite={requestWrite}
          devices={devices}
          onClose={() => setRunningGroup('')}
          onOpen={openDevice}
        />
      )}
      {connected && <FloatingSpeaker devices={devices} busy={!!busy} onVoice={requestVoice} />}
      {toast && (
        <div className="toast" role="status">
          <Check size={18} />
          {toast}
          <button aria-label="关闭提示" onClick={() => setToast('')}>
            <X size={14} />
          </button>
        </div>
      )}
      <ConfirmationDialog
        confirm={confirm}
        error={confirmationError}
        busy={busy}
        onClose={() => setConfirm(null)}
        onConfirm={executeConfirmation}
      />
      <LoginDialog
        loginOpen={loginOpen}
        qr={qr}
        busy={busy}
        loginStatus={loginStatus}
        error={error}
        startLogin={startLogin}
        onClose={() => {
          setLoginOpen(false);
          setQr(null);
        }}
      />
    </div>
  );
}
