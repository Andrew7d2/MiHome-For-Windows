import { DataTools } from './DataTools';
import { orderedNavigation } from '../lib/navigation';
import { Select } from './Select';
import { BrandIcon } from './BrandIcon';
import { Check, Download, ShieldCheck, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Settings, Snapshot } from '../../shared/types';
import { mergeSettingsDraft, settingFieldName, settingsEqual } from '../../shared/settings-draft';
import { orderScope } from '../../shared/device-ui';
import { APP_VERSION, RELEASE_REPOSITORY } from '../../shared/version';
import { bridge } from '../bridge';
import { SectionHeading } from './ui';
import { HomeShortcutSettings } from './HomeShortcutSettings';
import { validateHomeActionShortcuts } from '../../shared/home-actions';
import { TariffSettings } from './TariffSettings';
import { validateElectricityTariff } from '../../shared/tariff';
import { EnvironmentSourceSettings } from './EnvironmentSourceSettings';
import { OrderButtons } from './OrderButtons';
import { DEFAULT_PAGE_ORDER, normalizePageOrder } from '../../shared/page-order';
import { TraySpeakerSettings } from './TraySpeakerSettings';

export function SettingsPage({
  snapshot: s,
  busy,
  save,
  backup,
  restore,
  onDirtyChange,
  draftRevision,
}: {
  snapshot: Snapshot;
  busy: boolean;
  save: (s: Settings) => Promise<void>;
  login: () => void;
  logout: () => void;
  backup: () => void;
  restore: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  draftRevision?: number;
}) {
  const [draft, setDraft] = useState(s.settings);
  const settingsRoot = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [release, setRelease] =
    useState<Awaited<ReturnType<NonNullable<typeof bridge.releaseUpdate>>>>();
  useEffect(() => {
    let active = true;
    void bridge
      .releaseUpdate?.()
      .then((value) => {
        if (active) setRelease(value);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  const [base, setBase] = useState(s.settings);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const baseRef = useRef(base);
  baseRef.current = base;
  const [conflicts, setConflicts] = useState<string[]>([]);
  const [acknowledged, setAcknowledged] = useState(false);
  const [externalChange, setExternalChange] = useState(false);
  const [validation, setValidation] = useState('');
  const [pageSorting, setPageSorting] = useState(false);
  const dirty = !settingsEqual(draft, base);
  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  useEffect(() => {
    const localDirty = !settingsEqual(draftRef.current, baseRef.current);
    const merged = mergeSettingsDraft(baseRef.current, draftRef.current, s.settings);
    setBase(s.settings);
    setDraft(merged.settings);
    if (settingsEqual(merged.settings, s.settings)) {
      setConflicts([]);
      setAcknowledged(false);
      setExternalChange(false);
    } else if (localDirty) {
      setExternalChange(true);
      setConflicts((previous) => [...new Set([...previous, ...merged.conflicts])]);
      if (merged.conflicts.length) setAcknowledged(false);
    }
  }, [JSON.stringify(s.settings)]);
  useEffect(() => {
    setBase(s.settings);
    setDraft(s.settings);
    setConflicts([]);
    setAcknowledged(false);
    setExternalChange(false);
  }, [draftRevision]);
  const update = <K extends keyof Settings>(key: K, value: Settings[K]) =>
    setDraft({ ...draft, [key]: value });
  const pages = orderedNavigation(draft.pageOrder).filter((item) => item.id !== 'settings');
  const defaultPageOrder = settingsEqual(normalizePageOrder(draft.pageOrder), DEFAULT_PAGE_ORDER);
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const targets = terms.length
    ? [
        ...(settingsRoot.current?.querySelectorAll<HTMLElement>(
          'label[for], section h2, section h3',
        ) ?? []),
      ]
        .filter((item) => {
          const words = [item.textContent, item.getAttribute('data-keywords')]
            .join(' ')
            .toLowerCase();
          return terms.every((term) => words.includes(term));
        })
        .slice(0, 16)
    : [];
  return (
    <div ref={settingsRoot} className={`settings-page ${dirty ? 'settings-has-changes' : ''}`}>
      <div className="settings-field">
        <input
          type="search"
          aria-label="搜索设置"
          placeholder="搜索设置"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {!!terms.length && (
          <div aria-label="设置搜索结果">
            {targets.length ? (
              targets.map((target, index) => (
                <button
                  key={index}
                  type="button"
                  className="text-button"
                  onClick={() => {
                    target.scrollIntoView({ block: 'center' });
                    if (target instanceof HTMLLabelElement)
                      target.control?.focus({ preventScroll: true });
                  }}
                >
                  {target.textContent}
                </button>
              ))
            ) : (
              <span role="status">没有匹配的设置</span>
            )}
          </div>
        )}
      </div>
      {!!s.settingsWarnings?.length && (
        <div className="settings-recovered" role="status">
          <b>部分设置已恢复默认</b>
          <p>{s.settingsWarnings.join('；')}。其他设置已保留，保存后将使用修复后的配置。</p>
        </div>
      )}
      <section className="panel">
        <SectionHeading title="应用偏好" subtitle="设置保存在本机" />
        <form
          id="application-settings"
          onSubmit={(e) => {
            e.preventDefault();
            if (
              draft.refreshSeconds < 30 ||
              draft.refreshSeconds > 3600 ||
              !Number.isFinite(draft.refreshSeconds)
            ) {
              setValidation('刷新间隔应在 30 到 3600 秒之间');
              return;
            }
            if (draft.electricityPrice < 0 || !Number.isFinite(draft.electricityPrice)) {
              setValidation('电价应为不小于 0 的有效数字');
              return;
            }
            if (draft.zoom < 0.5 || draft.zoom > 2) {
              setValidation('界面缩放应在 50% 到 200% 之间');
              return;
            }
            try {
              if (draft.electricityTariff) validateElectricityTariff(draft.electricityTariff);
              validateHomeActionShortcuts(draft.homeActionShortcuts ?? {}, draft.trayShortcut);
            } catch (error) {
              setValidation((error as Error).message);
              return;
            }
            if (conflicts.length && !acknowledged) {
              setValidation('请先确认保留本窗口对冲突设置的修改，或取消修改以使用最新设置。');
              return;
            }
            setValidation('');
            const latest = mergeSettingsDraft(base, draft, s.settings);
            void save(latest.settings);
          }}
        >
          <div className="settings-field">
            <label htmlFor="check-updates-on-start" data-keywords="GitHub Release 版本 升级 SHA256">
              启动时自动检查更新
            </label>
            <Toggle
              id="check-updates-on-start"
              checked={draft.checkUpdatesOnStart === true}
              disabled={busy || !RELEASE_REPOSITORY}
              onChange={(checked) => update('checkUpdatesOnStart', checked)}
            />
            {!RELEASE_REPOSITORY && <small>等待配置公开发布仓库</small>}
          </div>
          {release && (
            <div className="settings-field">
              <strong>新版本 {release.version}</strong>
              {release.notes && <p style={{ whiteSpace: 'pre-wrap' }}>{release.notes}</p>}
              <button
                type="button"
                className="button secondary"
                onClick={() => void bridge.openReleaseUpdate?.()}
              >
                打开 GitHub 发布页
              </button>
            </div>
          )}
          <div className="settings-field">
            <div>
              <label htmlFor="refresh">自动刷新间隔</label>
              <p>读取设备当前状态的频率，单位为秒。</p>
            </div>
            <div className="unit-input">
              <input
                id="refresh"
                type="number"
                min="30"
                max="3600"
                step="1"
                value={draft.refreshSeconds}
                onChange={(e) => update('refreshSeconds', Number(e.target.value))}
              />
              <span>秒</span>
            </div>
          </div>
          <TariffSettings
            scope={orderScope(s)}
            price={draft.electricityPrice}
            value={draft.electricityTariff}
            disabled={busy}
            onPrice={(value) => update('electricityPrice', value)}
            onChange={(value) => update('electricityTariff', value)}
          />
          <div className="settings-field">
            <div>
              <label htmlFor="zoom">界面缩放</label>
              <p>调整界面文字和内容的大小。</p>
            </div>
            <Select
              id="zoom"
              label="界面缩放"
              value={String(draft.zoom)}
              onChange={(value) => update('zoom', Number(value))}
              options={[50, 75, 90, 100, 110, 125, 150, 175, 200].map((v) => ({
                value: String(v / 100),
                label: `${v}%`,
              }))}
            />
          </div>
          <div className="settings-field">
            <div>
              <label htmlFor="default-home">默认家庭</label>
              <p>应用打开时优先显示这个家庭。</p>
            </div>
            <Select
              id="default-home"
              label="默认家庭"
              value={draft.defaultHomeId}
              onChange={(value) => update('defaultHomeId', value)}
              options={[
                { value: '', label: '上次使用的家庭' },
                ...s.homes.map((h) => ({ value: h.id, label: h.name })),
              ]}
            />
          </div>
          <div className="settings-field">
            <div>
              <label htmlFor="camera-home-return">查看摄像头后切回原家庭</label>
              <p>从安防打开其他家庭的摄像头详情后，关闭详情时返回原家庭。</p>
            </div>
            <Toggle
              id="camera-home-return"
              checked={draft.returnHomeAfterCamera !== false}
              disabled={busy}
              onChange={(value) => update('returnHomeAfterCamera', value)}
            />
          </div>
          <div className="settings-field">
            <div>
              <label htmlFor="theme">界面主题</label>
              <p>主窗口、托盘与设备详情同步切换。</p>
            </div>
            <Select
              id="theme"
              label="界面主题"
              value={draft.theme ?? 'system'}
              disabled={busy}
              onChange={(value) => update('theme', value as Settings['theme'])}
              options={[
                { value: 'system', label: '跟随系统' },
                { value: 'light', label: '浅色' },
                { value: 'dark', label: '深色' },
              ]}
            />
          </div>
          <div className="settings-field">
            <div>
              <label htmlFor="system-notifications">系统通知</label>
              <p>提醒洗衣完成、确认离线与新设备消息。应用需保持运行；可在系统中关闭通知。</p>
            </div>
            <Toggle
              id="system-notifications"
              checked={draft.systemNotifications !== false}
              onChange={(value) => update('systemNotifications', value)}
            />
          </div>
          <div className="settings-field">
            <div>
              <label htmlFor="maintenance-enabled">耗材与电池提醒</label>
              <p>
                开启后，电量或耗材剩余比例达到下方阈值时发送系统通知。需同时开启系统通知，并保持应用运行。
              </p>
            </div>
            <Toggle
              id="maintenance-enabled"
              checked={draft.maintenanceAlerts?.enabled !== false}
              onChange={(enabled) =>
                update('maintenanceAlerts', {
                  battery: 20,
                  consumable: 10,
                  ...draft.maintenanceAlerts,
                  enabled,
                })
              }
            />
          </div>
          {(['battery', 'consumable'] as const).map((key) => (
            <div className="settings-field" key={key}>
              <div>
                <label htmlFor={`threshold-${key}`}>
                  {key === 'battery' ? '低电量提醒阈值' : '耗材剩余提醒阈值'}
                </label>
                <p id={`threshold-${key}-hint`}>
                  {key === 'battery'
                    ? '设备电池剩余电量小于或等于此比例时提醒，例如 20% 表示剩余电量不超过 20% 时提醒。'
                    : '滤芯、滚刷等耗材的剩余寿命小于或等于此比例时提醒，例如 10% 表示剩余寿命不超过 10% 时提醒。'}
                </p>
              </div>
              <div className="unit-input">
                <input
                  id={`threshold-${key}`}
                  aria-describedby={`threshold-${key}-hint`}
                  type="number"
                  step="1"
                  required
                  disabled={busy}
                  min="1"
                  max="100"
                  value={draft.maintenanceAlerts?.[key] ?? (key === 'battery' ? 20 : 10)}
                  onChange={(e) =>
                    update('maintenanceAlerts', {
                      enabled: true,
                      battery: 20,
                      consumable: 10,
                      ...draft.maintenanceAlerts,
                      [key]: Number(e.target.value),
                    })
                  }
                />
                <span>%</span>
              </div>
            </div>
          ))}
          <div className="settings-field">
            <div>
              <label htmlFor="tray-columns">托盘快捷卡片布局</label>
              <p>调整常用设备卡片的列数，也可在托盘面板中切换。</p>
            </div>
            <Select
              id="tray-columns"
              label="托盘快捷卡片布局"
              value={String(draft.trayColumns ?? 2)}
              disabled={busy}
              onChange={(value) => update('trayColumns', Number(value) as 1 | 2)}
              options={[
                { value: '1', label: '单列' },
                { value: '2', label: '双列' },
              ]}
            />
          </div>
          <div className="settings-field">
            <div>
              <label htmlFor="autostart">开机启动</label>
              <p>登录 Windows 后自动启动应用。</p>
            </div>
            <Toggle
              id="autostart"
              checked={draft.autoStart}
              onChange={(v) => update('autoStart', v)}
            />
          </div>
          <div className="settings-field">
            <div>
              <label htmlFor="silent-start">静默启动</label>
              <p>下次启动时仅显示托盘图标，可从托盘打开主窗口。</p>
            </div>
            <Toggle
              id="silent-start"
              checked={draft.silentStart}
              onChange={(v) => update('silentStart', v)}
            />
          </div>
          <div className="settings-field">
            <div>
              <label htmlFor="tray">关闭窗口时保留在托盘</label>
              <p>从系统托盘重新打开；可在托盘菜单退出。</p>
            </div>
            <Toggle
              id="tray"
              checked={draft.closeToTray}
              onChange={(v) => update('closeToTray', v)}
            />
          </div>
          <div className="settings-field">
            <div>
              <label htmlFor="shortcut">托盘快捷键</label>
              <p>显示或隐藏应用窗口。留空可关闭快捷键。</p>
            </div>
            <input
              id="shortcut"
              value={draft.trayShortcut}
              placeholder="Ctrl+Shift+M"
              onChange={(e) => update('trayShortcut', e.target.value)}
            />
          </div>
          <HomeShortcutSettings
            snapshot={s}
            value={draft.homeActionShortcuts}
            disabled={busy}
            onChange={(value) => update('homeActionShortcuts', value)}
          />
          <TraySpeakerSettings
            snapshot={s}
            value={draft.traySpeakerTargets ?? {}}
            disabled={busy}
            onChange={(value) => update('traySpeakerTargets', value)}
          />
          {externalChange && (
            <p className="settings-external" role="status">
              其他窗口已更新设置。你的未保存修改已保留，保存时会合并其他窗口的独立修改。
            </p>
          )}
          {!!conflicts.length && (
            <label className="settings-conflict">
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(event) => setAcknowledged(event.target.checked)}
              />
              <span>
                保留本窗口对{[...new Set(conflicts.map(settingFieldName))].join('、')}
                的修改，覆盖其他窗口对这些项目的修改。
              </span>
            </label>
          )}
          {validation && (
            <p className="inline-error" role="alert">
              {validation}
            </p>
          )}
          <EnvironmentSourceSettings
            snapshot={s}
            draft={draft}
            onChange={(value) => update('environmentSources', value)}
          />
          {dirty && (
            <div
              className="settings-save settings-save-floating"
              role="region"
              aria-label="未保存设置"
            >
              <span className="settings-dirty" role="status">
                有未保存的修改
              </span>
              <button
                className="button secondary"
                type="button"
                disabled={busy}
                onClick={() => {
                  setDraft(s.settings);
                  setBase(s.settings);
                  setConflicts([]);
                  setAcknowledged(false);
                  setExternalChange(false);
                  setValidation('');
                  setPageSorting(false);
                }}
              >
                取消修改
              </button>
              <button className="button primary" type="submit" disabled={busy}>
                <Check size={16} />
                保存设置
              </button>
            </div>
          )}
        </form>
      </section>
      <section className="panel">
        <SectionHeading
          title="页面显示"
          subtitle="选择侧栏页面并调整顺序；设置入口始终显示在末尾，保存后生效。"
        >
          <button
            type="button"
            className="order-toggle"
            aria-pressed={pageSorting}
            disabled={busy}
            onClick={() => setPageSorting(!pageSorting)}
          >
            {pageSorting ? '完成排序' : '修改顺序'}
          </button>
        </SectionHeading>
        <div className="page-visibility-grid">
          {pages.map((item, index) => (
            <div className="settings-field" key={item.id}>
              <label htmlFor={`page-${item.id}`}>{item.label}</label>
              {pageSorting && (
                <OrderButtons
                  name={`页面 ${item.label}`}
                  index={index}
                  count={pages.length}
                  disabled={busy}
                  onMove={(offset) => {
                    const next = pages.map((page) => page.id);
                    [next[index], next[index + offset]] = [next[index + offset], next[index]];
                    update('pageOrder', [...next, 'settings']);
                  }}
                />
              )}
              <Toggle
                id={`page-${item.id}`}
                checked={!draft.hiddenPages?.includes(item.id)}
                onChange={(visible) =>
                  update(
                    'hiddenPages',
                    visible
                      ? (draft.hiddenPages ?? []).filter((id) => id !== item.id)
                      : [...(draft.hiddenPages ?? []), item.id],
                  )
                }
              />
            </div>
          ))}
        </div>
        <button
          type="button"
          className="button secondary small"
          disabled={busy || !draft.hiddenPages?.length}
          onClick={() => update('hiddenPages', [])}
        >
          显示全部页面
        </button>
        {pageSorting && (
          <button
            type="button"
            className="button secondary small"
            disabled={busy || defaultPageOrder}
            onClick={() => update('pageOrder', undefined)}
          >
            恢复默认排序
          </button>
        )}
      </section>
      <section className="panel">
        <SectionHeading title="备份与恢复" subtitle="备份应用偏好与收藏，方便迁移到另一台电脑" />
        <div className="backup-row">
          <span>
            <ShieldCheck size={24} />
            <span>
              <b>本地配置备份</b>
              <small>Windows 安装版登录后，每个账号在安装目录保留最近 5 份设置。</small>
              <small>备份不包含登录凭据，不会上传到云端。</small>
            </span>
          </span>
          <div>
            <button className="button secondary" disabled={busy} onClick={backup}>
              <Download size={16} />
              导出备份
            </button>
            <button className="button secondary" disabled={busy} onClick={restore}>
              <Upload size={16} />
              导入备份
            </button>
          </div>
        </div>
        {s.settingsBackupWarning && <p role="status">{s.settingsBackupWarning}</p>}
      </section>
      <section className="panel">
        <SectionHeading
          title="历史数据"
          subtitle="按当前账号和家庭独立备份；恢复时合并记录，缺失时段保持空白。"
        />
        <DataTools kind="history" />
      </section>
      <div className="about-app">
        <span className="brand-symbol">
          <BrandIcon size={20} />
        </span>
        <span>
          MiHome-Windows <b>{APP_VERSION}</b>
          <small>为 Windows 打造的米家桌面客户端</small>
        </span>
      </div>
    </div>
  );
}

export function Toggle({
  id,
  checked,
  onChange,
  disabled,
}: {
  id: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      disabled={disabled}
      aria-checked={checked}
      className={`toggle ${checked ? 'on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  );
}
