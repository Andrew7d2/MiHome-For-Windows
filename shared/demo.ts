import type { Device, PropertyView, Snapshot, Settings, HistoryPoint } from './types';
export const defaultSettings: Settings = {
  dailyTasksEnabled: true,
  dailyTasks: [],
  windowsAutomationEnabled: false,
  windowsRules: [],
  traySpeakerTargets: {},
  theme: 'system',
  systemNotifications: true,
  returnHomeAfterCamera: true,
  region: 'cn',
  refreshSeconds: 300,
  electricityPrice: 0.65,
  zoom: 1,
  autoStart: false,
  checkUpdatesOnStart: false,
  silentStart: false,
  closeToTray: true,
  defaultHomeId: '',
  favoriteIds: [],
  roomOrders: {},
  statusOrders: {},
  traySceneIds: {},
  trayCameraIds: {},
  sceneOrders: {},
  trayShortcutOrders: {},
  trayColumns: 2,
  deviceOrders: {},
  energyOrders: {},
  energyBudgets: {},
  controlOrders: {},
  environmentSources: {},
  weatherCity: '',
  trayShortcut: 'Ctrl+Alt+M',
};
const prop = (
  siid: number,
  piid: number,
  name: string,
  description: string,
  value: unknown,
  format: string = 'float',
  access: string[] = ['read'],
  unit?: string,
  range?: number[],
  values?: { value: number; description: string }[],
): PropertyView => ({
  key: `${siid}.${piid}`,
  siid,
  piid,
  name,
  description,
  value,
  format,
  access,
  unit,
  range,
  values,
  status: 'ok',
  updatedAt: Date.now(),
});
const device = (
  did: string,
  name: string,
  model: string,
  roomName: string,
  kind: Device['kind'],
  properties: PropertyView[],
  actions: Device['actions'] = [],
): Device => ({
  did,
  name,
  model,
  roomName,
  roomId: roomName,
  kind,
  homeId: 'demo-home',
  online: true,
  properties,
  actions,
  specLoaded: true,
});
export function demoSnapshot(settings: Settings = defaultSettings): Snapshot {
  const devices = [
    device('demo-light-1', '客厅主灯', 'yeelink.light.demo', '客厅', 'light', [
      prop(2, 1, 'on', '开关', true, 'bool', ['read', 'write']),
      prop(2, 2, 'brightness', '亮度', 75, 'uint8', ['read', 'write'], 'percentage', [1, 100, 1]),
      prop(
        2,
        3,
        'color-temperature',
        '色温',
        4000,
        'uint16',
        ['read', 'write'],
        'kelvin',
        [2700, 6500, 100],
      ),
    ]),
    device('demo-ac', '客厅空调', 'xiaomi.aircondition.demo', '客厅', 'climate', [
      prop(2, 1, 'on', '开关', true, 'bool', ['read', 'write']),
      prop(
        2,
        2,
        'target-temperature',
        '设定温度',
        24,
        'float',
        ['read', 'write'],
        'celsius',
        [16, 30, 0.5],
      ),
      prop(2, 3, 'mode', '模式', 2, 'uint8', ['read', 'write'], undefined, undefined, [
        { value: 0, description: '自动' },
        { value: 2, description: '制冷' },
        { value: 3, description: '制热' },
        { value: 4, description: '除湿' },
      ]),
      prop(2, 4, 'fan-level', '风速', 2, 'uint8', ['read', 'write'], undefined, undefined, [
        { value: 0, description: '自动' },
        { value: 1, description: '低风' },
        { value: 2, description: '中风' },
        { value: 3, description: '高风' },
      ]),
    ]),
    device('demo-curtain', '客厅窗帘', 'lumi.curtain.demo', '客厅', 'curtain', [
      prop(
        2,
        1,
        'target-position',
        '开合位置',
        60,
        'uint8',
        ['read', 'write'],
        'percentage',
        [0, 100, 1],
      ),
    ]),
    device(
      'demo-speaker',
      '小爱音箱',
      'xiaomi.wifispeaker.demo',
      '客厅',
      'speaker',
      [
        prop(2, 1, 'volume', '音量', 30, 'uint8', ['read', 'write'], 'percentage', [0, 100, 1]),
        prop(3, 1, 'playing-state', '播放状态', 0, 'uint8', ['read'], 'none', undefined, [
          { value: 1, description: '播放中' },
          { value: 0, description: 'Stop' },
          { value: 2, description: 'Pause' },
        ]),
      ],
      [
        { siid: 3, aiid: 1, name: 'play', description: '播放', in: [], out: [] },
        { siid: 3, aiid: 2, name: 'pause', description: '暂停', in: [], out: [] },
      ],
    ),
    device(
      'demo-vacuum',
      '扫拖机器人',
      'roborock.vacuum.demo',
      '客厅',
      'vacuum',
      [
        prop(2, 1, 'status', '状态', 1, 'uint8', ['read'], undefined, undefined, [
          { value: 1, description: '待机' },
          { value: 2, description: '清扫中' },
        ]),
        prop(3, 1, 'battery-level', '电量', 86, 'uint8', ['read'], 'percentage'),
        prop(4, 1, 'filter-life-level', '滤网寿命', 72, 'uint8', ['read'], 'percentage'),
      ],
      [
        { siid: 2, aiid: 1, name: 'start-sweep', description: '开始清扫', in: [], out: [] },
        { siid: 2, aiid: 2, name: 'stop-sweeping', description: '停止清扫', in: [], out: [] },
      ],
    ),
    device('demo-sensor-1', '客厅温湿度计', 'miaomiaoce.sensor.demo', '客厅', 'sensor', [
      prop(2, 1, 'temperature', '温度', 24.3, 'float', ['read'], 'celsius'),
      prop(2, 2, 'relative-humidity', '湿度', 58, 'float', ['read'], 'percentage'),
      prop(3, 1, 'battery-level', '电池电量', 18, 'uint8', ['read'], 'percentage'),
    ]),
    device('demo-light-2', '主卧吸顶灯', 'yeelink.light.demo', '主卧', 'light', [
      prop(2, 1, 'on', '开关', false, 'bool', ['read', 'write']),
      prop(2, 2, 'brightness', '亮度', 60, 'uint8', ['read', 'write'], 'percentage', [1, 100, 1]),
    ]),
    device('demo-sensor-2', '主卧温湿度计', 'miaomiaoce.sensor.demo', '主卧', 'sensor', [
      prop(2, 1, 'temperature', '温度', 25.1, 'float', ['read'], 'celsius'),
      prop(2, 2, 'relative-humidity', '湿度', 61, 'float', ['read'], 'percentage'),
    ]),
    device('demo-light-3', '书房台灯', 'yeelink.light.demo', '书房', 'light', [
      prop(2, 1, 'on', '开关', true, 'bool', ['read', 'write']),
      prop(2, 2, 'brightness', '亮度', 80, 'uint8', ['read', 'write'], 'percentage', [1, 100, 1]),
    ]),
    device('demo-purifier', '书房空气净化器', 'zhimi.airpurifier.demo', '书房', 'purifier', [
      prop(2, 1, 'on', '开关', true, 'bool', ['read', 'write']),
      prop(3, 1, 'pm2.5-density', 'PM2.5', 12, 'float', ['read'], 'microgram-per-cubic-meter'),
      prop(4, 1, 'filter-life-level', '滤芯寿命', 24, 'uint8', ['read'], 'percentage'),
    ]),
    device(
      'demo-washer',
      '米家波轮洗衣机',
      'mibx2.washer.t19',
      '阳台',
      'washer',
      [
        prop(2, 1, 'on', '电源', true, 'bool', ['read', 'write']),
        prop(2, 2, 'status', '状态', 1, 'uint8', ['read'], undefined, undefined, [
          { value: 1, description: '待机' },
          { value: 2, description: '洗涤中' },
        ]),
        prop(2, 3, 'mode', '洗涤模式', 1, 'uint8', ['read', 'write'], undefined, undefined, [
          { value: 1, description: '标准洗' },
          { value: 2, description: '快速洗' },
          { value: 3, description: '强力洗' },
        ]),
        prop(2, 11, 'water-level', '水量', 5, 'uint8', ['read', 'write'], undefined, [1, 8, 1]),
        prop(2, 6, 'rinse-times', '漂洗次数', 2, 'uint8', ['read', 'write'], undefined, [1, 4, 1]),
        prop(2, 18, 'wash-time', '洗涤时长', 15, 'uint8', ['read', 'write'], 'minute', [5, 30, 1]),
        prop(
          2,
          19,
          'wash-strength',
          '洗涤力度',
          1,
          'uint8',
          ['read', 'write'],
          undefined,
          undefined,
          [
            { value: 0, description: '轻柔' },
            { value: 1, description: '标准' },
            { value: 2, description: '强力' },
          ],
        ),
        prop(17, 1, 'remote-control', '远程控制', true, 'bool', ['read']),
      ],
      [
        { siid: 2, aiid: 1, name: 'start-wash', description: '开始洗涤', in: [], out: [] },
        { siid: 2, aiid: 2, name: 'pause', description: '暂停', in: [], out: [] },
      ],
    ),
    device('demo-plug', '智能插座', 'chuangmi.plug.demo', '阳台', 'plug', [
      prop(2, 1, 'on', '开关', true, 'bool', ['read', 'write']),
      prop(3, 1, 'electric-power', '功率', 42, 'float', ['read'], 'watt'),
      prop(3, 2, 'electricity', '累计用电', 183.42, 'float', ['read'], 'kWh'),
    ]),
  ];
  return {
    mode: 'demo',
    account: { id: 'demo', name: '演示家庭' },
    homes: [
      {
        id: 'demo-home',
        name: '我的家',
        rooms: ['客厅', '主卧', '书房', '阳台'].map((name) => ({ id: name, name })),
      },
    ],
    homeId: 'demo-home',
    devices,
    scenes: [
      { id: 'demo-scene-home', name: '回家模式', homeId: 'demo-home' },
      { id: 'demo-scene-sleep', name: '晚安', homeId: 'demo-home' },
      { id: 'demo-scene-away', name: '离家', homeId: 'demo-home' },
    ],
    settings: {
      ...settings,
      favoriteIds: settings.favoriteIds.length
        ? settings.favoriteIds
        : ['demo-light-1', 'demo-ac', 'demo-curtain', 'demo-vacuum'],
    },
    lastSync: Date.now(),
    notices: [
      {
        id: 'demo-notice',
        title: '演示模式已开启',
        body: '这里的设备和读数是示例。登录后加载你的真实家庭。',
        at: Date.now(),
        level: 'info',
      },
    ],
  };
}
export function demoHistory(): HistoryPoint[] {
  const points: HistoryPoint[] = [];
  const now = Date.now();
  for (let i = 0; i < 288; i++) {
    const at = now - (287 - i) * 5 * 60_000;
    for (const [did, key, value] of [
      ['demo-sensor-1', 'temperature', 23.6 + Math.sin(i / 30) * 1.2],
      ['demo-sensor-1', 'humidity', 57 + Math.cos(i / 45) * 5],
      ['demo-sensor-2', 'temperature', 24.4 + Math.sin(i / 35) * 0.8],
      ['demo-plug', 'energy-cumulative:kwh:3.2', 181.8 + i * 0.006],
    ] as const)
      points.push({ did, key, value, at, source: 'local' });
  }
  return points;
}
export function disconnectedSnapshot(settings: Settings = defaultSettings): Snapshot {
  return {
    mode: 'disconnected',
    account: null,
    homes: [],
    homeId: '',
    devices: [],
    scenes: [],
    settings,
    lastSync: null,
    notices: [],
  };
}
