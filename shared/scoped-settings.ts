import type { Settings } from './types';
import { defaultSettings } from './demo';

export type HomePreferences = Pick<
  Settings,
  'electricityPrice' | 'electricityTariff' | 'favoriteIds'
>;
export interface ScopedPreferences {
  accounts: Record<string, { defaultHomeId: string; initial?: HomePreferences }>;
  homes: Record<string, HomePreferences>;
}
const preferences = (settings: Settings): HomePreferences => ({
  electricityPrice: settings.electricityPrice,
  electricityTariff: settings.electricityTariff,
  favoriteIds: [...settings.favoriteIds],
});
const homeKey = (account: string, home: string) => JSON.stringify([account, home]);

export function selectSettings(settings: Settings, account: string, home = ''): Settings {
  const scopes = structuredClone(
    settings.scopedPreferences ?? {
      accounts: {
        [account]: { defaultHomeId: settings.defaultHomeId, initial: preferences(settings) },
      },
      homes: {},
    },
  );
  const saved = scopes.accounts[account] ?? { defaultHomeId: '' };
  scopes.accounts[account] = saved;
  const key = homeKey(account, home);
  if (home && saved.initial) {
    scopes.homes[key] ??= saved.initial;
    delete saved.initial;
  }
  return {
    ...settings,
    ...preferences(defaultSettings),
    ...(home ? scopes.homes[key] : saved.initial),
    defaultHomeId: saved.defaultHomeId,
    scopedPreferences: scopes,
  };
}

export function captureSettings(settings: Settings, account: string, home: string): Settings {
  const scopes = structuredClone(settings.scopedPreferences ?? { accounts: {}, homes: {} });
  const initial = home ? undefined : scopes.accounts[account]?.initial;
  scopes.accounts[account] = {
    defaultHomeId: settings.defaultHomeId,
    ...(initial && { initial }),
  };
  if (home) scopes.homes[homeKey(account, home)] = preferences(settings);
  return { ...settings, scopedPreferences: scopes };
}
