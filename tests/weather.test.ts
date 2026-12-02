import assert from 'node:assert/strict';
import test from 'node:test';
import { WeatherService } from '../electron/weather';
import { validateWeatherLocation, weatherLabel } from '../shared/weather';
import { validateSettings, recoverSettings } from '../electron/validation';
const city = {
  id: 'geonames:1816670',
  name: '北京',
  region: '北京市',
  country: '中国',
  latitude: 39.9075,
  longitude: 116.39723,
  timezone: 'Asia/Shanghai',
};
const epoch = Date.UTC(2026, 9, 20, 5);
const forecast = () => ({
  timezone: 'Asia/Shanghai',
  current_units: {
    time: 'unixtime',
    temperature_2m: '°C',
    relative_humidity_2m: '%',
    wind_speed_10m: 'km/h',
  },
  current: {
    time: epoch / 1000,
    temperature_2m: 12.5,
    relative_humidity_2m: 0,
    apparent_temperature: 9.3,
    weather_code: 2,
    is_day: 1,
    wind_speed_10m: 0,
  },
  daily: {
    time: [epoch / 1000],
    weather_code: [2],
    temperature_2m_max: [13],
    temperature_2m_min: [3],
    precipitation_probability_max: [0],
  },
});
const json = (data: unknown) =>
  new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
test('weather location validation strips extra fields, bounds coordinates and preserves strict settings/repair', () => {
  assert.deepEqual(
    validateWeatherLocation({ ...city, token: 'never serialize', url: 'http://localhost' }),
    city,
  );
  for (const patch of [
    { latitude: Infinity },
    { longitude: 181 },
    { timezone: 'invalid' },
    { name: 'x\nCookie:y' },
    { id: '../secret' },
  ])
    assert.throws(() => validateWeatherLocation({ ...city, ...patch }));
  assert.deepEqual(validateSettings({ weatherLocation: city }).weatherLocation, city);
  assert.deepEqual(
    recoverSettings({ weatherLocation: city, zoom: 99, electricityPrice: 0.72 }).settings
      .weatherLocation,
    city,
  );
  assert.equal(
    recoverSettings({ weatherLocation: { ...city, latitude: 91 }, favoriteIds: ['keep'] }).settings
      .favoriteIds[0],
    'keep',
  );
});
test('public city search validates rows and sends no account headers or destination from user input', async () => {
  let calls = 0;
  const service = new WeatherService(
    async (input, init) => {
      calls++;
      const url = new URL(String(input));
      assert.equal(url.hostname, 'geocoding-api.open-meteo.com');
      assert.equal(url.searchParams.get('name'), '北京');
      assert.equal(init?.credentials, 'omit');
      assert.equal(init?.redirect, 'error');
      assert.ok(!JSON.stringify(init?.headers).match(/cookie|token/i));
      return json({
        results: [
          {
            id: 1816670,
            name: '北京',
            admin1: '北京市',
            country: '中国',
            latitude: city.latitude,
            longitude: city.longitude,
            timezone: city.timezone,
            feature_code: 'PPLC',
          },
          {
            id: 5,
            name: 'unsafe',
            latitude: NaN,
            longitude: 0,
            timezone: 'bad',
            feature_code: 'PPL',
          },
        ],
      });
    },
    () => epoch,
  );
  const [first, second] = await Promise.all([service.search(' 北京 '), service.search('北京')]);
  assert.deepEqual(first, [city]);
  assert.deepEqual(second, [city]);
  assert.equal(calls, 1);
  first[0].name = 'mutated';
  assert.equal((await service.search('北京'))[0].name, '北京');
  await assert.rejects(service.search('a\nsecret'));
  assert.equal(calls, 1);
});
test('weather results use provider units/time and distinguish zero from missing with shared cache', async () => {
  let calls = 0;
  const service = new WeatherService(
    async (input, init) => {
      calls++;
      const url = new URL(String(input));
      assert.equal(url.origin, 'https://api.open-meteo.com');
      assert.equal(url.searchParams.get('timeformat'), 'unixtime');
      assert.equal(url.searchParams.get('forecast_days'), '5');
      assert.equal(init?.credentials, 'omit');
      return json(forecast());
    },
    () => epoch,
  );
  const [a, b] = await Promise.all([service.read(city), service.read(city)]);
  assert.equal(calls, 1);
  assert.equal(a.temperature, 12.5);
  assert.equal(b.humidity, 0);
  assert.equal(a.wind, 0);
  assert.equal(a.days[0].rain, 0);
  assert.equal(a.at, epoch);
  a.temperature = -50;
  assert.equal((await service.read(city)).temperature, 12.5);
  assert.equal(calls, 1);
});
test('a failed refresh retains an explicitly stale sample with its original timestamp and has retry cooldown', async () => {
  let now = epoch,
    calls = 0;
  const service = new WeatherService(
    async () => {
      calls++;
      if (calls > 1) throw new Error('secret response');
      return json(forecast());
    },
    () => now,
  );
  const first = await service.read(city);
  now += 16 * 60_000;
  const failed = await service.read(city);
  assert.equal(failed.stale, true);
  assert.equal(failed.at, first.at);
  assert.equal(failed.fetchedAt, first.fetchedAt);
  const cached = await service.read(city, true);
  assert.equal(cached.stale, true);
  assert.equal(calls, 2);
});
test('malformed units and oversized/redirect-like responses cannot become plausible weather', async () => {
  const units = forecast();
  units.current_units.temperature_2m = 'F';
  await assert.rejects(
    new WeatherService(
      async () => json(units),
      () => epoch,
    ).read(city),
    /天气数据/,
  );
  await assert.rejects(
    new WeatherService(
      async () => new Response('x'.repeat(256001)),
      () => epoch,
    ).read(city),
    /天气服务/,
  );
  await assert.rejects(
    new WeatherService(
      async () => new Response('', { status: 429 }),
      () => epoch,
    ).read(city),
    /天气服务/,
  );
  assert.equal(weatherLabel(null), '天气暂无数据');
  assert.equal(weatherLabel(95), '雷雨');
});
test('weather service bounds simultaneous different lookups and never performs an unbounded search', async () => {
  let finish!: () => void,
    calls = 0;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const service = new WeatherService(
    async () => {
      calls++;
      await gate;
      return json({ results: [] });
    },
    () => epoch,
  );
  const pending = ['aa', 'bb', 'cc', 'dd'].map((name) => service.search(name));
  await assert.rejects(service.search('ee'), /繁忙/);
  assert.equal(calls, 4);
  finish();
  await Promise.all(pending);
});
