// SPDX-License-Identifier: GPL-3.0-or-later
import type { Device } from '../shared/types';
import type { DeviceSpec, PropertyValue, SpecAction, SpecProperty } from './protocol/types';
import { validatePropertyValue } from './protocol/spec';

export class WasherError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WasherError';
  }
}

export interface WasherTransaction {
  device: Device;
  spec: DeviceSpec;
  draft: Record<string, unknown>;
  write: (property: SpecProperty, value: PropertyValue) => Promise<void>;
  read: (properties: SpecProperty[]) => Promise<Record<string, unknown>>;
  run: (action: SpecAction) => Promise<void>;
  check?: () => void;
  wait?: (milliseconds: number) => Promise<void>;
  timeoutMs?: number;
}

const active = new WeakSet<Device>();
const parameterIds = [
  ['target-water-level', '2.11'],
  ['wash-level', '2.19'],
  ['rinsh-times', '2.6'],
  ['wash-time', '2.18'],
] as const;
const supportedModes = new Set([1, 3, 5, 11, 7, 13, 4, 15, 6, 26, 42, 40, 74, 75, 69]);
const semantic = (name: string) =>
  name
    .toLowerCase()
    .replaceAll('_', '-')
    .replace(/(?:-\d+)+$/, '');
const readable = (property: SpecProperty) => property.access.includes('read');
const writable = (property: SpecProperty) => property.access.includes('write');
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function stop(message: string): never {
  throw new WasherError(message + '；未发送开始指令。');
}

function matches(property: SpecProperty, actual: unknown, expected: unknown): boolean {
  if (property.format === 'bool')
    return (
      actual === expected ||
      (actual === 1 && expected === true) ||
      (actual === 0 && expected === false)
    );
  if (typeof expected !== 'number') return typeof actual === 'string' && actual === expected;
  return (
    typeof actual === 'number' &&
    Number.isFinite(actual) &&
    Math.abs(actual - expected) <= 1e-7 * Math.max(1, Math.abs(expected))
  );
}

function enabled(mode: number, name: string): boolean {
  if (mode === 7 || mode === 13) return false;
  if (mode === 11) return name !== 'wash-time';
  if (mode === 6) return name !== 'wash-level' && name !== 'wash-time';
  return true;
}

function prepare({ device, spec, draft }: WasherTransaction) {
  if (
    device.model !== 'mibx2.washer.t19' ||
    spec.model !== device.model ||
    device.kind !== 'washer' ||
    !device.online ||
    !device.did
  )
    stop('此设备不支持已核实的洗衣启动流程');
  if (!record(draft)) stop('洗衣设置格式无效');
  const properties = new Map<string, SpecProperty>();
  for (const property of spec.properties) {
    const id = `${property.siid}.${property.piid}`;
    if (properties.has(id) || property.key !== id) stop('洗衣机规格包含无效的属性标识');
    properties.set(id, property);
  }
  const find = (id: string, name: string, required = true) => {
    const property = properties.get(id);
    if (property && semantic(property.name) === name) return property;
    if (required) stop('洗衣机缺少已核实的必要功能规格');
    return undefined;
  };
  const mode = find('2.3', 'mode')!,
    status = find('2.2', 'status')!;
  const remote = find('17.1', 'remote-controllable')!,
    power = find('2.1', 'on', false);
  const actions = spec.actions.filter((action) => action.siid === 2 && action.aiid === 1);
  const start = actions[0];
  if (actions.length !== 1 || semantic(start.name) !== 'start-wash' || start.in.length)
    stop('洗衣机没有可确认的无参数开始动作');
  if (
    !readable(mode) ||
    !writable(mode) ||
    !/^uint/.test(mode.format) ||
    !mode.values?.length ||
    !readable(status) ||
    !/^uint/.test(status.format) ||
    ![0, 1, 2, 3, 4, 5].every((value) => status.values?.some((choice) => choice.value === value)) ||
    !readable(remote) ||
    remote.format !== 'bool'
  )
    stop('洗衣机模式、状态或远程控制规格不足以安全确认');
  const parameters = parameterIds.flatMap(([name, id]) => {
    const property = find(id, name, false);
    return property ? [{ property, name }] : [];
  });
  const allowed = new Set([mode.key, ...parameters.map(({ property }) => property.key)]);
  if (Object.keys(draft).some((key) => !allowed.has(key))) stop('设置中包含不支持的洗衣参数');
  const selected = draft[mode.key];
  if (typeof selected !== 'number' || !Number.isInteger(selected) || !supportedModes.has(selected))
    stop('请先选择已核实的洗涤模式');
  const requested = [{ property: mode, value: selected as PropertyValue }];
  for (const { property, name } of parameters) {
    const value = draft[property.key];
    if (value === undefined || value === null) continue;
    if (!enabled(selected, name)) stop('当前洗衣模式不支持所选参数');
    requested.push({ property, value: value as PropertyValue });
  }
  for (const { property, value } of requested) {
    if (
      !readable(property) ||
      !writable(property) ||
      (!property.range?.length && !property.values?.length && property.format !== 'bool')
    )
      stop('设备不支持确认所选洗衣参数');
    try {
      validatePropertyValue(property, value);
    } catch {
      stop('所选洗衣参数的类型、范围或步长无效');
    }
  }
  return {
    mode,
    status,
    remote,
    power,
    start,
    requested,
    settle: [
      mode,
      ...parameters
        .filter(({ name }) => enabled(selected, name))
        .map(({ property }) => property)
        .filter(readable),
    ],
  };
}

class Confirmation {
  readonly pending = new Set<Promise<unknown>>();
  private readonly deadline: number;
  constructor(private readonly options: WasherTransaction) {
    const duration = options.timeoutMs ?? 45_000;
    if (!Number.isFinite(duration) || duration < 1 || duration > 60_000)
      stop('洗衣操作时间限制无效');
    this.deadline = Date.now() + duration;
  }
  check(): void {
    this.options.check?.();
    if (Date.now() >= this.deadline) stop('洗衣操作确认超时，请刷新核对设备状态');
  }
  async call<T>(operation: () => Promise<T>, message: string): Promise<T> {
    this.check();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const request = operation();
    this.pending.add(request);
    const settled = () => this.pending.delete(request);
    void request.then(settled, settled);
    try {
      const result = await Promise.race([
        request,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new WasherError(message)),
            Math.max(1, this.deadline - Date.now()),
          );
        }),
      ]);
      this.check();
      return result;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  async read(properties: SpecProperty[]): Promise<Record<string, unknown>> {
    const values = await this.call(
      () => this.options.read(properties),
      '读取洗衣机确认超时；未发送开始指令。',
    );
    if (!record(values)) stop('洗衣机未返回有效读数');
    return values;
  }
  async observe(
    properties: SpecProperty[],
    accept: (values: Record<string, unknown>) => boolean,
    failure: string,
    tolerateReadFailure = false,
  ): Promise<void> {
    for (let attempt = 0; attempt < 8; attempt++) {
      if (attempt)
        await this.call(
          () =>
            this.options.wait
              ? this.options.wait(500)
              : new Promise<void>((resolve) => setTimeout(resolve, 500)),
          '洗衣操作确认超时；未发送开始指令。',
        );
      let values: Record<string, unknown>;
      try {
        values = await this.read(properties);
      } catch (error) {
        this.check();
        if (!tolerateReadFailure) throw error;
        accept({});
        continue;
      }
      if (accept(values)) return;
    }
    stop(failure);
  }
  async write(property: SpecProperty, value: PropertyValue): Promise<void> {
    // 写入只发送一次，后续仅回读。
    await this.call(
      () => this.options.write(property, value),
      '洗衣参数写入超时，请刷新核对设备状态；未发送开始指令。',
    );
    await this.observe(
      [property],
      (values) => matches(property, values[property.key], value),
      '未能回读确认所选洗衣参数',
      true,
    );
  }
}

export async function applyWasherDraftAndStart(options: WasherTransaction): Promise<void> {
  if (active.has(options.device)) stop('此洗衣机正在确认操作，请等待完成');
  const profile = prepare(options),
    confirm = new Confirmation(options);
  active.add(options.device);
  try {
    const { mode, status, remote, power, requested, settle } = profile;
    const stateProperties = [status, remote, ...(power && readable(power) ? [power] : [])];
    const state = (values: Record<string, unknown>) => {
      const authorized = values[remote.key];
      if (authorized === false || authorized === 0) stop('请先在洗衣机机身开启远程控制');
      if (authorized !== true && authorized !== 1) stop('未能确认洗衣机远程控制状态');
      const value = values[status.key];
      if (
        typeof value !== 'number' ||
        !Number.isInteger(value) ||
        !status.values?.some((choice) => choice.value === value)
      )
        stop('未能确认洗衣机运行状态');
      return value;
    };
    const initial = state(await confirm.read(stateProperties));
    if (![0, 1, 5].includes(initial)) stop('洗衣机当前状态不允许开始新洗涤');
    if (initial === 0) {
      if (!power || power.format !== 'bool' || !readable(power) || !writable(power))
        stop('洗衣机已关机，请先在机身开机');
      await confirm.write(power, true);
      await confirm.observe(
        stateProperties,
        (values) => {
          const value = state(values);
          if (![0, 1, 5].includes(value)) stop('洗衣机开机后状态发生变化');
          return value !== 0;
        },
        '尚未确认洗衣机开机待命',
      );
    }
    await confirm.write(mode, requested[0].value);
    let previous: Record<string, unknown> | undefined,
      consecutive = 0;
    await confirm.observe(
      settle,
      (values) => {
        let valid = matches(mode, values[mode.key], requested[0].value);
        for (const property of settle) {
          try {
            validatePropertyValue(property, values[property.key], false);
          } catch {
            valid = false;
          }
        }
        if (!valid) {
          previous = undefined;
          consecutive = 0;
          return false;
        }
        consecutive =
          previous &&
          settle.every((property) =>
            matches(property, values[property.key], previous![property.key]),
          )
            ? consecutive + 1
            : 1;
        previous = values;
        return consecutive >= 3;
      },
      '洗涤模式的默认参数尚未稳定',
      true,
    );
    for (const { property, value } of requested.slice(1)) await confirm.write(property, value);
    const finalProperties = [
      ...new Map(
        [...requested.map(({ property }) => property), ...stateProperties].map((property) => [
          property.key,
          property,
        ]),
      ).values(),
    ];
    await confirm.observe(
      finalProperties,
      (values) => {
        if (![1, 5].includes(state(values))) stop('洗衣机状态已变化，请刷新后重试');
        return requested.every(({ property, value }) =>
          matches(property, values[property.key], value),
        );
      },
      '最终洗衣参数不一致，请刷新后重新选择',
    );
    await confirm.call(
      () => options.run(profile.start),
      '开始洗涤请求未确认，请刷新核对设备状态后重试。',
    );
  } finally {
    // 超时只结束等待，在途请求结束前仍须阻止重复提交。
    if (confirm.pending.size)
      void Promise.allSettled(confirm.pending).then(() => active.delete(options.device));
    else active.delete(options.device);
  }
}
