import { UserVisibleError } from './errors';
export interface WeatherLocation {
  id: string;
  name: string;
  region: string;
  country: string;
  latitude: number;
  longitude: number;
  timezone: string;
}
export interface WeatherReport {
  location: WeatherLocation;
  at: number;
  fetchedAt: number;
  temperature: number | null;
  apparent: number | null;
  humidity: number | null;
  wind: number | null;
  code: number | null;
  day: boolean;
  timezone: string;
  days: {
    at: number;
    code: number | null;
    high: number | null;
    low: number | null;
    rain: number | null;
  }[];
  stale?: boolean;
}
export function validateWeatherLocation(raw: unknown): WeatherLocation {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new UserVisibleError('天气城市无效');
  const r = raw as Record<string, unknown>;
  const string = (key: string, max: number, allowEmpty = false) => {
    const value = r[key];
    if (
      typeof value !== 'string' ||
      value.length > max ||
      (!allowEmpty && !value.trim()) ||
      /[\x00-\x1f\x7f]/.test(value)
    )
      throw new UserVisibleError('天气城市信息无效');
    return value.trim();
  };
  const id = string('id', 80),
    name = string('name', 100),
    region = string('region', 100, true),
    country = string('country', 100, true),
    timezone = string('timezone', 80);
  if (
    !/^[a-zA-Z0-9:_-]+$/.test(id) ||
    typeof r.latitude !== 'number' ||
    !Number.isFinite(r.latitude) ||
    Math.abs(r.latitude) > 90 ||
    typeof r.longitude !== 'number' ||
    !Number.isFinite(r.longitude) ||
    Math.abs(r.longitude) > 180
  )
    throw new UserVisibleError('天气城市坐标无效');
  try {
    new Intl.DateTimeFormat('zh-CN', { timeZone: timezone }).format(0);
  } catch {
    throw new UserVisibleError('天气城市时区无效');
  }
  return { id, name, region, country, latitude: r.latitude, longitude: r.longitude, timezone };
}
export function weatherLabel(code: number | null): string {
  if (code === 0) return '晴';
  if (code === 1) return '大部晴朗';
  if (code === 2) return '多云';
  if (code === 3) return '阴';
  if (code === 45 || code === 48) return '雾';
  if (code !== null && code >= 51 && code <= 57) return '毛毛雨';
  if (code !== null && code >= 61 && code <= 67) return '雨';
  if (code !== null && code >= 71 && code <= 77) return '雪';
  if (code !== null && code >= 80 && code <= 82) return '阵雨';
  if (code === 85 || code === 86) return '阵雪';
  if (code !== null && code >= 95 && code <= 99) return '雷雨';
  return '天气暂无数据';
}
