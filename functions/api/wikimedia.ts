import { intParam, MAX_KEYWORD, MAX_PAGE } from '../../shared/params';
import { isTooShort, toSeconds } from '../../shared/duration';
const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';
const RETRY_DELAY_MS = 800;
const PLAYABLE_MIMES = /^(audio\/|application\/ogg$)/i;

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify(data), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=300',
    },
  });
}

function plainText(value: unknown): string {
  return String(value || '').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
}

function metadataValue(item: any, key: string): string {
  return plainText(item?.imageinfo?.[0]?.extmetadata?.[key]?.value);
}

function toTrack(page: any) {
  const info = page?.imageinfo?.[0];
  const mime = String(info?.mime || '');
  if (!Number.isInteger(page?.pageid) || !PLAYABLE_MIMES.test(mime) || !info?.url) return null;
  const license = metadataValue(page, 'LicenseShortName') || metadataValue(page, 'UsageTerms') || 'Wikimedia Commons';
  return {
    id: String(page.pageid),
    name: String(page.title || 'Untitled').replace(/^File:/i, ''),
    artist: metadataValue(page, 'Artist') || metadataValue(page, 'Author') || 'Wikimedia Commons',
    license,
    duration: toSeconds(info.duration),
  };
}

async function commonsFetch(params: URLSearchParams): Promise<any | null> {
  params.set('format', 'json');
  params.set('origin', '*');
  // Commons reports "search is too busy" as a 200 with an error block. Try once
  // more, then fail, rather than showing it as a search without results.
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    try {
      const response = await fetch(`${COMMONS_API}?${params.toString()}`, {
        headers: { 'User-Agent': 'XQL-MUSIC/2.0 (public CC music player)' },
      });
      const result: any = response.ok ? await response.json() : null;
      if (result && !result.error) return result;
    } catch {}
  }
  return null;
}

export const onRequestGet: PagesFunction = async (context) => {
  const url = new URL(context.request.url);
  const action = url.searchParams.get('action') || 'search';

  if (action === 'search') {
    const keyword = url.searchParams.get('keyword')?.trim().slice(0, MAX_KEYWORD) || '';
    const page = intParam(url.searchParams.get('page'), 1, 1, MAX_PAGE);
    const limit = intParam(url.searchParams.get('limit'), 12, 1, 60);
    if (!keyword) return jsonResponse({ code: 1, data: [] });

    const params = new URLSearchParams({
      action: 'query', generator: 'search', gsrsearch: `filetype:audio ${keyword}`, gsrnamespace: '6',
      gsrlimit: String(limit), gsroffset: String((page - 1) * limit), prop: 'imageinfo',
      iiprop: 'url|mime|size|extmetadata',
    });
    const result = await commonsFetch(params);
    if (!result) return jsonResponse({ code: 0, data: [], msg: 'Wikimedia search failed' });
    const pages = Object.values(result.query?.pages || {}) as any[];
    const data = pages.map(toTrack).filter((track) => track && !isTooShort(track.duration)).sort((a: any, b: any) => a.name.localeCompare(b.name));
    // Commons sends a continue block while more results remain.
    const hasMore = Boolean(result.continue);
    return jsonResponse({ code: 1, data, hasMore });
  }

  if (action === 'song') {
    const id = url.searchParams.get('id') || '';
    if (!/^\d+$/.test(id)) return jsonResponse({ code: 0, data: null, msg: 'Invalid Wikimedia track' });
    const params = new URLSearchParams({ action: 'query', pageids: id, prop: 'imageinfo', iiprop: 'url|mime' });
    const result = await commonsFetch(params);
    const page = Object.values(result?.query?.pages || {})[0] as any;
    const info = page?.imageinfo?.[0];
    const audioUrl = String(info?.url || '');
    try {
      const parsed = new URL(audioUrl);
      if (parsed.hostname !== 'upload.wikimedia.org' || !PLAYABLE_MIMES.test(String(info?.mime || ''))) throw new Error('Invalid audio');
    } catch {
      return jsonResponse({ code: 0, data: null, msg: 'Wikimedia audio unavailable' });
    }
    return jsonResponse({ code: 1, data: { url: audioUrl, lrc: '' } });
  }

  return jsonResponse({ code: 0, data: null, msg: 'Invalid action' });
};
