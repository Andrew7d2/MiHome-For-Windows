import { boundedFetch, type FetchLike } from './protocol/transport';

export interface ReleaseUpdate {
  version: string;
  notes: string;
  url: string;
}

function parts(tag: unknown) {
  if (typeof tag !== 'string' || !/^v?\d{1,5}(?:\.\d{1,5}){3}$/.test(tag)) return;
  return tag.replace(/^v/, '').split('.').map(Number);
}

export async function checkRelease(
  repo: string,
  installed: string,
  fetcher: FetchLike,
): Promise<ReleaseUpdate | undefined> {
  if (!/^[a-z\d-]{1,39}\/[a-z\d_.-]{1,100}$/i.test(repo)) return;
  const version = parts(installed);
  if (!version) return;
  try {
    const { response, body } = await boundedFetch(
      fetcher,
      `https://api.github.com/repos/${repo}/releases/latest`,
      {
        headers: { Accept: 'application/vnd.github+json' },
        credentials: 'omit',
      },
      5000,
      256 * 1024,
    );
    if (!response.ok) return;
    const release = JSON.parse(body);
    const tag = parts(release.tag_name);
    if (!tag || release.draft !== false || release.prerelease !== false) return;
    const difference = tag.map((n, i) => n - version[i]).find((n) => n !== 0);
    if (!difference || difference < 0) return;
    return {
      version: tag.join('.'),
      notes: typeof release.body === 'string' ? release.body.trim().slice(0, 8000) : '',
      url: `https://github.com/${repo}/releases/tag/${encodeURIComponent(release.tag_name)}`,
    };
  } catch {
    // Startup must continue when the public release service is unavailable.
  }
}
