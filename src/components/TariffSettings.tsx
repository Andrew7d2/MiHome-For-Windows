import { Plus, X } from 'lucide-react';
import {
  defaultTariff,
  tariffCaveat,
  tariffCycleKey,
  TARIFF_LABELS,
  type ElectricityTariff,
  type TariffMode,
} from '../../shared/tariff';
import { Select } from './Select';
import './tariff.css';

const clock = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

export function TariffSettings({
  price,
  value,
  disabled = false,
  scope = '',
  onPrice,
  onChange,
}: {
  price: number;
  value?: ElectricityTariff;
  disabled?: boolean;
  scope?: string;
  onPrice: (price: number) => void;
  onChange: (tariff: ElectricityTariff | undefined) => void;
}) {
  const tariff = value ?? defaultTariff('flat', price);
  const mode = tariff.mode;
  const timed = mode === 'time-of-use' || mode === 'tiered-time-of-use';
  const tiered = mode === 'tiered' || mode === 'tiered-time-of-use';
  const opening = tariff.openingUsage?.scope === scope ? tariff.openingUsage : undefined;
  const currentCycle = tariffCycleKey(Date.now(), tariff.tierCycle);
  const explanation = tariffCaveat(tariff);
  const update = (patch: Partial<ElectricityTariff>) => onChange({ ...tariff, ...patch });
  const setMode = (next: TariffMode) => {
    if (next === 'flat') onChange(value ? { ...tariff, mode: next } : undefined);
    else {
      const oldCombined = mode === 'tiered-time-of-use';
      const combined = next === 'tiered-time-of-use';
      update({
        mode: next,
        tiers: oldCombined !== combined ? defaultTariff(next, price).tiers : tariff.tiers,
      });
    }
  };
  return (
    <fieldset className="tariff-settings" disabled={disabled}>
      <legend>电费计费</legend>
      <div className="settings-field">
        <div>
          <label htmlFor="tariff-mode">计费方式</label>
          <p>保留单一电价，也可按所在地规则设置分时或阶梯。</p>
        </div>
        <Select
          id="tariff-mode"
          label="计费方式"
          value={mode}
          disabled={disabled}
          onChange={(v) => setMode(v as TariffMode)}
          options={Object.entries(TARIFF_LABELS).map(([value, label]) => ({ value, label }))}
        />
      </div>
      {mode === 'flat' && (
        <div className="settings-field">
          <div>
            <label htmlFor="price">电价</label>
            <p>所有已知用电量使用同一个单价。</p>
          </div>
          <div className="unit-input">
            <input
              id="price"
              type="number"
              min="0"
              max="100"
              step="0.0001"
              value={price}
              onChange={(e) => onPrice(Number(e.target.value))}
            />
            <span>元/度</span>
          </div>
        </div>
      )}
      {timed && (
        <div className="tariff-editor">
          <div className="tariff-editor-heading">
            <b>分时时段</b>
            <button
              type="button"
              className="quiet-button"
              disabled={
                disabled ||
                tariff.periods.length >= 24 ||
                tariff.periods.at(-1)!.startMinute >= 1439
              }
              onClick={() =>
                update({
                  periods: [
                    ...tariff.periods,
                    { startMinute: Math.min(1439, tariff.periods.at(-1)!.startMinute + 60), price },
                  ],
                })
              }
            >
              <Plus size={14} />
              添加时段
            </button>
          </div>
          <p>从 00:00 开始，依次设置每段起点；最后一段到 24:00。时间采用电脑当地时间。</p>
          {tariff.periods.map((period, index) => (
            <div className="tariff-editor-row" key={index}>
              <input
                aria-label={`时段 ${index + 1} 开始时间`}
                type="time"
                value={clock(period.startMinute)}
                disabled={disabled || index === 0}
                onChange={(e) => {
                  if (!e.target.value) return;
                  const [h, m] = e.target.value.split(':').map(Number);
                  update({
                    periods: tariff.periods.map((p, i) =>
                      i === index ? { ...p, startMinute: h * 60 + m } : p,
                    ),
                  });
                }}
              />
              <span>
                至{' '}
                {tariff.periods[index + 1] ? clock(tariff.periods[index + 1].startMinute) : '24:00'}
              </span>
              <label>
                <input
                  aria-label={`时段 ${index + 1} 电价`}
                  type="number"
                  min="0"
                  max="100"
                  step="0.0001"
                  value={period.price}
                  onChange={(e) =>
                    update({
                      periods: tariff.periods.map((p, i) =>
                        i === index ? { ...p, price: Number(e.target.value) } : p,
                      ),
                    })
                  }
                />
                <span>元/度</span>
              </label>
              <button
                type="button"
                className="tariff-remove"
                disabled={disabled || index === 0}
                aria-label={`删除时段 ${index + 1}`}
                onClick={() => update({ periods: tariff.periods.filter((_, i) => i !== index) })}
              >
                <X size={15} />
              </button>
            </div>
          ))}
        </div>
      )}
      {tiered && (
        <div className="tariff-editor">
          <div className="tariff-editor-heading">
            <b>阶梯档位</b>
            <Select
              label="阶梯计费周期"
              value={tariff.tierCycle}
              disabled={disabled}
              options={[
                { value: 'month', label: '按月累计' },
                { value: 'year', label: '按年累计' },
              ]}
              onChange={(v) =>
                update({ tierCycle: v as 'month' | 'year', openingUsage: undefined })
              }
            />
          </div>
          <p>
            {mode === 'tiered-time-of-use'
              ? '各档填写分时单价之上的每度加价。'
              : '各档填写该档每度电的完整单价。'}
            上限为整个计费周期累计用电量，不是每档宽度。
          </p>
          <p>
            初始档位上限为可编辑示例，单价沿用当前电价，组合加价默认为 0；请按所在地账单核对后保存。
          </p>
          {tariff.tiers.map((tier, index) => (
            <div className="tariff-editor-row tariff-tier-row" key={index}>
              <span>第 {index + 1} 档</span>
              <label>
                {tier.upTo === null ? (
                  <span>超过前档 · 不限量</span>
                ) : (
                  <>
                    <input
                      aria-label={`第 ${index + 1} 档累计用电上限`}
                      type="number"
                      min="0.001"
                      max="1000000000"
                      step="any"
                      value={tier.upTo}
                      onChange={(e) =>
                        update({
                          tiers: tariff.tiers.map((p, i) =>
                            i === index ? { ...p, upTo: Number(e.target.value) } : p,
                          ),
                        })
                      }
                    />
                    <span>度以内</span>
                  </>
                )}
              </label>
              <label>
                <input
                  aria-label={`第 ${index + 1} 档${mode === 'tiered-time-of-use' ? '加价' : '电价'}`}
                  type="number"
                  min="0"
                  max="100"
                  step="0.0001"
                  value={tier.price}
                  onChange={(e) =>
                    update({
                      tiers: tariff.tiers.map((p, i) =>
                        i === index ? { ...p, price: Number(e.target.value) } : p,
                      ),
                    })
                  }
                />
                <span>元/度{mode === 'tiered-time-of-use' ? '加价' : ''}</span>
              </label>
              <button
                type="button"
                className="tariff-remove"
                disabled={disabled || tier.upTo === null}
                aria-label={`删除第 ${index + 1} 档`}
                onClick={() => update({ tiers: tariff.tiers.filter((_, i) => i !== index) })}
              >
                <X size={15} />
              </button>
            </div>
          ))}
          <button
            type="button"
            className="quiet-button"
            disabled={disabled || tariff.tiers.length >= 8}
            onClick={() => {
              const previous = tariff.tiers.at(-2)?.upTo ?? 0;
              update({
                tiers: [
                  ...tariff.tiers.slice(0, -1),
                  { upTo: previous + 100, price: tariff.tiers.at(-1)!.price },
                  tariff.tiers.at(-1)!,
                ],
              });
            }}
          >
            <Plus size={14} />
            添加档位
          </button>
          {!!scope && (
            <div className="tariff-opening">
              <b>当前家庭 · 周期已用电量补充</b>
              <p>
                如果计费周期前半段没有记录，可补填已知记录开始之前的用电量。不要重复填写已记录部分；补充量只影响阶梯档位，不加入设备用电量和电费合计。
              </p>
              <div className="tariff-opening-fields">
                <label>
                  <span>指定计费周期</span>
                  <input
                    aria-label="补充用电的计费周期"
                    type={tariff.tierCycle === 'month' ? 'month' : 'number'}
                    min={tariff.tierCycle === 'month' ? '2000-01' : '2000'}
                    max={tariff.tierCycle === 'month' ? '2199-12' : '2199'}
                    value={opening?.cycle ?? currentCycle}
                    onChange={(event) =>
                      update({
                        openingUsage: { scope, cycle: event.target.value, kwh: opening?.kwh ?? 0 },
                      })
                    }
                  />
                </label>
                <label>
                  <span>此前未记录的用电量（度）</span>
                  <input
                    aria-label="此前未记录的用电量"
                    type="number"
                    min="0"
                    max="1000000000"
                    step="any"
                    value={opening?.kwh ?? 0}
                    onChange={(event) =>
                      update({
                        openingUsage: {
                          scope,
                          cycle: opening?.cycle ?? currentCycle,
                          kwh: Number(event.target.value),
                        },
                      })
                    }
                  />
                </label>
              </div>
              <p>
                仅对这个家庭和指定周期生效，不自动延续到下个月或下一年。默认 0
                表示不补充；年阶梯尤其需要核对前期记录。
              </p>
            </div>
          )}
        </div>
      )}
      {explanation && <p className="tariff-explanation">{explanation}</p>}
    </fieldset>
  );
}
