import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Settings, Snapshot } from '../../shared/types';
import {
  MAX_DAILY_TASKS,
  scheduledPowerProperties,
  type DailyTask,
} from '../../shared/daily-tasks';
import { Select } from './Select';
import { AutomationSettings, RepeatFields } from './AutomationSettings';
import { validateTaskRepeat, type TaskRepeat } from '../../shared/automation';
import { orderScope } from '../../shared/device-ui';

function DailyTasksSettings({
  snapshot,
  value,
  disabled,
  onChange,
}: {
  enabled?: boolean;
  onEnabledChange?: (enabled: boolean) => void;
  snapshot: Snapshot;
  value: DailyTask[];
  disabled: boolean;
  onChange: (tasks: DailyTask[]) => void;
}) {
  const [target, setTarget] = useState('');
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<DailyTask | null>(null);
  const [time, setTime] = useState('');
  const [action, setAction] = useState<DailyTask['action']>('on');
  const [repeat, setRepeat] = useState<TaskRepeat>('daily');
  let validRepeat = true;
  try {
    validateTaskRepeat(repeat);
  } catch {
    validRepeat = false;
  }
  const account = snapshot.account?.id;
  const available = snapshot.mode === 'live' && !!account && !!snapshot.homeId;
  useEffect(() => {
    setCreating(false);
    setEditing(null);
    setTarget('');
    setTime('');
    setAction('on');
  }, [account, snapshot.homeId, snapshot.mode]);
  const choices = snapshot.devices
    .filter((device) => device.homeId === snapshot.homeId)
    .flatMap((device) =>
      scheduledPowerProperties(device).map((property) => ({
        device,
        property,
        key: JSON.stringify([device.did, property.siid, property.piid]),
      })),
    );
  const selected = target ? choices.find((choice) => choice.key === target) : choices[0];
  const tasks = value.filter(
    (task) => task.accountId === account && task.homeId === snapshot.homeId,
  );
  const update = (id: string, patch: Partial<DailyTask>) =>
    onChange(
      value.map((task) =>
        task.id === id && task.accountId === account && task.homeId === snapshot.homeId
          ? { ...task, ...patch }
          : task,
      ),
    );
  return (
    <section aria-label="每日任务" className="daily-tasks-settings">
      <div className="settings-field">
        <h3>每日任务</h3>
      </div>
      <p className="settings-section-hint">
        按本机时间每天执行。应用须保持运行且登录对应账号；关闭、休眠、离线或错过时间时只提醒，不补执行、不重试。编辑后点击「保存每日任务」生效。
      </p>
      {!available && <p role="status">连接真实家庭后可添加每日定时任务。</p>}
      {available && !creating && (
        <button
          type="button"
          className="button secondary small"
          disabled={disabled || value.length >= MAX_DAILY_TASKS}
          onClick={() => {
            setEditing(null);
            setTarget('');
            setTime('');
            setRepeat('daily');
            setCreating(true);
          }}
        >
          新增每日任务
        </button>
      )}
      {available && creating && (
        <div role="group" aria-label="新增每日任务">
          <h4>{editing ? '修改每日任务' : '新增每日任务'}</h4>
          <div className="settings-field">
            <label htmlFor="daily-task-device">定时设备</label>
            <Select
              id="daily-task-device"
              label="定时设备"
              value={selected?.key ?? ''}
              disabled={disabled || !choices.length}
              options={choices.map((choice) => ({
                value: choice.key,
                label: `${choice.device.name} · ${choice.property.description}${choice.device.online ? '' : ' · 离线'}`,
              }))}
              onChange={setTarget}
            />
          </div>
          <div className="settings-field">
            <label htmlFor="daily-task-time">每日执行时间</label>
            <input
              id="daily-task-time"
              type="text"
              inputMode="numeric"
              placeholder="08:30"
              maxLength={5}
              value={time}
              disabled={disabled}
              onChange={(event) => setTime(event.target.value)}
            />
          </div>
          <div className="settings-field">
            <label htmlFor="daily-task-action">定时动作</label>
            <Select
              id="daily-task-action"
              label="定时动作"
              value={action}
              disabled={disabled}
              options={[
                { value: 'on', label: '打开电源' },
                { value: 'off', label: '关闭电源' },
              ]}
              onChange={(value) => setAction(value as DailyTask['action'])}
            />
          </div>
          <RepeatFields value={repeat} onChange={setRepeat} />
          <button
            type="button"
            className="button secondary small"
            disabled={
              disabled ||
              !selected ||
              !validRepeat ||
              (!editing && value.length >= MAX_DAILY_TASKS) ||
              !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)
            }
            onClick={() => {
              if (!selected || !account) return;
              const next: DailyTask = {
                id: editing?.id ?? crypto.randomUUID(),
                accountId: account,
                homeId: snapshot.homeId,
                did: selected.device.did,
                model: selected.device.model,
                siid: selected.property.siid,
                piid: selected.property.piid,
                time,
                ...(repeat === 'daily' ? {} : { repeat }),
                action,
                enabled: editing?.enabled ?? true,
                createdAt: editing?.createdAt ?? Date.now(),
                deviceName: selected.device.name,
              };
              onChange(
                editing
                  ? value.map((task) =>
                      task.id === editing.id &&
                      task.accountId === account &&
                      task.homeId === snapshot.homeId
                        ? next
                        : task,
                    )
                  : [...value, next],
              );
              setEditing(null);
              setCreating(false);
              setTime('');
            }}
          >
            {editing ? '确认修改' : '添加每日任务'}
          </button>
          <button
            type="button"
            className="button secondary small"
            disabled={disabled}
            onClick={() => {
              setCreating(false);
              setTime('');
            }}
          >
            取消编辑
          </button>
          {!choices.length && <p role="status">当前家庭尚无可用的实际电源开关，请先同步设备。</p>}
        </div>
      )}
      <ul aria-label="当前家庭每日任务" style={{ listStyle: 'none', padding: 0 }}>
        {tasks.map((task) => (
          <li key={task.id} className="settings-field">
            <div>
              <strong>{task.deviceName ?? task.name ?? task.did}</strong>
              <p>
                {task.repeat && task.repeat !== 'daily'
                  ? typeof task.repeat === 'string'
                    ? task.repeat === 'weekdays'
                      ? '工作日'
                      : '周末'
                    : 'date' in task.repeat
                      ? task.repeat.date
                      : task.repeat.days.map((day) => `周${'日一二三四五六'[day]}`).join('、')
                  : '每天'}{' '}
                {task.time} · {task.action === 'on' ? '打开电源' : '关闭电源'}
              </p>
              {!snapshot.devices.some(
                (device) => device.did === task.did && device.model === task.model,
              ) && <p>设备暂未同步；执行前会重新核对授权。</p>}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <label>
                <input
                  type="checkbox"
                  checked={task.enabled}
                  disabled={disabled}
                  aria-label={`启用每日任务 ${task.deviceName ?? task.did} ${task.time}`}
                  onChange={(event) => update(task.id, { enabled: event.target.checked })}
                />{' '}
                启用
              </label>
              <button
                type="button"
                className="button secondary small"
                disabled={disabled || creating}
                onClick={() => {
                  setEditing(task);
                  setTarget(JSON.stringify([task.did, task.siid, task.piid]));
                  setTime(task.time);
                  setRepeat(task.repeat ?? 'daily');
                  setAction(task.action);
                  setCreating(true);
                }}
              >
                修改
              </button>
              <button
                type="button"
                className="button secondary small"
                disabled={disabled}
                aria-label={`删除每日任务 ${task.deviceName ?? task.did} ${task.time}`}
                onClick={() =>
                  onChange(
                    value.filter(
                      (current) =>
                        !(
                          current.id === task.id &&
                          current.accountId === account &&
                          current.homeId === snapshot.homeId
                        ),
                    ),
                  )
                }
              >
                删除
              </button>
            </div>
          </li>
        ))}
      </ul>
      {available && !tasks.length && (
        <p className="settings-section-hint">当前家庭尚无每日任务。</p>
      )}
    </section>
  );
}

export function DailyTasksPanel({
  snapshot,
  busy,
  save,
}: {
  snapshot: Snapshot;
  busy: boolean;
  save: (settings: Settings) => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState<DailyTask[] | null>(null);
  const locked = useRef(false);
  const latest = useRef(snapshot);
  useLayoutEffect(() => {
    latest.current = snapshot;
  }, [snapshot]);
  const saveTasks = async () => {
    if (locked.current || busy || (!draft && snapshot.settings.dailyTasksEnabled !== false)) return;
    locked.current = true;
    setSaving(true);
    setError('');
    try {
      await save({
        ...latest.current.settings,
        dailyTasks: draft
          ? [
              ...draft,
              ...(latest.current.settings.dailyTasks ?? []).filter(
                (task) => task.action === 'operations',
              ),
            ]
          : (latest.current.settings.dailyTasks ?? []),
        dailyTasksEnabled: true,
      });
      setDraft(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '每日任务保存失败，请重试');
    } finally {
      locked.current = false;
      setSaving(false);
    }
  };
  return (
    <section className="panel daily-tasks-panel">
      <DailyTasksSettings
        snapshot={snapshot}
        value={
          draft ??
          (snapshot.settings.dailyTasks ?? []).filter((task) => task.action !== 'operations')
        }
        disabled={busy || saving}
        onChange={setDraft}
      />
      {snapshot.settings.dailyTasksEnabled === false && (
        <p role="status">旧版总开关曾暂停任务，点击保存后按各任务的启用状态恢复。</p>
      )}
      {(draft || snapshot.settings.dailyTasksEnabled === false) && (
        <div className="daily-task-save">
          <span>有未保存的任务修改</span>
          <button
            className="button primary"
            disabled={busy || saving}
            onClick={() => void saveTasks()}
          >
            保存每日任务
          </button>
          <button
            className="button secondary"
            disabled={saving}
            onClick={() => {
              setDraft(null);
              setError('');
            }}
          >
            取消修改
          </button>
        </div>
      )}
      {saving && <p role="status">正在保存每日任务…</p>}
      {error && <p role="alert">{error}</p>}
      <AutomationSettings
        key={orderScope(snapshot)}
        clock
        snapshot={snapshot}
        busy={busy || saving}
        save={save}
      />
    </section>
  );
}
