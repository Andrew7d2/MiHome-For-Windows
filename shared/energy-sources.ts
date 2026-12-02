// SPDX-License-Identifier: GPL-3.0-or-later

export const ENERGY_MODELS: Record<
  string,
  {
    key: string;
    dataType: 'stat_day' | 'stat_day_v3';
    kwhFactor: number;
  }
> = {
  'lumi.acpartner.mcn02': { key: 'powerCost', dataType: 'stat_day', kwhFactor: 0.001 },
  'lumi.acpartner.v1': { key: 'powerCost', dataType: 'stat_day', kwhFactor: 0.001 },
  'lumi.acpartner.v2': { key: 'powerCost', dataType: 'stat_day', kwhFactor: 0.001 },
  'lumi.acpartner.v3': { key: 'powerCost', dataType: 'stat_day', kwhFactor: 0.001 },
  'lumi.acpartner.mcn04': { key: '7.1', dataType: 'stat_day_v3', kwhFactor: 1 },
  'cuco.acpartner.cp6': { key: '7.1', dataType: 'stat_day_v3', kwhFactor: 1 },
  'cuco.plug.v3': { key: '11.1', dataType: 'stat_day_v3', kwhFactor: 0.01 },
  'cuco.plug.v2eur': { key: '11.1', dataType: 'stat_day_v3', kwhFactor: 0.01 },
  'cuco.plug.cp2d': { key: '3.1', dataType: 'stat_day_v3', kwhFactor: 0.01 },
  'cuco.plug.wp5m': { key: '3.1', dataType: 'stat_day_v3', kwhFactor: 0.01 },
  'cuco.plug.cp1m': { key: '2.2', dataType: 'stat_day_v3', kwhFactor: 0.001 },
  'cuco.plug.cp1md': { key: '2.2', dataType: 'stat_day_v3', kwhFactor: 0.001 },
  'cuco.plug.cp4': { key: '2.2', dataType: 'stat_day_v3', kwhFactor: 0.001 },
  'cuco.plug.cp4am': { key: '2.2', dataType: 'stat_day_v3', kwhFactor: 0.001 },
  'cuco.plug.cp4m': { key: '2.2', dataType: 'stat_day_v3', kwhFactor: 0.001 },
  'chuangmi.plug.212a01': { key: '5.1', dataType: 'stat_day_v3', kwhFactor: 0.000001 },
};
