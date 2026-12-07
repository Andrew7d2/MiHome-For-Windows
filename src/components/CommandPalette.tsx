import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import type { Device, PropertyView, Scene, Snapshot } from '../../shared/types';
import { isOn, powerProperty, quickPowerValue } from '../lib/device';

export function CommandPalette({
  snapshot,
  busy,
  onDevice,
  onRoom,
  onScene,
  onWrite,
}: {
  snapshot: Snapshot;
  busy: boolean;
  onDevice: (device: Device) => Promise<void>;
  onRoom: (room: string) => void;
  onScene: (scene: Scene) => void;
  onWrite: (d: Device, p: PropertyView, value: unknown) => Promise<boolean>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const show = () => {
    setQuery('');
    dialog.current?.showModal();
    setOpen(true);
    input.current?.focus();
  };
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        dialog.current?.open ? dialog.current.close() : show();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const sourceDevices = snapshot.devices;
  const sourceScenes = snapshot.scenes;
  const { devices, rooms, scenes } = useMemo(() => {
    if (!open) return { devices: [], rooms: [], scenes: [] };
    const search = query.trim().toLocaleLowerCase();
    const match = (text: string) => text.toLocaleLowerCase().includes(search);
    return {
      devices: sourceDevices.filter((d) => match(`${d.name} ${d.roomName}`)).slice(0, 30),
      rooms: [...new Set(sourceDevices.map((d) => d.roomName))].filter(match).slice(0, 15),
      scenes: sourceScenes.filter((s) => match(s.name)).slice(0, 15),
    };
  }, [open, query, sourceDevices, sourceScenes]);
  const close = (work: () => void) => {
    dialog.current?.close();
    work();
  };
  return (
    <>
      <button className="command-launcher" onClick={show} aria-label="快速命令 Ctrl+K">
        <Search size={15} />
        <span>搜索设备、房间和场景</span>
        <kbd>Ctrl K</kbd>
      </button>
      <dialog
        ref={dialog}
        className="command-dialog"
        aria-label="快速命令"
        onClose={() => setOpen(false)}
        onClick={(e) => {
          if (e.target === dialog.current) dialog.current.close();
        }}
      >
        <div className="command-search">
          <Search size={20} />
          <input
            ref={input}
            aria-label="搜索设备、房间、场景"
            placeholder="搜索设备、房间、场景…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button
            className="icon-button"
            aria-label="关闭快速命令"
            onClick={() => dialog.current?.close()}
          >
            <X size={18} />
          </button>
        </div>
        <div className="command-results">
          {!!devices.length && <h3>设备</h3>}
          {devices.map((device) => {
            const p = powerProperty(device),
              value = p ? quickPowerValue(p) : undefined;
            return (
              <div className="command-row" key={device.did}>
                <button disabled={busy} onClick={() => close(() => void onDevice(device))}>
                  <b>{device.name}</b>
                  <small>{device.roomName}</small>
                </button>
                {p && value !== undefined && device.online && (
                  <button
                    className="button secondary small"
                    disabled={busy}
                    onClick={() => close(() => void onWrite(device, p, value))}
                  >
                    {isOn(device) ? '关闭' : '开启'}
                  </button>
                )}
              </div>
            );
          })}
          {!!rooms.length && <h3>房间</h3>}
          {rooms.map((room) => (
            <button
              className="command-result"
              key={room}
              disabled={busy}
              onClick={() => close(() => onRoom(room))}
            >
              {room}
            </button>
          ))}
          {!!scenes.length && <h3>场景</h3>}
          {scenes.map((scene) => (
            <button
              className="command-result"
              key={scene.id}
              disabled={busy}
              onClick={() => close(() => onScene(scene))}
            >
              {scene.name}
              <small>执行场景 ↗</small>
            </button>
          ))}
          {!devices.length && !rooms.length && !scenes.length && <p>没有匹配结果</p>}
        </div>
      </dialog>
    </>
  );
}
