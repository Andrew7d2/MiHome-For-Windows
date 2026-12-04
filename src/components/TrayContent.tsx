import { ArrowUpRight, Camera, Columns2, Layers, List, Star, WifiOff } from 'lucide-react';
import { useState, type ReactNode, type ComponentProps } from 'react';
import type { Device, Scene } from '../../shared/types';
import { bridge } from '../bridge';
import { Empty, SectionHeading } from './ui';
import { SpeakerControls } from './SpeakerControls';
import { PropertyEditor } from './PropertyEditor';
import type { DeviceControls } from './DeviceControls';
import type { TraySpeakerSelection } from '../../shared/tray-speaker';
import { moveBefore, ordered } from '../../shared/device-ui';
import { trayFavoritesOrder } from '../../shared/tray-favorites';
import { OrderButtons } from './OrderButtons';

export function TrayContent({
  connected,
  speakerSelection,
  busy,
  onWrite,
  onAction,
  onVoice,
  onOpenMusic,
  favorites,
  favoriteOrder,
  onFavoriteOrder,
  columns = 2,
  onColumns,
  scenes,
  scenesError,
  sceneIds,
  cards,
  loginCTA,
  runScene,
  cameras = [],
  onOpenCamera,
}: Pick<ComponentProps<typeof DeviceControls>, 'busy' | 'onWrite' | 'onAction' | 'onVoice'> & {
  onOpenMusic: (device: Device) => void;
  connected: boolean;
  speakerSelection: TraySpeakerSelection;
  favorites: Device[];
  favoriteOrder: string[];
  onFavoriteOrder?: (ids: string[]) => void;
  columns?: 1 | 2;
  onColumns?: (columns: 1 | 2) => void;
  scenes: Scene[];
  scenesError?: string;
  sceneIds?: string[];
  cards: (d: Device) => ReactNode;
  loginCTA: ReactNode;
  runScene: (s: Scene) => void;
  cameras?: Device[];
  onOpenCamera?: (device: Device) => void;
}) {
  const [sorting, setSorting] = useState(false);
  const [dragged, setDragged] = useState('');
  const visibleScenes =
    sceneIds === undefined ? scenes : scenes.filter((scene) => sceneIds.includes(scene.id));
  const shortcuts = ordered(favorites, favoriteOrder, (device) => device.did).map((device) => ({
    key: `device:${device.did}`,
    device,
  }));
  const keys = shortcuts.map((shortcut) => shortcut.key);
  const saveShortcutOrder = (next: string[]) => {
    if (!busy)
      onFavoriteOrder?.(
        trayFavoritesOrder(
          favoriteOrder,
          next.map((key) => key.slice('device:'.length)),
        ),
      );
  };
  const renderShortcut = (shortcut: { device: Device }) => cards(shortcut.device);
  const { speaker, target } = speakerSelection;
  const volume = speaker?.properties.find((p) => p.name === 'volume' && p.access.includes('write'));
  return connected ? (
    <>
      {(speaker || target) && (
        <section className="panel tray-speakers" aria-label="小爱音箱快捷控制">
          <SectionHeading title="小爱音箱控制" />
          {target && !speaker && (
            <p className="tray-speaker-status" role="status">
              已选音箱不在当前家庭或暂未同步，请到设置中选择控制音箱。
            </p>
          )}
          {speaker && !speaker.online && (
            <p className="tray-speaker-status" role="status">
              已选音箱离线，暂不能控制。
            </p>
          )}
          {speaker && (
            <SpeakerControls
              key={speaker.did}
              device={speaker}
              disabled={busy || !speaker.online}
              onAction={onAction}
              onVoice={onVoice}
              onOpenMusic={busy || !speaker.online ? undefined : onOpenMusic}
              compact
              voice={false}
            >
              {volume && (
                <div className="tray-speaker-volume">
                  <label>音量</label>
                  <PropertyEditor
                    property={volume}
                    disabled={busy || !speaker.online}
                    onSave={(value) => onWrite(speaker, volume, value)}
                  />
                </div>
              )}
            </SpeakerControls>
          )}
        </section>
      )}
      {!!cameras.length && (
        <section className="panel tray-scenes" aria-label="托盘摄像头">
          <SectionHeading title="摄像头" />
          <div className="tray-scene-list">
            {cameras.map((device) => (
              <button
                key={device.did}
                disabled={busy || !device.online}
                onClick={() => onOpenCamera?.(device)}
              >
                <Camera size={17} />
                <span>
                  {device.name}
                  {device.online ? '' : ' · 离线'}
                </span>
                <ArrowUpRight size={14} />
              </button>
            ))}
          </div>
        </section>
      )}
      <section className="panel tray-scenes">
        <SectionHeading title="手动场景" />
        {scenesError && (
          <p className="scene-sync-warning" role="status">
            {scenesError}
          </p>
        )}
        {visibleScenes.length ? (
          <div className="tray-scene-list">
            {visibleScenes.map((scene) => (
              <button key={scene.id} disabled={busy} onClick={() => runScene(scene)}>
                <Layers size={17} />
                <span>{scene.name}</span>
                <ArrowUpRight size={14} />
              </button>
            ))}
          </div>
        ) : (
          <p className="drawer-empty-text">
            暂无显示的手动场景，可在主窗口智能页打开「在托盘显示」。
          </p>
        )}
      </section>
      <section className="panel tray-shortcuts tray-favorites">
        <SectionHeading title="常用设备" subtitle="熟悉的操作，就在手边">
          <div className="tray-shortcut-tools">
            <div className="tray-column-switch" role="group" aria-label="常用设备布局">
              <button
                type="button"
                aria-label="单列布局"
                aria-pressed={columns === 1}
                disabled={busy}
                onClick={() => onColumns?.(1)}
                title="单列布局"
              >
                <List size={15} />
                <span>单列</span>
              </button>
              <button
                type="button"
                aria-label="双列布局"
                aria-pressed={columns === 2}
                disabled={busy}
                onClick={() => onColumns?.(2)}
                title="双列布局"
              >
                <Columns2 size={15} />
                <span>双列</span>
              </button>
            </div>
            {(shortcuts.length > 1 || sorting) && (
              <button
                className="order-toggle"
                disabled={busy}
                onClick={() => {
                  setSorting(!sorting);
                  setDragged('');
                }}
              >
                {sorting ? '完成排序' : '自定义排序'}
              </button>
            )}
          </div>
        </SectionHeading>
        {sorting && <p className="order-hint">拖动卡片或用上下箭头调整，顺序自动保存。</p>}
        {shortcuts.length ? (
          <div
            className={`favorite-grid tray-shortcut-grid ${sorting ? 'sorting' : ''}`}
            data-columns={columns}
          >
            {shortcuts.map((shortcut, index) =>
              sorting ? (
                <div
                  key={shortcut.key}
                  data-shortcut-key={shortcut.key}
                  className={`reorder-device ${dragged === shortcut.key ? 'dragging' : ''}`}
                  draggable={!busy}
                  onDragStart={(event) => {
                    setDragged(shortcut.key);
                    event.dataTransfer.setData('text/plain', shortcut.key);
                    event.dataTransfer.effectAllowed = 'move';
                  }}
                  onDragOver={(event) => {
                    if (dragged && !busy) event.preventDefault();
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    if (dragged && !busy)
                      saveShortcutOrder(moveBefore(keys, dragged, shortcut.key));
                    setDragged('');
                  }}
                  onDragEnd={() => setDragged('')}
                >
                  <OrderButtons
                    name={shortcut.device.name}
                    index={index}
                    count={shortcuts.length}
                    disabled={busy}
                    onMove={(offset) => {
                      const ids = [...keys];
                      [ids[index], ids[index + offset]] = [ids[index + offset], ids[index]];
                      saveShortcutOrder(ids);
                    }}
                  />
                  <div inert>{renderShortcut(shortcut)}</div>
                </div>
              ) : (
                <div className="tray-shortcut" key={shortcut.key} data-shortcut-key={shortcut.key}>
                  {renderShortcut(shortcut)}
                </div>
              ),
            )}
          </div>
        ) : (
          <Empty icon={Star} title="还没有常用设备" body="在主窗口设备页点亮星标，即可出现在这里。">
            <button className="button secondary" onClick={() => bridge.showMain()}>
              打开主窗口
              <ArrowUpRight size={14} />
            </button>
          </Empty>
        )}
      </section>
    </>
  ) : (
    <section className="panel">
      <Empty icon={WifiOff} title="连接你的家" body="扫码连接米家账号，或先体验演示。">
        {loginCTA}
      </Empty>
    </section>
  );
}
