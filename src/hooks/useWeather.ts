import { useEffect, useRef, useState } from 'react';
import type { WeatherLocation, WeatherReport } from '../../shared/weather';
import { bridge } from '../bridge';
import { errorMessage } from '../../shared/errors';
import { visiblePoll } from '../lib/visible-poll';

export function useWeather(location?: WeatherLocation) {
  const [weather, setWeather] = useState<WeatherReport | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const refresh = useRef<() => void>(() => {});
  const key = location ? JSON.stringify(location) : '';
  useEffect(() => {
    setWeather(null);
    setError('');
    setBusy(false);
    if (!location) return;
    const polling = visiblePoll({
      interval: 15 * 60_000,
      read: (force) => bridge.weather(location, force),
      onStart: () => {
        setBusy(true);
        setError('');
      },
      onValue: setWeather,
      onError: (cause) => setError(errorMessage(cause)),
      onSettled: () => setBusy(false),
    });
    refresh.current = () => void polling.refresh(true);
    return () => {
      polling.stop();
      refresh.current = () => {};
    };
  }, [key]);
  return {
    weather: weather && JSON.stringify(weather.location) === key ? weather : null,
    error,
    busy,
    reload: () => refresh.current(),
  };
}
