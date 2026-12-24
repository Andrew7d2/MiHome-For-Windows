import { useState } from 'react';
import {
  automationActions,
  automationProperty,
  validateTaskRepeat,
  validateWindowsRules,
  type AutomationAction,
  type TaskRepeat,
  type WindowsRule,
  type WindowsTrigger,
} from '../../shared/automation';
import { MAX_DAILY_TASKS, type ScheduledTask } from '../../shared/daily-tasks';
import { HOME_ACTIONS } from '../../shared/home-actions';
import type { PropertyView, Settings, Snapshot } from '../../shared/types';
import { PropertyEditor } from './PropertyEditor';

const triggerNames: Record<WindowsTrigger['kind'], string> = {
  login: 'Windows 登录（需启用开机启动）',
  lock: '锁屏',
  unlock: '解锁',
  resume: '睡眠或休眠恢复',
  idle: '系统闲置',
  'process-start': '应用或游戏启动',
  'process-exit': '应用或游戏退出',
};
const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
type Entry = WindowsRule | Extract<ScheduledTask, { action: 'operations' }>;
type ActionChoice = { action: AutomationAction; label: string; property?: PropertyView };

function actionChoices(snapshot: Snapshot): ActionChoice[] {
  return [
    ...snapshot.scenes.map((scene): ActionChoice => ({
      action: { kind: 'scene', sceneId: scene.id },
      label: `场景 · ${scene.name}`,
    })),
    ...(['lights-off', 'plugs-off', 'climate-off', 'away'] as const).map(
      (action): ActionChoice => ({
        action: { kind: 'home', action },
        label: HOME_ACTIONS[action],
      }),
    ),
    ...snapshot.devices
      .filter((device) => device.homeId === snapshot.homeId && device.specLoaded)
      .flatMap((device): ActionChoice[] => [
        ...device.properties
          .filter((p) => automationProperty(device, p))
          .map((p): ActionChoice => ({
            action: {
              kind: 'property',
              did: device.did,
              model: device.model,
              siid: p.siid,
              piid: p.piid,
              value: p.format === 'bool' ? true : (p.values?.[0]?.value ?? p.range![0]),
            },
            label: `${device.name} · ${p.description}`,
            property: p,
          })),
        ...automationActions(device).map((a): ActionChoice => ({
          action: {
            kind: 'action',
            did: device.did,
            model: device.model,
            siid: a.siid,
            aiid: a.aiid,
          },
          label: `${device.name} · ${a.description}`,
        })),
      ]),
  ];
}
const identity = (action: AutomationAction) =>
  JSON.stringify(action.kind === 'property' ? { ...action, value: undefined } : action);

export function AutomationSettings({
  snapshot,
  busy,
  save,
  clock = false,
}: {
  snapshot: Snapshot;
  busy: boolean;
  save: (settings: Settings) => Promise<void>;
  clock?: boolean;
}) {
  const [draft, setDraft] = useState<Entry>();
  const [choice, setChoice] = useState('0');
  const [error, setError] = useState('');
  const accountId = snapshot.account?.id;
  const homeId = snapshot.homeId;
  if (snapshot.mode !== 'live' || !accountId || !homeId) return null;
  const settings = snapshot.settings;
  const all = clock
    ? (settings.dailyTasks ?? []).filter((r) => r.action === 'operations')
    : (settings.windowsRules ?? []);
  const entries = all.filter((r) => r.accountId === accountId && r.homeId === homeId);
  const choices = draft ? actionChoices(snapshot) : [];
  const persist = async (id: string, entry?: Entry) => {
    setError('');
    try {
      if (clock) {
        const next = (settings.dailyTasks ?? []).filter(
          (r) => r.id !== id || r.accountId !== accountId,
        );
        if (entry && 'time' in entry) next.push(entry);
        await save({ ...settings, dailyTasks: next });
      } else {
        const next = (settings.windowsRules ?? []).filter(
          (r) => r.id !== id || r.accountId !== accountId,
        );
        if (entry && 'trigger' in entry) next.push(entry);
        await save({ ...settings, windowsRules: validateWindowsRules(next) });
      }
      setDraft(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存失败');
    }
  };
  const create = () => {
    const base = {
      id: crypto.randomUUID(),
      accountId,
      homeId,
      name: '',
      enabled: true,
      actions: [],
    };
    setError('');
    setDraft(
      clock
        ? { ...base, action: 'operations', time: '08:00', createdAt: Date.now(), repeat: 'daily' }
        : { ...base, trigger: { kind: 'lock' }, cooldown: 60 },
    );
  };
  const common = (patch: Partial<Pick<Entry, 'name' | 'actions'>>) => {
    if (draft) setDraft({ ...draft, ...patch });
  };
  const saveDraft = () => {
    if (!draft) return;
    if (!draft.name?.trim() || !draft.actions.length) {
      setError('请填写名称并添加至少一个动作。');
      return;
    }
    if ('time' in draft) {
      try {
        validateTaskRepeat(draft.repeat ?? 'daily');
        if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(draft.time))
          throw new Error('请输入有效的执行时间。');
      } catch (cause) {
        setError((cause as Error).message);
        return;
      }
    }
    void persist(draft.id, draft);
  };
  return (
    <section
      className={clock ? 'daily-tasks-settings' : 'panel daily-tasks-panel'}
      aria-label={clock ? '扩展定时任务' : 'Windows 本地自动化'}
    >
      {!clock && <h3>Windows 本地自动化</h3>}
      {!clock && (
        <label className="automation-enabled-row">
          <input
            type="checkbox"
            checked={settings.windowsAutomationEnabled === true}
            disabled={busy}
            onChange={(event) =>
              void save({ ...settings, windowsAutomationEnabled: event.target.checked })
            }
          />
          <span>启用 Windows 本地自动化</span>
        </label>
      )}
      {!clock && (
        <p className="settings-section-hint">
          规则在应用运行且对应家庭已连接时生效。进程按完整 .exe 文件名匹配。
        </p>
      )}
      {entries.map((entry) => (
        <div className="settings-field" key={entry.id}>
          <span>
            <strong>{entry.name}</strong> ·{' '}
            {'time' in entry ? entry.time : triggerNames[entry.trigger.kind]} ·{' '}
            {entry.actions.length} 个动作
          </span>
          <label>
            <input
              type="checkbox"
              checked={entry.enabled}
              disabled={busy || !!draft}
              onChange={(event) =>
                void persist(entry.id, { ...entry, enabled: event.target.checked })
              }
            />{' '}
            启用
          </label>
          <button
            type="button"
            className="text-button"
            disabled={busy || !!draft}
            onClick={() => setDraft(entry)}
          >
            编辑
          </button>
          <button
            type="button"
            className="text-button"
            disabled={busy || !!draft}
            onClick={() => void persist(entry.id)}
          >
            删除
          </button>
        </div>
      ))}
      {!draft && (
        <button
          type="button"
          className="button secondary small"
          disabled={
            busy ||
            (clock ? (settings.dailyTasks?.length ?? 0) >= MAX_DAILY_TASKS : all.length >= 100)
          }
          onClick={create}
        >
          {clock ? '新增扩展定时任务' : '新增自动化'}
        </button>
      )}
      {draft && (
        <>
          <label className="settings-field">
            规则名称
            <input
              value={draft.name ?? ''}
              maxLength={100}
              onChange={(e) => common({ name: e.target.value })}
            />
          </label>
          {'time' in draft ? (
            <>
              <label className="settings-field">
                执行时间
                <input
                  type="time"
                  value={draft.time}
                  onChange={(e) => setDraft({ ...draft, time: e.target.value })}
                />
              </label>
              <RepeatFields
                value={draft.repeat ?? 'daily'}
                onChange={(repeat) => setDraft({ ...draft, repeat })}
              />
            </>
          ) : (
            <>
              <label className="settings-field">
                触发条件
                <select
                  value={draft.trigger.kind}
                  onChange={(e) => {
                    const kind = e.target.value as WindowsTrigger['kind'];
                    const trigger: WindowsTrigger =
                      kind === 'idle'
                        ? { kind, seconds: 300 }
                        : kind === 'process-start' || kind === 'process-exit'
                          ? { kind, exe: '' }
                          : { kind };
                    setDraft({ ...draft, trigger });
                  }}
                >
                  {Object.entries(triggerNames).map(([id, label]) => (
                    <option value={id} key={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              {'exe' in draft.trigger && (
                <label className="settings-field">
                  可执行文件名
                  <input
                    placeholder="example.exe"
                    value={draft.trigger.exe}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        trigger: {
                          kind: draft.trigger.kind as 'process-start' | 'process-exit',
                          exe: e.target.value,
                        },
                      })
                    }
                  />
                </label>
              )}
              {draft.trigger.kind === 'idle' && (
                <label className="settings-field">
                  闲置秒数
                  <input
                    type="number"
                    min={30}
                    max={86400}
                    value={draft.trigger.seconds}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        trigger: { kind: 'idle', seconds: Number(e.target.value) },
                      })
                    }
                  />
                </label>
              )}
              <label className="settings-field">
                冷却秒数
                <input
                  type="number"
                  min={30}
                  max={86400}
                  value={draft.cooldown}
                  onChange={(e) => setDraft({ ...draft, cooldown: Number(e.target.value) })}
                />
              </label>
            </>
          )}
          {draft.actions.map((action, index) => {
            const selected = choices.find((item) => identity(action) === identity(item.action));
            return (
              <div className="settings-field" key={`${index}:${identity(action)}`}>
                <span>{selected?.label ?? '动作目标暂不可用'}</span>
                {action.kind === 'property' && selected?.property && (
                  <PropertyEditor
                    property={{ ...selected.property, value: action.value, status: 'ok' }}
                    disabled={busy}
                    onSave={async (value) => {
                      if (typeof value !== 'number' && typeof value !== 'boolean') return false;
                      common({
                        actions: draft.actions.map((item, i) =>
                          i === index ? { ...action, value } : item,
                        ),
                      });
                      return true;
                    }}
                  />
                )}
                <button
                  type="button"
                  className="text-button"
                  onClick={() => common({ actions: draft.actions.filter((_, i) => i !== index) })}
                >
                  移除动作
                </button>
              </div>
            );
          })}
          <label className="settings-field">
            执行动作
            <select value={choice} onChange={(e) => setChoice(e.target.value)}>
              {choices.map((item, i) => (
                <option value={i} key={identity(item.action)}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="button secondary small"
            disabled={!choices[Number(choice)] || draft.actions.length >= 12}
            onClick={() => common({ actions: [...draft.actions, choices[Number(choice)].action] })}
          >
            添加动作
          </button>
          <button
            type="button"
            className="button primary small"
            disabled={busy}
            onClick={saveDraft}
          >
            保存规则
          </button>
          <button
            type="button"
            className="button secondary small"
            onClick={() => {
              setDraft(undefined);
              setError('');
            }}
          >
            取消编辑
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export function RepeatFields({
  value,
  onChange,
}: {
  value: TaskRepeat;
  onChange: (value: TaskRepeat) => void;
}) {
  const kind = typeof value === 'string' ? value : 'date' in value ? 'date' : 'days';
  return (
    <>
      <label className="settings-field">
        重复方式
        <select
          value={kind}
          onChange={(e) => {
            const next = e.target.value;
            onChange(
              next === 'date'
                ? { date: '' }
                : next === 'days'
                  ? { days: [1] }
                  : (next as TaskRepeat),
            );
          }}
        >
          <option value="daily">每日</option>
          <option value="weekdays">工作日</option>
          <option value="weekends">周末</option>
          <option value="days">指定星期</option>
          <option value="date">指定日期单次</option>
        </select>
      </label>
      {typeof value !== 'string' &&
        ('date' in value ? (
          <label className="settings-field">
            日期
            <input
              type="date"
              value={value.date}
              onChange={(e) => onChange({ date: e.target.value })}
            />
          </label>
        ) : (
          <div className="settings-field">
            {weekdays.map((day, i) => (
              <label key={day}>
                <input
                  type="checkbox"
                  checked={value.days.includes(i)}
                  onChange={() =>
                    onChange({
                      days: value.days.includes(i)
                        ? value.days.filter((n) => n !== i)
                        : [...value.days, i],
                    })
                  }
                />
                周{day}
              </label>
            ))}
          </div>
        ))}
    </>
  );
}
