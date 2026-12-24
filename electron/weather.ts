import { UserVisibleError } from '../shared/errors';
import {
  validateWeatherLocation,
  type WeatherLocation,
  type WeatherReport,
} from '../shared/weather';

const MINUTE = 60_000;
const number = (value: unknown, min: number, max: number): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
    ? value
    : null;
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const clean = (value: unknown, limit = 100) =>
  typeof value === 'string'
    ? value
        .replace(/[\x00-\x1f\x7f]/g, '')
        .trim()
        .slice(0, limit)
    : '';
function boundedSet<T>(cache: Map<string, T>, key: string, value: T, limit: number) {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > limit) cache.delete(cache.keys().next().value!);
}
/* 天气请求不携带账号与设备数据。 */
export class WeatherService {
  private cache = new Map<string, WeatherReport>();
  private searches = new Map<string, { at: number; rows: WeatherLocation[] }>();
  private pending = new Map<string, Promise<unknown>>();
  private attempts = new Map<string, number>();
  private failures = new Map<string, number>();
  constructor(
    private fetcher: typeof fetch = globalThis.fetch,
    private now: () => number = Date.now,
  ) {}
  private async request(url: URL): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    try {
      const response = await this.fetcher(url, {
        signal: controller.signal,
        credentials: 'omit',
        redirect: 'error',
        headers: { Accept: 'application/json' },
      });
      if (!response.ok || Number(response.headers.get('content-length')) > 256_000) {
        await response.body?.cancel().catch(() => {});
        throw new Error();
      }
      if (!response.body) throw new Error();
      const reader = response.body.getReader();
      let length = 0,
        body = '';
      const decoder = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > 256_000) {
          await reader.cancel();
          throw new Error();
        }
        body += decoder.decode(value, { stream: true });
      }
      return JSON.parse(body + decoder.decode());
    } catch {
      controller.abort();
      throw new UserVisibleError('天气服务暂不可用，请稍后重试。');
    } finally {
      clearTimeout(timer);
    }
  }
  private async once<T>(key: string, run: () => Promise<T>): Promise<T> {
    if (this.pending.has(key)) return this.pending.get(key) as Promise<T>;
    if ((this.failures.get(key) ?? 0) > this.now() - 30_000)
      throw new UserVisibleError('天气服务暂不可用，请稍后重试。');
    if (this.pending.size >= 4) throw new UserVisibleError('天气服务繁忙，请稍后重试。');
    const task = run();
    this.pending.set(key, task);
    try {
      return await task;
    } catch (error) {
      boundedSet(this.failures, key, this.now(), 64);
      throw error;
    } finally {
      if (this.pending.get(key) === task) this.pending.delete(key);
    }
  }
  async search(query: unknown): Promise<WeatherLocation[]> {
    if (
      typeof query !== 'string' ||
      !query.trim() ||
      query.length > 80 ||
      /[\x00-\x1f\x7f]/.test(query)
    )
      throw new UserVisibleError('请输入有效的城市名称');
    const name = query.trim(),
      key = `search:${name.toLocaleLowerCase()}`;
    const cached = this.searches.get(key);
    if (cached && this.now() - cached.at < 24 * 60 * MINUTE) return structuredClone(cached.rows);
    return this.once(key, async () => {
      const url = new URL('https://geocoding-api.open-meteo.com/v1/search');
      url.searchParams.set('name', name);
      url.searchParams.set('count', '12');
      url.searchParams.set('language', 'zh');
      url.searchParams.set('format', 'json');
      const raw = record(await this.request(url));
      if (raw.error || (raw.results !== undefined && !Array.isArray(raw.results)))
        throw new UserVisibleError('城市搜索返回信息不完整，请稍后重试。');
      const rows: WeatherLocation[] = [];
      const seen = new Set<string>();
      for (const value of (Array.isArray(raw.results) ? raw.results : []).slice(0, 50)) {
        const item = record(value);
        if (
          typeof item.id !== 'number' ||
          !Number.isSafeInteger(item.id) ||
          item.id <= 0 ||
          !/^PPL/.test(clean(item.feature_code))
        )
          continue;
        try {
          const city = validateWeatherLocation({
            id: `geonames:${item.id}`,
            name: clean(item.name),
            region: clean(item.admin1),
            country: clean(item.country),
            latitude: item.latitude,
            longitude: item.longitude,
            timezone: clean(item.timezone, 80),
          });
          if (!seen.has(city.id)) {
            seen.add(city.id);
            rows.push(city);
          }
        } catch {}
      }
      boundedSet(this.searches, key, { at: this.now(), rows }, 32);
      return structuredClone(rows);
    });
  }
  async read(input: unknown, force: unknown = false): Promise<WeatherReport> {
    const location = validateWeatherLocation(input);
    if (typeof force !== 'boolean') throw new UserVisibleError('天气刷新参数无效');
    const key = `weather:${location.latitude.toFixed(5)},${location.longitude.toFixed(5)}`;
    const previous = this.cache.get(key),
      now = this.now();
    if (
      previous &&
      ((!force && now - previous.fetchedAt < 15 * MINUTE) ||
        now - (this.attempts.get(key) ?? 0) < 30_000)
    )
      return {
        ...structuredClone(previous),
        location,
        stale: previous.stale || now - previous.at > 3 * 60 * MINUTE,
      };
    try {
      const report = await this.once(key, async () => {
        boundedSet(this.attempts, key, this.now(), 32);
        const url = new URL('https://api.open-meteo.com/v1/forecast');
        for (const [name, value] of Object.entries({
          latitude: String(location.latitude),
          longitude: String(location.longitude),
          current:
            'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,wind_speed_10m',
          daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
          forecast_days: '5',
          timezone: 'auto',
          timeformat: 'unixtime',
        }))
          url.searchParams.set(name, value);
        const raw = record(await this.request(url)),
          current = record(raw.current),
          daily = record(raw.daily),
          units = record(raw.current_units);
        if (
          raw.error ||
          units.temperature_2m !== '°C' ||
          units.relative_humidity_2m !== '%' ||
          units.wind_speed_10m !== 'km/h' ||
          units.time !== 'unixtime' ||
          !Array.isArray(daily.time)
        )
          throw new UserVisibleError('天气数据暂不完整，请稍后重试。');
        const at = number(current.time, 0, Math.floor(this.now() / 1000) + 3600);
        if (at === null || this.now() - at * 1000 > 3 * 86400_000)
          throw new UserVisibleError('天气数据已过期，请稍后重试。');
        const timezone = clean(raw.timezone, 80);
        try {
          new Intl.DateTimeFormat('zh-CN', { timeZone: timezone }).format(0);
        } catch {
          throw new UserVisibleError('天气数据时区无效');
        }
        const value = (key: string, index: number, min: number, max: number) =>
          Array.isArray(daily[key]) ? number(daily[key][index], min, max) : null;
        const result: WeatherReport = {
          location,
          at: at * 1000,
          fetchedAt: this.now(),
          temperature: number(current.temperature_2m, -100, 70),
          apparent: number(current.apparent_temperature, -120, 100),
          humidity: number(current.relative_humidity_2m, 0, 100),
          wind: number(current.wind_speed_10m, 0, 500),
          code: number(current.weather_code, 0, 99),
          day: current.is_day !== 0,
          timezone,
          days: daily.time.slice(0, 5).flatMap((v: unknown, index: number) => {
            const time = number(v, 0, Math.floor(this.now() / 1000) + 7 * 86400);
            return time === null
              ? []
              : [
                  {
                    at: time * 1000,
                    code: value('weather_code', index, 0, 99),
                    high: value('temperature_2m_max', index, -100, 70),
                    low: value('temperature_2m_min', index, -100, 70),
                    rain: value('precipitation_probability_max', index, 0, 100),
                  },
                ];
          }),
        };
        if (result.temperature === null && !result.days.length)
          throw new UserVisibleError('天气数据暂不完整，请稍后重试。');
        result.stale = this.now() - result.at > 3 * 60 * MINUTE;
        this.failures.delete(key);
        boundedSet(this.cache, key, result, 16);
        return result;
      });
      return {
        ...structuredClone(report),
        location,
        stale: this.now() - report.at > 3 * 60 * MINUTE,
      };
    } catch (error) {
      if (previous && now - previous.fetchedAt < 24 * 60 * MINUTE) {
        previous.stale = true;
        return { ...structuredClone(previous), location, stale: true };
      }
      throw error;
    }
  }
}
