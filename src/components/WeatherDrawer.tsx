import { errorMessage } from '../../shared/errors';
import {
  Cloud,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Droplets,
  Loader,
  MapPin,
  Moon,
  RefreshCw,
  Search,
  Sun,
  Wind,
  X,
  Check,
} from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { WeatherLocation, WeatherReport } from '../../shared/weather';
import { weatherLabel } from '../../shared/weather';
import { bridge } from '../bridge';

export function WeatherIcon({
  code,
  day = true,
  size = 22,
}: {
  code: number | null;
  day?: boolean;
  size?: number;
}) {
  const Icon =
    code === null || code <= 1
      ? day
        ? Sun
        : Moon
      : code === 2
        ? CloudSun
        : code === 3
          ? Cloud
          : code === 45 || code === 48
            ? CloudFog
            : code >= 95
              ? CloudLightning
              : (code >= 71 && code <= 77) || code === 85 || code === 86
                ? CloudSnow
                : CloudRain;
  return <Icon size={size} strokeWidth={1.7} />;
}
const value = (v: number | null | undefined, suffix = '°') =>
  v === null || v === undefined ? '—' : `${Math.round(v)}${suffix}`;
export function WeatherDrawer({
  location,
  weather,
  error,
  loading,
  onRefresh,
  onSelect,
  onClose,
}: {
  location?: WeatherLocation;
  weather: WeatherReport | null;
  error: string;
  loading: boolean;
  onRefresh: () => void;
  onSelect: (city: WeatherLocation) => Promise<void>;
  onClose: () => void;
}) {
  const [query, setQuery] = useState(''),
    [results, setResults] = useState<WeatherLocation[]>([]),
    [searching, setSearching] = useState(false),
    [searchError, setSearchError] = useState(''),
    [searched, setSearched] = useState(false),
    [choosing, setChoosing] = useState(false);
  const input = useRef<HTMLInputElement>(null),
    request = useRef(0),
    alive = useRef(true);
  const closeFromKeyboard = useEffectEvent(onClose);
  const focusSearchOnOpen = useEffectEvent(() => {
    if (!location) input.current?.focus();
  });
  useEffect(() => {
    const requests = request;
    alive.current = true;
    const previous = document.activeElement as HTMLElement | null;
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeFromKeyboard();
    };
    window.addEventListener('keydown', key);
    focusSearchOnOpen();
    return () => {
      alive.current = false;
      requests.current++;
      window.removeEventListener('keydown', key);
      previous?.focus();
    };
  }, []);
  async function search(name: string) {
    const text = name.trim();
    if (!text) return;
    const ticket = ++request.current;
    setQuery(text);
    setSearching(true);
    setSearchError('');
    setSearched(true);
    try {
      const cities = await bridge.weatherCities(text);
      if (alive.current && ticket === request.current) setResults(cities);
    } catch (cause) {
      if (alive.current && ticket === request.current) {
        setResults([]);
        setSearchError(errorMessage(cause));
      }
    } finally {
      if (alive.current && ticket === request.current) setSearching(false);
    }
  }
  async function select(city: WeatherLocation) {
    if (choosing) return;
    setChoosing(true);
    setSearchError('');
    request.current++;
    try {
      await onSelect(city);
      if (alive.current) {
        setResults([]);
        setQuery('');
        setSearched(false);
      }
    } catch (cause) {
      if (alive.current) setSearchError(errorMessage(cause));
    } finally {
      if (alive.current) {
        setChoosing(false);
        setSearching(false);
      }
    }
  }
  return (
    <aside className="detail-drawer weather-drawer" aria-label="城市天气">
      <div className="drawer-header">
        <div>
          <span className="eyebrow">户外天气</span>
          <h2>{location?.name ?? '选择城市'}</h2>
        </div>
        <button className="icon-button" aria-label="关闭天气" onClick={onClose}>
          <X size={19} />
        </button>
      </div>
      <div className="drawer-body">
        <form
          className="weather-search"
          onSubmit={(event) => {
            event.preventDefault();
            void search(query);
          }}
        >
          <Search size={16} />
          <input
            ref={input}
            aria-label="搜索天气城市"
            placeholder="输入城市名称或拼音"
            value={query}
            maxLength={80}
            onChange={(event) => {
              setQuery(event.target.value);
              request.current++;
              setSearching(false);
              setResults([]);
              setSearched(false);
            }}
          />
          <button
            type="submit"
            className="button secondary small"
            disabled={searching || choosing || !query.trim()}
          >
            {searching ? '搜索中…' : '搜索'}
          </button>
        </form>
        {searchError && (
          <p className="inline-error" role="alert">
            {searchError}
          </p>
        )}
        {!!results.length && (
          <div className="weather-city-list" aria-label="城市搜索结果">
            {results.map((city) => (
              <button key={city.id} disabled={choosing} onClick={() => void select(city)}>
                <MapPin size={17} />
                <span>
                  <b>{city.name}</b>
                  <small>{[city.region, city.country].filter(Boolean).join(' · ')}</small>
                </span>
                {location?.id === city.id ? <Check size={16} /> : null}
              </button>
            ))}
          </div>
        )}
        {searched && !searching && !results.length && !searchError && (
          <p className="weather-hint">未找到城市，可尝试完整名称或拼音。</p>
        )}
        {!searched && (
          <div className="weather-popular" aria-label="常用城市">
            {['北京', '上海', '广州', '深圳', '杭州', '成都'].map((city) => (
              <button key={city} disabled={choosing} onClick={() => void search(city)}>
                {city}
              </button>
            ))}
          </div>
        )}
        {location ? (
          <>
            <section className="weather-current" aria-label="当前天气">
              <div className="weather-location">
                <MapPin size={14} />
                <span>
                  {[location.name, location.region !== location.name ? location.region : '']
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <button
                  className="icon-button"
                  aria-label="刷新天气"
                  disabled={loading}
                  onClick={onRefresh}
                >
                  <RefreshCw size={16} className={loading ? 'spinning' : ''} />
                </button>
              </div>
              {loading && !weather ? (
                <div className="weather-loading">
                  <Loader size={22} className="spinning" />
                  正在获取天气…
                </div>
              ) : weather ? (
                <>
                  <div className="weather-temperature">
                    <div>
                      <strong>{value(weather.temperature)}</strong>
                      <p>{weatherLabel(weather.code)}</p>
                    </div>
                    <WeatherIcon code={weather.code} day={weather.day} size={62} />
                  </div>
                  <div className="weather-details">
                    <span>体感 {value(weather.apparent)}</span>
                    <span>
                      <Droplets size={14} />
                      {value(weather.humidity, '%')}
                    </span>
                    <span>
                      <Wind size={14} />
                      {value(weather.wind, ' km/h')}
                    </span>
                  </div>
                  <small className="weather-update">
                    {weather.stale ? '上次天气 · 网络或数据暂未更新' : '天气更新'}{' '}
                    {new Intl.DateTimeFormat('zh-CN', {
                      timeZone: weather.timezone,
                      month: 'numeric',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    }).format(weather.at)}
                  </small>
                </>
              ) : (
                <p className="weather-hint">天气暂不可用，请稍后刷新。</p>
              )}
            </section>
            {error && (
              <p className="inline-error" role="alert">
                {error}
              </p>
            )}
            {!!weather?.days.length && (
              <section className="weather-forecast">
                <h3>未来五天</h3>
                {weather.days.map((day) => (
                  <div key={day.at}>
                    <span>
                      {new Intl.DateTimeFormat('zh-CN', {
                        timeZone: weather.timezone,
                        month: 'numeric',
                        day: 'numeric',
                        weekday: 'short',
                      }).format(day.at)}
                    </span>
                    <WeatherIcon code={day.code} />
                    <span>
                      {value(day.low)} / {value(day.high)}
                    </span>
                    <small>{day.rain === null ? '—' : `${day.rain}%`} 降水</small>
                  </div>
                ))}
              </section>
            )}
          </>
        ) : (
          <div className="weather-empty">
            <MapPin size={35} />
            <h3>把城市的天气放在手边</h3>
            <p>搜索并选择城市后自动保存，随时点击侧栏天气查看。</p>
          </div>
        )}
        <p className="weather-attribution">
          天气：Open-Meteo · 地名：GeoNames
          <br />
          预报与室内传感器读数独立，仅供日常参考。只发送所选城市的公开坐标，不使用设备定位。
        </p>
      </div>
    </aside>
  );
}
