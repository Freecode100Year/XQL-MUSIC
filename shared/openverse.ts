// Openverse search, shared by the browser and the Pages Function.
// Anonymous Openverse callers get only 10 searches a day per IP, so a
// Cloudflare egress IP shared with everyone else runs dry at once (HTTP 429).
// The browser therefore asks Openverse itself (CORS is open) and uses the
// Function only as a fallback.
import { isTooShort } from './duration';

export const OPENVERSE_API = 'https://api.openverse.org/v1/audio/';
export const OPENVERSE_PAGE_SIZE = 20; // anonymous maximum
export const OPENVERSE_SOURCES = new Set(['jamendo', 'freesound']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function openverseSearchQuery(keyword: string, page: number, limit: number, source = ''): string {
  const query = new URLSearchParams({ q: keyword, page: String(page), page_size: String(Math.min(limit, OPENVERSE_PAGE_SIZE)) });
  if (source) query.set('source', source);
  // Leave out Openverse's "shortest" class (under 30 s) upstream, so pages of
  // sound effects do not come back empty; the rest is checked below.
  query.set('length', 'short,medium,long');
  return query.toString();
}

export function openverseLicense(item: any): string {
  const name = String(item?.license || '').toUpperCase();
  const version = String(item?.license_version || '');
  return name ? `CC ${name}${version ? ` ${version}` : ''}` : 'Creative Commons';
}

export interface OpenverseHit {
  id: string;
  name: string;
  artist: string;
  license: string;
  pic: string;
  duration?: number;
  catalogSource: string;
}

export function openverseSearchResult(result: any, page: number, limit: number): { data: OpenverseHit[]; hasMore: boolean } {
  const results = Array.isArray(result?.results) ? result.results : [];
  const data = results
    .filter((item: any) => UUID.test(String(item?.id || '')) && item?.url
      && !(typeof item.duration === 'number' && isTooShort(item.duration / 1000)))
    .map((item: any) => ({
      id: item.id,
      name: item.title || 'Untitled',
      artist: item.creator || item.provider || 'Openverse',
      license: openverseLicense(item),
      pic: item.thumbnail || '',
      duration: typeof item.duration === 'number' ? Math.round(item.duration / 1000) : undefined,
      catalogSource: String(item.source || ''),
    }))
    .slice(0, limit);
  // Openverse says how many pages there are; filtering cannot end the list early.
  const pageCount = Number(result?.page_count);
  const hasMore = Number.isFinite(pageCount) ? page < pageCount : results.length >= limit;
  return { data, hasMore };
}
