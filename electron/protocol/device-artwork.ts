// SPDX-License-Identifier: GPL-3.0-or-later
import { deviceIconUrl } from '../../shared/device-icon';
import { boundedFetch, object, parseJson, type FetchLike } from './transport';
import { ProtocolError } from './types';

const PRODUCT = 'https://home.mi.com/cgi-op/api/v1/baike/v2/product';
const MAX_MODELS = 256;
const MAX_CONCURRENT = 3;
export const ARTWORK_CACHE_TTLS = {
  success: 7 * 24 * 60 * 60_000,
  missing: 6 * 60 * 60_000,
  transient: 30_000,
} as const;
interface ArtworkEntry {
  expiresAt: number;
  url?: string;
}
function validModel(model: unknown): model is string {
  return (
    typeof model === 'string' &&
    model.length <= 160 &&
    /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/.test(model)
  );
}

export class ProductArtwork {
  private entries = new Map<string, ArtworkEntry>();
  private requests = new Map<string, Promise<string | undefined>>();
  private active = 0;
  private waiting: (() => void)[] = [];

  constructor(
    private readonly fetcher: FetchLike = globalThis.fetch,
    private readonly now: () => number = Date.now,
  ) {}

  async get(models: string[]): Promise<Record<string, string>> {
    if (!Array.isArray(models) || models.length > MAX_MODELS || !models.every(validModel))
      throw new ProtocolError('设备型号列表无效，无法加载设备图片。', 'validation');
    const result: Record<string, string> = {};
    await Promise.all(
      [...new Set(models)].map(async (model) => {
        const url = await this.lookup(model);
        if (url) result[model] = url;
      }),
    );
    return result;
  }

  private async lookup(model: string): Promise<string | undefined> {
    const cached = this.entries.get(model);
    if (cached && cached.expiresAt > this.now()) return cached.url;
    this.entries.delete(model);
    const existing = this.requests.get(model);
    if (existing) return existing;

    if (this.requests.size >= MAX_MODELS) return;
    const pending = this.load(model);
    this.requests.set(model, pending);
    try {
      return await pending;
    } finally {
      if (this.requests.get(model) === pending) this.requests.delete(model);
    }
  }

  private remember(model: string, ttl: number, url?: string): string | undefined {
    this.entries.delete(model);
    this.entries.set(model, { expiresAt: this.now() + ttl, ...(url ? { url } : {}) });
    while (this.entries.size > MAX_MODELS) this.entries.delete(this.entries.keys().next().value!);
    return url;
  }

  private async slot(): Promise<void> {
    if (this.active < MAX_CONCURRENT) {
      this.active++;
      return;
    }
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.active--;
  }

  private async load(model: string): Promise<string | undefined> {
    await this.slot();
    try {
      const url = new URL(PRODUCT);
      url.searchParams.set('model', model);
      const { response, body } = await boundedFetch(
        this.fetcher,
        url,
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
        },
        12_000,
        1024 * 1024,
      );
      if ([404, 410].includes(response.status))
        return this.remember(model, ARTWORK_CACHE_TTLS.missing);
      if (response.status !== 200) return this.remember(model, ARTWORK_CACHE_TTLS.transient);
      const result = object(parseJson(body));
      if (result.code !== 0) return this.remember(model, ARTWORK_CACHE_TTLS.transient);
      if (result.data === null) return this.remember(model, ARTWORK_CACHE_TTLS.missing);
      const data = object(result.data);

      if (data.model !== model) return this.remember(model, ARTWORK_CACHE_TTLS.transient);
      if (data.realIcon === undefined || data.realIcon === null || data.realIcon === '')
        return this.remember(model, ARTWORK_CACHE_TTLS.missing);
      const icon = deviceIconUrl(data.realIcon);
      return this.remember(
        model,
        icon ? ARTWORK_CACHE_TTLS.success : ARTWORK_CACHE_TTLS.transient,
        icon,
      );
    } catch {
      return this.remember(model, ARTWORK_CACHE_TTLS.transient);
    } finally {
      this.release();
    }
  }
}
