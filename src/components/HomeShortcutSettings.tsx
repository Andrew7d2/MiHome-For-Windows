import { Plus, Trash2 } from 'lucide-react';
import type { Settings, Snapshot } from '../../shared/types';
import {
  homeShortcutEntries,
  HOME_ACTIONS,
  type HomeAction,
  MAX_HOME_SHORTCUTS,
  type HomeActionShortcut,
} from '../../shared/home-actions';
import { orderScope } from '../../shared/device-ui';
import { Select } from './Select';

export function HomeShortcutSettings({
  snapshot,
  value,
  disabled,
  onChange,
}: {
  snapshot: Snapshot;
  value: Settings['homeActionShortcuts'];
  disabled: boolean;
  onChange: (value: NonNullable<Settings['homeActionShortcuts']>) => void;
}) {
  if (!snapshot.homeId) return null;
  const scope = orderScope(snapshot);
  const entries =
    value?.[scope] === undefined
      ? [{ action: 'lights-off' as const, shortcut: '' }]
      : homeShortcutEntries(value[scope]);
  const replace = (next: HomeActionShortcut[]) => onChange({ ...value, [scope]: next });
  const update = (index: number, patch: Partial<HomeActionShortcut>) =>
    replace(entries.map((entry, i) => (i === index ? { ...entry, ...patch } : entry)));
  return (
    <section className="home-shortcut-settings" aria-label="当前家庭快捷动作">
      <div className="settings-section-heading">
        <h3>当前家庭快捷动作</h3>
        <button
          type="button"
          className="button secondary small"
          disabled={disabled || entries.length >= MAX_HOME_SHORTCUTS}
          onClick={() => replace([...entries, { action: 'lights-off', shortcut: '' }])}
        >
          <Plus size={15} />
          添加快捷动作
        </button>
      </div>
      <p className="settings-section-hint">
        按快捷键直接执行选定动作，仅作用于当前账号和家庭；快捷键留空可关闭该项。离开家会关闭灯具、空调、风扇和普通插座，计量插座不参与。
      </p>
      {!entries.length && (
        <p className="settings-section-hint">暂未配置快捷动作，点击上方按钮添加。</p>
      )}
      {entries.map((entry, index) => (
        <div className="home-shortcut-row" key={index}>
          <div className="home-shortcut-action">
            <label htmlFor={`home-action-${index}`}>快捷动作 {index + 1}</label>
            <Select
              id={`home-action-${index}`}
              label={`快捷动作 ${index + 1}`}
              disabled={disabled}
              value={entry.action === 'scene' ? `scene:${entry.sceneId}` : entry.action}
              onChange={(v) =>
                update(index, {
                  action: v.startsWith('scene:') ? 'scene' : (v as HomeAction),
                  sceneId: v.startsWith('scene:') ? v.slice(6) : undefined,
                })
              }
              options={[
                ...Object.entries(HOME_ACTIONS)
                  .filter(([value]) => value !== 'scene')
                  .map(([value, label]) => ({ value, label })),
                ...snapshot.scenes.map((scene) => ({
                  value: `scene:${scene.id}`,
                  label: `场景 · ${scene.name}`,
                })),
              ]}
            />
          </div>
          <div className="home-shortcut-key">
            <label htmlFor={`home-shortcut-${index}`}>动作快捷键 {index + 1}</label>
            <input
              id={`home-shortcut-${index}`}
              value={entry.shortcut}
              disabled={disabled}
              placeholder="例如 Ctrl+Alt+L"
              onChange={(e) => update(index, { shortcut: e.target.value })}
            />
          </div>
          <button
            type="button"
            className="icon-button shortcut-remove"
            disabled={disabled}
            aria-label={`删除快捷动作 ${index + 1}`}
            onClick={() => replace(entries.filter((_, i) => i !== index))}
          >
            <Trash2 size={16} />
          </button>
        </div>
      ))}
    </section>
  );
}
