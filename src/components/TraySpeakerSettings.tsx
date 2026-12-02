import type { Snapshot } from '../../shared/types';
import { orderScope } from '../../shared/device-ui';
import { selectTraySpeaker, traySpeakerLabel } from '../../shared/tray-speaker';
import { Select } from './Select';

export function TraySpeakerSettings({
  snapshot,
  value,
  disabled,
  onChange,
}: {
  snapshot: Snapshot;
  value: Record<string, string>;
  disabled: boolean;
  onChange: (value: Record<string, string>) => void;
}) {
  if (!snapshot.homeId) return null;
  const { target, speakers, speaker } = selectTraySpeaker(snapshot, value);
  return (
    <section className="tray-speaker-settings" aria-label="托盘音乐控制">
      <h3>托盘音乐控制</h3>
      <p className="settings-section-hint">
        按当前账号和家庭保存。指定音箱离线或不可用时，托盘不会改为控制其他音箱。
      </p>
      <div className="settings-field">
        <label htmlFor="tray-speaker-target">托盘音乐控制音箱</label>
        <Select
          id="tray-speaker-target"
          label="托盘音乐控制音箱"
          disabled={disabled}
          value={target}
          options={[
            { value: '', label: '自动选择在线音箱' },
            ...speakers.map((device) => ({ value: device.did, label: traySpeakerLabel(device) })),
            ...(target && !speaker
              ? [{ value: target, label: '已选音箱不在当前家庭或暂未同步' }]
              : []),
          ]}
          onChange={(did) => onChange({ ...value, [orderScope(snapshot)]: did })}
        />
      </div>
      {!speakers.length && <p className="settings-section-hint">当前家庭暂无可用的音箱设备。</p>}
      {target && !speaker && (
        <p className="settings-section-hint" role="status">
          已选音箱暂不可用，可重新选择或恢复自动选择。
        </p>
      )}
    </section>
  );
}
