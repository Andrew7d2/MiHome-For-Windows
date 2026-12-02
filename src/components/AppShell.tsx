import { WeatherIcon } from './WeatherDrawer';
import type { WeatherReport, WeatherLocation } from '../../shared/weather';
import { BrandIcon } from './BrandIcon';
import {
  ArrowUpRight,
  Bell,
  ChevronRight,
  Droplets,
  Home as HomeIcon,
  Minus,
  RefreshCw,
  Thermometer,
  X,
} from 'lucide-react';
import type { Snapshot } from '../../shared/types';
import { APP_NAME, APP_VERSION } from '../../shared/version';
import { bridge } from '../bridge';
import { NAV, orderedNavigation, type Page } from '../lib/navigation';
import { Select } from './Select';

interface SidebarProps {
  snapshot: Snapshot;
  page: Page;
  busy: string;
  now: number;
  modeLabel: string;
  connected: boolean;
  setPage: (page: Page) => void;
  setQuery: (text: string) => void;
  startLogin: () => Promise<void>;
  onSelectHome: (id: string) => void;
  unreadCount: number;
  onWeather: () => void;
  weather?: WeatherReport | null;
  weatherLocation?: WeatherLocation;
}
export function Sidebar({
  snapshot,
  page,
  busy,
  now,
  modeLabel,
  connected,
  setPage,
  setQuery,
  startLogin,
  onSelectHome,
  unreadCount,
  onWeather,
  weather,
  weatherLocation,
}: SidebarProps) {
  return (
    <aside className="sidebar">
      <div className="brand">
        <span className="brand-symbol">
          <BrandIcon size={30} />
        </span>
        <span>{APP_NAME}</span>
      </div>
      <div className="sidebar-home">
        <span className="eyebrow">我的家庭</span>
        <Select
          leading={<HomeIcon size={17} />}
          menuClassName="home-select-menu"
          matchTriggerWidth
          label="选择家庭"
          value={snapshot.homeId}
          disabled={!snapshot.homes.length || !!busy}
          onChange={onSelectHome}
          options={
            snapshot.homes.length
              ? snapshot.homes.map((h) => ({ value: h.id, label: h.name }))
              : [{ value: '', label: '尚未连接家庭' }]
          }
        />
      </div>
      <nav>
        {orderedNavigation(snapshot.settings.pageOrder)
          .filter(
            (item) => item.id === 'settings' || !snapshot.settings.hiddenPages?.includes(item.id),
          )
          .map((item) => (
            <button
              key={item.id}
              className={`nav-item ${page === item.id ? 'active' : ''}`}
              onClick={() => {
                setPage(item.id);
                setQuery('');
              }}
            >
              <item.icon size={20} strokeWidth={1.7} />
              <span>{item.label}</span>
              {item.id === 'messages' && unreadCount > 0 && (
                <span className="nav-badge">{unreadCount}</span>
              )}
            </button>
          ))}
      </nav>
      <div className="sidebar-bottom">
        <div className={`connection-pill ${snapshot.mode}`} data-sync-status={snapshot.syncStatus}>
          <span className="status-dot" />
          {modeLabel}
        </div>
        <button
          className="account-button"
          onClick={() => (connected ? setPage('account') : void startLogin())}
        >
          <span className="avatar">
            <BrandIcon size={30} />
          </span>
          <span>
            <b>{snapshot.account ? snapshot.account.name || '未设置昵称' : '欢迎回家'}</b>
            <small>
              {snapshot.mode === 'demo'
                ? '虚拟家庭 · 本地演示'
                : snapshot.account
                  ? `ID ${snapshot.account.id}`
                  : '点击连接你的账号'}
            </small>
          </span>
          <ChevronRight size={14} />
        </button>
        <div className="sidebar-time">
          <div className="sidebar-clock">
            <time>
              {new Date(now).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
            </time>
            <span className="sidebar-date">
              {new Date(now).toLocaleDateString('zh-CN', {
                month: 'long',
                day: 'numeric',
                weekday: 'long',
              })}
            </span>
          </div>
          <button
            className="sidebar-weather"
            aria-label="查看天气"
            title={
              weatherLocation
                ? `${weatherLocation.name} · 点击查看天气和切换城市`
                : '选择城市，查看天气'
            }
            onClick={onWeather}
          >
            <WeatherIcon code={weather?.code ?? null} day={weather?.day ?? true} size={23} />
            <small>
              <span className="sidebar-weather-city">{weatherLocation?.name ?? '选择城市'}</span>
              {weather?.temperature !== null && weather?.temperature !== undefined && (
                <span className="sidebar-weather-temperature">
                  {Math.round(weather.temperature)}°
                </span>
              )}
            </small>
          </button>
        </div>
        <span className="version">MiHome-Windows · v{APP_VERSION}</span>
      </div>
    </aside>
  );
}

interface HeaderProps {
  snapshot: Snapshot;
  page: Page;
  trayMode: boolean;
  busy: string;
  connected: boolean;
  temperature: number | null;
  humidity: number | null;
  temperatureSource: string;
  humiditySource: string;
  temperatureRoom: string;
  humidityRoom: string;
  unreadCount?: number;
  setPage: (page: Page) => void;
  onRefresh: () => void;
  onMessages: () => void;
  onCloseWindow?: () => void;
}
export function Header({
  page,
  trayMode,
  busy,
  connected,
  temperature,
  humidity,
  temperatureSource,
  humiditySource,
  temperatureRoom,
  humidityRoom,
  unreadCount = 0,
  setPage,
  onRefresh,
  onMessages,
  onCloseWindow,
}: HeaderProps) {
  return (
    <header className="topbar">
      <div>
        <div className="breadcrumb">
          我的家 <ChevronRight size={12} />
          {page === 'account' ? '小米账号' : NAV.find((n) => n.id === page)?.label}
        </div>
        <h1>
          {trayMode
            ? '托盘快捷面板'
            : page === 'home'
              ? '家庭概览'
              : page === 'account'
                ? '小米账号'
                : NAV.find((n) => n.id === page)?.label}
        </h1>
      </div>
      <div className="topbar-actions">
        <button
          className="environment-pill"
          aria-label="温湿度来源"
          title={`温度：${temperatureSource}；湿度：${humiditySource}。${trayMode ? '点击打开主窗口' : '点击选择来源'}`}
          onClick={() => (trayMode ? bridge.showMain() : setPage('settings'))}
        >
          <span className="environment-reading-group">
            <Thermometer size={17} />
            {temperature !== null && (
              <small className="sensor-tag" title={temperatureRoom}>
                {temperatureRoom}
              </small>
            )}
            <span>{temperature !== null ? `${temperature.toFixed(1)}°C` : '温度暂无数据'}</span>
          </span>
          {humidity !== null && (
            <>
              <i />
              <span className="environment-reading-group">
                <Droplets size={14} />
                {(temperature === null || humidityRoom !== temperatureRoom) && (
                  <small
                    className={`sensor-tag ${temperature !== null ? 'humidity-room-tag' : ''}`}
                    title={humidityRoom}
                  >
                    {humidityRoom}
                  </small>
                )}
                <span>{humidity.toFixed(0)}%</span>
              </span>
            </>
          )}
        </button>
        {trayMode && (
          <button
            className="button secondary small open-main-button"
            onClick={() => bridge.showMain()}
          >
            打开主窗口
            <ArrowUpRight size={14} />
          </button>
        )}
        <button
          className={`icon-button ${busy === 'refresh' ? 'spinning' : ''}`}
          aria-label="刷新设备"
          title="刷新设备"
          disabled={!!busy || !connected}
          onClick={onRefresh}
        >
          <RefreshCw size={18} />
        </button>
        <button
          className="icon-button notification-button"
          title="查看消息"
          aria-label="查看消息"
          onClick={onMessages}
        >
          <Bell size={18} />
          {unreadCount > 0 && <i />}
        </button>
        <span className="window-controls">
          <button aria-label="最小化窗口" onClick={() => bridge.minimize()}>
            <Minus size={16} />
          </button>
          <button aria-label="关闭窗口" onClick={onCloseWindow ?? (() => bridge.close())}>
            <X size={16} />
          </button>
        </span>
      </div>
    </header>
  );
}
