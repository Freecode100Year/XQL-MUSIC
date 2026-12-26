// Wikimedia Commons audio search, shared by the browser and the Pages Function.
// Commons often refuses requests from Cloudflare's shared egress IPs, so the
// browser asks Commons itself (CORS via origin=*) and falls back to the Function.
import { isTooShort, toSeconds } from './duration';

export const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';
export const PLAYABLE_MIMES = /^(audio\/|application\/ogg$)/i;

export function commonsSearchQuery(keyword: string, page: number, limit: number): string {
  return new URLSearchParams({
    action: 'query', format: 'json', origin: '*', generator: 'search', gsrsearch: `filetype:audio ${keyword}`, gsrnamespace: '6',
    gsrlimit: String(limit), gsroffset: String((page - 1) * limit), prop: 'imageinfo',
    iiprop: 'url|mime|size|extmetadata',
  }).toString();
}

function plainText(value: unknown): string {
  return String(value || '').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
}

function metadataValue(item: any, key: string): string {
  return plainText(item?.imageinfo?.[0]?.extmetadata?.[key]?.value);
}

export function toTrack(page: any) {
  const info = page?.imageinfo?.[0];
  const mime = String(info?.mime || '');
  if (!Number.isInteger(page?.pageid) || !PLAYABLE_MIMES.test(mime) || !info?.url) return null;
  // Commons files are served from upload.wikimedia.org with open CORS, so the
  // browser can play them straight away without another lookup.
  let audioUrl = '';
  try { if (new URL(String(info.url)).hostname === 'upload.wikimedia.org') audioUrl = String(info.url); } catch {}
  const license = metadataValue(page, 'LicenseShortName') || metadataValue(page, 'UsageTerms') || 'Wikimedia Commons';
  return {
    id: String(page.pageid),
    name: String(page.title || 'Untitled').replace(/^File:/i, ''),
    artist: metadataValue(page, 'Artist') || metadataValue(page, 'Author') || 'Wikimedia Commons',
    license,
    audioUrl,
    duration: toSeconds(info.duration),
  };
}

export function commonsSearchResult(result: any): { data: any[]; hasMore: boolean } {
  const pages = Object.values(result?.query?.pages || {}) as any[];
  const data = pages.map(toTrack).filter((track) => track && !isTooShort(track.duration)).sort((a: any, b: any) => a.name.localeCompare(b.name));
  // Commons sends a continue block while more results remain.
  return { data, hasMore: Boolean(result?.continue) };
}
