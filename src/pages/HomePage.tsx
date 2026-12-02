import { ChevronRight, Clock, LayoutGrid, QrCode, Star } from 'lucide-react';
import { RoomCard } from '../components/DeviceCards';
import { Empty, RoomIllustration, SectionHeading } from '../components/ui';
import { timeString } from '../lib/device';
import { HomeStatusTiles } from '../components/HomeStatusTiles';
import { orderScope } from '../../shared/device-ui';
import type { PageContext } from './types';

export function HomePage({
  snapshot,
  home,
  devices,
  favorites,
  connected,
  greeting,
  roomNames,
  roomDevices,
  selectedRoom,
  onOpenRoom,
  openDevice,
  card,
  startLogin,
  setPage,
  disconnected,
  onShowDevices,
  orderBusy,
  onStatusOrder,
}: Pick<
  PageContext,
  | 'snapshot'
  | 'home'
  | 'devices'
  | 'favorites'
  | 'connected'
  | 'greeting'
  | 'roomNames'
  | 'roomDevices'
  | 'selectedRoom'
  | 'onOpenRoom'
  | 'openDevice'
  | 'card'
  | 'startLogin'
  | 'setPage'
  | 'disconnected'
  | 'onShowDevices'
  | 'orderBusy'
  | 'onStatusOrder'
>) {
  return (
    <>
      <section className="hero-card">
        <div className="hero-copy">
          <span className="eyebrow">{home?.name || 'YOUR CONNECTED HOME'}</span>
          <h2>
            {greeting}
            {snapshot.account?.name ? `，${snapshot.account.name}` : ''}
            <span className="greeting-dot">.</span>
          </h2>
          <p>
            {connected
              ? `家里的 ${devices.length} 台设备，一眼掌握。`
              : '一个更轻松、更有序的智能家。'}
          </p>
          <div className="hero-presence">
            <span className={`status-dot ${connected ? '' : 'muted'}`} />
            {connected
              ? `${devices.filter((d) => d.online).length} 台设备在线`
              : '等待连接你的家庭'}
            <span className="hero-sync">
              <Clock size={12} />
              {timeString(snapshot.lastSync)}
            </span>
          </div>
          {!connected && (
            <button className="button primary" onClick={() => void startLogin()}>
              <QrCode size={16} />
              连接米家账号
            </button>
          )}
        </div>
        <RoomIllustration variant={0} large />
        <HomeStatusTiles
          key={orderScope(snapshot)}
          devices={devices}
          onOpen={onShowDevices}
          order={snapshot.settings.statusOrders?.[orderScope(snapshot)] ?? []}
          busy={orderBusy}
          onOrder={onStatusOrder}
        />
      </section>
      {!connected ? (
        <section className="panel connect-panel">{disconnected}</section>
      ) : (
        <>
          <section className="panel rooms-panel">
            <SectionHeading title="房间" subtitle="每个空间，都有自己的节奏">
              <button className="text-button" onClick={() => setPage('rooms')}>
                查看全部
                <ChevronRight size={15} />
              </button>
            </SectionHeading>
            {roomNames.length ? (
              <div className="room-grid">
                {roomNames.slice(0, 4).map((name, i) => (
                  <RoomCard
                    key={name}
                    name={name}
                    devices={roomDevices(name)}
                    index={i}
                    selected={selectedRoom === name}
                    onOpen={() => {
                      onOpenRoom(name);
                    }}
                    onDevice={openDevice}
                  />
                ))}
              </div>
            ) : (
              <Empty
                icon={LayoutGrid}
                title="还没有房间"
                body="米家账号中的房间会在下次同步时显示。"
              />
            )}
          </section>
          <section className="panel favorites-panel">
            <SectionHeading title="常用设备" subtitle="把每天都用的设备放在手边">
              <button className="text-button" onClick={() => setPage('devices')}>
                <Star size={14} />
                管理收藏
              </button>
            </SectionHeading>
            {favorites.length ? (
              <div className="favorite-grid">{favorites.map((d) => card(d, true))}</div>
            ) : (
              <Empty icon={Star} title="收藏你的常用设备" body="在设备页面点击星标，即可放到首页。">
                <button className="button secondary" onClick={() => setPage('devices')}>
                  浏览设备
                  <ChevronRight size={15} />
                </button>
              </Empty>
            )}
          </section>
        </>
      )}
    </>
  );
}
