import { DailyTasksPanel } from '../components/DailyTasksSettings';
import { AutomationSettings } from '../components/AutomationSettings';
import type { Settings } from '../../shared/types';
import { CloudMessages } from '../components/CloudMessages';
import { HOME_ACTIONS, type HomeAction } from '../../shared/home-actions';
import {
  ArrowUpRight,
  Bell,
  Home as HomeIcon,
  Layers,
  LayoutGrid,
  Search,
  SlidersHorizontal,
  Sun,
  X,
} from 'lucide-react';
import { RoomCard } from '../components/DeviceCards';
import { Empty, SectionHeading } from '../components/ui';
import { KIND_NAMES } from '../lib/device';
import type { PageContext } from './types';
import { useState } from 'react';
import { Select } from '../components/Select';
import { OrderButtons } from '../components/OrderButtons';
import { moveBefore, orderScope, ordered } from '../../shared/device-ui';

export function RoomsPage({
  connected,
  home,
  roomNames,
  devices,
  selectedRoom,
  roomDevices,
  onOpenRoom,
  openDevice,
  disconnected,
  orderBusy,
  onRoomOrder,
}: Pick<
  PageContext,
  | 'connected'
  | 'home'
  | 'roomNames'
  | 'devices'
  | 'selectedRoom'
  | 'roomDevices'
  | 'onOpenRoom'
  | 'openDevice'
  | 'disconnected'
  | 'orderBusy'
  | 'onRoomOrder'
>) {
  const [sorting, setSorting] = useState(false);
  const [dragged, setDragged] = useState('');
  return connected ? (
    <>
      <div className="page-intro">
        <h2>熟悉的空间，安心的日常</h2>
        <p>
          {home?.name} · {roomNames.length} 个房间 · {devices.length} 台设备
        </p>
      </div>
      <div className="room-sort-toolbar">
        <button
          className="button secondary small"
          disabled={orderBusy}
          onClick={() => setSorting(!sorting)}
        >
          {sorting ? '完成房间排序' : '调整房间顺序'}
        </button>
        {sorting && <span className="order-hint">拖动房间或用箭头调整，顺序自动保存。</span>}
      </div>
      <div className="room-grid full-room-grid">
        {roomNames.map((name, i) => (
          <div
            key={name}
            className={`room-sort-card ${sorting ? 'sorting' : ''}`}
            draggable={sorting && !orderBusy}
            onDragStart={(e) => {
              setDragged(name);
              e.dataTransfer.setData('text/plain', name);
            }}
            onDragOver={(e) => {
              if (sorting && dragged && !orderBusy) e.preventDefault();
            }}
            onDragEnd={() => setDragged('')}
            onDrop={(e) => {
              e.preventDefault();
              if (sorting && dragged && !orderBusy)
                onRoomOrder(moveBefore(roomNames, dragged, name));
              setDragged('');
            }}
          >
            {sorting && (
              <OrderButtons
                name={`房间 ${name}`}
                index={i}
                count={roomNames.length}
                disabled={orderBusy}
                onMove={(offset) => {
                  const next = [...roomNames];
                  [next[i], next[i + offset]] = [next[i + offset], next[i]];
                  onRoomOrder(next);
                }}
              />
            )}
            <div inert={sorting}>
              <RoomCard
                name={name}
                devices={roomDevices(name)}
                index={i}
                selected={selectedRoom === name}
                onOpen={() => {
                  onOpenRoom(name);
                }}
                onDevice={openDevice}
              />
            </div>
          </div>
        ))}
      </div>
      {!roomNames.length && (
        <section className="panel">
          <Empty icon={LayoutGrid} title="暂无房间" body="在米家 App 设置房间后，点击刷新同步。" />
        </section>
      )}
    </>
  ) : (
    <section className="panel">{disconnected}</section>
  );
}

export function DevicesPage({
  connected,
  query,
  setQuery,
  roomFilter,
  setRoomFilter,
  kindFilter,
  setKindFilter,
  roomNames,
  devices,
  filteredDevices,
  orderBusy,
  onDeviceOrder,
  card,
  disconnected,
}: Pick<
  PageContext,
  | 'connected'
  | 'query'
  | 'setQuery'
  | 'roomFilter'
  | 'setRoomFilter'
  | 'kindFilter'
  | 'setKindFilter'
  | 'roomNames'
  | 'devices'
  | 'filteredDevices'
  | 'orderBusy'
  | 'onDeviceOrder'
  | 'card'
  | 'disconnected'
>) {
  const [sorting, setSorting] = useState(false);
  const [dragged, setDragged] = useState('');
  return connected ? (
    <>
      <div className="device-toolbar">
        <label className="search-field">
          <Search size={17} />
          <input
            aria-label="搜索设备"
            placeholder="搜索设备名称、型号或房间"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button aria-label="清空搜索" onClick={() => setQuery('')}>
              <X size={14} />
            </button>
          )}
        </label>
        <label className="filter-select">
          <SlidersHorizontal size={16} />
          <Select
            label="按房间筛选"
            value={roomFilter}
            onChange={setRoomFilter}
            options={[
              { value: 'all', label: '全部房间' },
              ...roomNames.map((r) => ({ value: r, label: r })),
            ]}
          />
        </label>
        <button
          className={`button ${sorting ? 'primary' : 'secondary'}`}
          disabled={orderBusy}
          onClick={() => setSorting(!sorting)}
        >
          {sorting ? '完成排序' : '调整顺序'}
        </button>
      </div>
      <div className="filter-chips">
        <button
          className={kindFilter === 'all' ? 'selected' : ''}
          onClick={() => setKindFilter('all')}
        >
          全部设备 <span>{devices.length}</span>
        </button>
        {Array.from(new Set(devices.map((d) => d.kind))).map((k) => (
          <button
            key={k}
            className={kindFilter === k ? 'selected' : ''}
            onClick={() => setKindFilter(k)}
          >
            {KIND_NAMES[k]} <span>{devices.filter((d) => d.kind === k).length}</span>
          </button>
        ))}
      </div>
      {sorting && (
        <p className="order-hint">拖动设备卡片，或用上下箭头调整。设备和开关的顺序会自动保存。</p>
      )}
      <div className="devices-grid">
        {filteredDevices.map((d, i) =>
          sorting ? (
            <div
              key={d.did}
              className={`reorder-device ${dragged === d.did ? 'dragging' : ''}`}
              draggable={!orderBusy}
              onDragStart={(e) => {
                setDragged(d.did);
                e.dataTransfer.setData('text/plain', d.did);
                e.dataTransfer.effectAllowed = 'move';
              }}
              onDragOver={(e) => {
                if (dragged && !orderBusy) e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragged && !orderBusy)
                  onDeviceOrder(
                    moveBefore(
                      devices.map((d) => d.did),
                      dragged,
                      d.did,
                    ),
                  );
                setDragged('');
              }}
              onDragEnd={() => setDragged('')}
            >
              <OrderButtons
                name={d.name}
                index={i}
                count={filteredDevices.length}
                disabled={orderBusy}
                onMove={(offset) => {
                  const ids = devices.map((d) => d.did);
                  const a = ids.indexOf(d.did),
                    b = ids.indexOf(filteredDevices[i + offset].did);
                  [ids[a], ids[b]] = [ids[b], ids[a]];
                  onDeviceOrder(ids);
                }}
              />
              <div inert>{card(d)}</div>
            </div>
          ) : (
            card(d)
          ),
        )}
      </div>
      {!filteredDevices.length && (
        <section className="panel">
          <Empty icon={Search} title="没有找到设备" body="试试其他搜索词或房间筛选。" />
        </section>
      )}
      <p className="data-footnote">设备状态来自米家读取结果。不可读取的属性会单独标注。</p>
    </>
  ) : (
    <section className="panel">{disconnected}</section>
  );
}

export function ScenesPage({
  snapshot,
  connected,
  onScene,
  disconnected,
  busy,
  onTrayScenes,
  saveDailyTasks,
  onHomeAction,
}: Pick<PageContext, 'snapshot' | 'connected' | 'onScene' | 'disconnected'> & {
  busy: boolean;
  onHomeAction: (action: Exclude<HomeAction, 'scene'>) => void;
  onTrayScenes: (ids: string[] | undefined) => void;
  saveDailyTasks: (settings: Settings) => Promise<void>;
}) {
  const [sceneQuery, setSceneQuery] = useState('');
  const [sortingScenes, setSortingScenes] = useState(false);
  const scenes = ordered(
    snapshot.scenes,
    snapshot.settings.sceneOrders?.[orderScope(snapshot)] ?? [],
    (scene) => scene.id,
  );
  const shown = scenes.filter((scene) =>
    scene.name.toLocaleLowerCase().includes(sceneQuery.trim().toLocaleLowerCase()),
  );
  const selected =
    snapshot.settings.traySceneIds?.[orderScope(snapshot)] ??
    snapshot.scenes.map((scene) => scene.id);
  return connected ? (
    <>
      <div className="scene-intro-row">
        <div className="page-intro">
          <h2>智能</h2>
          <p>管理每日任务，一键执行米家手动场景。</p>
        </div>
      </div>
      <div className="data-tools household-actions">
        {(['lights-off', 'plugs-off', 'climate-off', 'away'] as const).map((action) => (
          <button
            key={action}
            className="button secondary small"
            disabled={busy || !snapshot.devices.some((device) => device.online)}
            onClick={() => onHomeAction(action)}
          >
            {HOME_ACTIONS[action]}
          </button>
        ))}
      </div>
      {snapshot.scenesError && (
        <p className="scene-sync-warning" role="status">
          {snapshot.scenesError}
        </p>
      )}
      {!!snapshot.scenes.length && (
        <div className="scene-tray-toolbar">
          <button
            className="button secondary small"
            disabled={busy}
            onClick={() => {
              setSceneQuery('');
              setSortingScenes(!sortingScenes);
            }}
          >
            {sortingScenes ? '完成排序' : '手动排序'}
          </button>
          <span>选择要在托盘快捷面板显示的场景</span>
          <div>
            <button className="text-button" disabled={busy} onClick={() => onTrayScenes(undefined)}>
              显示全部场景
            </button>
            <button className="text-button" disabled={busy} onClick={() => onTrayScenes([])}>
              全部隐藏
            </button>
          </div>
        </div>
      )}
      {!!snapshot.scenes.length && (
        <label className="scene-search">
          <Search size={16} />
          <input
            aria-label="搜索场景"
            disabled={sortingScenes}
            placeholder="搜索场景名称"
            value={sceneQuery}
            onChange={(event) => setSceneQuery(event.target.value)}
          />
          <span>
            {shown.length} / {snapshot.scenes.length}
          </span>
        </label>
      )}
      {!!snapshot.scenes.length && !shown.length && (
        <p className="data-footnote">没有匹配的场景，试试其他名称。</p>
      )}
      <div className="scenes-grid">
        {shown.map((scene, i) => (
          <article key={scene.id} className={`scene-card scene-${i % 4}`}>
            {sortingScenes && (
              <OrderButtons
                name={scene.name}
                index={i}
                count={shown.length}
                disabled={busy}
                onMove={(offset) => {
                  const ids = scenes.map((item) => item.id);
                  const index = ids.indexOf(scene.id);
                  [ids[index], ids[index + offset]] = [ids[index + offset], ids[index]];
                  void saveDailyTasks({
                    ...snapshot.settings,
                    sceneOrders: { ...snapshot.settings.sceneOrders, [orderScope(snapshot)]: ids },
                  });
                }}
              />
            )}
            <div className="scene-card-top">
              <span className="scene-icon">
                {i % 3 === 0 ? <HomeIcon /> : i % 3 === 1 ? <Sun /> : <Layers />}
              </span>
              <button
                className="scene-tray-toggle"
                type="button"
                role="switch"
                aria-label={`${scene.name}在托盘快捷面板显示`}
                aria-checked={selected.includes(scene.id)}
                disabled={busy}
                onClick={() =>
                  onTrayScenes(
                    selected.includes(scene.id)
                      ? selected.filter((id) => id !== scene.id)
                      : [...selected, scene.id],
                  )
                }
              >
                <span>在托盘显示</span>
                <i aria-hidden="true">
                  <b />
                </i>
              </button>
            </div>
            <button
              className="scene-card-execute"
              type="button"
              aria-label={`执行场景 ${scene.name}`}
              disabled={busy || sortingScenes}
              onClick={() => onScene(scene)}
            >
              <h3 title={scene.name}>{scene.name}</h3>
              <span>
                点击执行
                <ArrowUpRight size={17} />
              </span>
            </button>
          </article>
        ))}
      </div>
      {!snapshot.scenes.length && !snapshot.scenesError && (
        <section className="panel">
          <Empty
            icon={Layers}
            title="还没有手动场景"
            body="在米家 App 中创建手动场景，然后刷新同步。"
          />
        </section>
      )}
      <DailyTasksPanel
        key={orderScope(snapshot)}
        snapshot={snapshot}
        busy={busy}
        save={saveDailyTasks}
      />
      <AutomationSettings
        key={`windows:${orderScope(snapshot)}`}
        snapshot={snapshot}
        busy={busy}
        save={saveDailyTasks}
      />
    </>
  ) : (
    <section className="panel">{disconnected}</section>
  );
}

export function MessagesPage({
  snapshot,
  cloudMessages,
  unreadCount,
  onMarkAllRead,
}: Pick<PageContext, 'snapshot' | 'cloudMessages' | 'unreadCount' | 'onMarkAllRead'>) {
  return (
    <>
      <div className="message-toolbar">
        <span>{unreadCount} 条未读</span>
        <button className="button secondary small" disabled={!unreadCount} onClick={onMarkAllRead}>
          全部已读
        </button>
      </div>
      <CloudMessages
        homeName={snapshot.homes.find((home) => home.id === snapshot.homeId)?.name ?? '当前家庭'}
        messages={cloudMessages.messages}
        busy={cloudMessages.messageBusy}
        error={cloudMessages.messageError}
        onRefresh={cloudMessages.reloadMessages}
        devices={snapshot.devices}
      />
      <section className="panel">
        <SectionHeading
          title="应用消息"
          subtitle={`${snapshot.notices.length} 条记录 · ${snapshot.notices.filter((n) => !n.read).length} 条未读`}
        />
        {snapshot.notices.length ? (
          <div className="message-list">
            {snapshot.notices.map((n) => (
              <article key={n.id} className={`message-row ${n.level}`}>
                <span className="notice-icon">
                  <Bell size={21} />
                </span>
                <div>
                  <h3>{n.title}</h3>
                  <p>{n.body}</p>
                  <small>{new Date(n.at).toLocaleString('zh-CN')}</small>
                </div>
                <span className="message-level">
                  {n.level === 'warning' ? '提醒' : n.level === 'error' ? '异常' : '消息'}
                </span>
                {!n.read && <span className="unread-dot" aria-label="未读" />}
              </article>
            ))}
          </div>
        ) : (
          <Empty
            icon={Bell}
            title="目前没有消息"
            body="有新的设备提醒或连接消息时，会显示在这里。"
          />
        )}
      </section>
    </>
  );
}
