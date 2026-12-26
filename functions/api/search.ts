import { intParam, MAX_PAGE, MAX_KEYWORD } from '../../shared/params';
import { isTooShort } from '../../shared/duration';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const NETEASE_SEARCH = 'https://music.163.com/api/search/get';
const UPSTREAM_TIMEOUT_MS = 5_000;

// Kuwo and QQ were removed: they still return search hits upstream but no
// longer hand back a playable url. JOOX was removed on 2026-12-26: it was only
// reachable through GD Studio, which is down for good (HTTP 521).
const SOURCE_MAP: Record<string, string> = {
  wy: 'netease',
};

async function fetchWithTimeout(url: string, headers: Record<string, string>): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    return await fetch(url, { headers, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

async function searchNetEase(keyword: string, page: number, limit: number): Promise<{ data: any[]; hasMore: boolean } | null> {
  try {
    const endpoint = new URL(NETEASE_SEARCH);
    endpoint.searchParams.set('s', keyword);
    endpoint.searchParams.set('type', '1');
    endpoint.searchParams.set('offset', String((page - 1) * limit));
    endpoint.searchParams.set('limit', String(limit));
    const response = await fetchWithTimeout(endpoint.toString(), {
      'User-Agent': UA,
      Referer: 'https://music.163.com/',
      Accept: 'application/json',
    });
    if (!response.ok) return null;
    const payload: any = await response.json();
    const songs = Array.isArray(payload?.result?.songs) ? payload.result.songs : null;
    if (!songs) return null;
    // NetEase gives milliseconds. hasMore counts songs before short ones are
    // dropped, so a thinned page does not end the list.
    const data = songs.filter((item: any) => !isTooShort(Number(item.duration) / 1000)).map((item: any) => ({
      id: item.id,
      name: item.name || '',
      artist: Array.isArray(item.artists) ? item.artists.map((artist: any) => artist?.name).filter(Boolean).join('/') : '',
      album: item.album?.name || '',
      pic: String(item.album?.picId_str || item.album?.picId || ''),
      lyric_id: item.id,
      duration: Number(item.duration) / 1000 || undefined,
      source: 'netease',
    }));
    return { data, hasMore: songs.length >= limit };
  } catch {
    return null;
  }
}

export const onRequestGet: PagesFunction = async (context) => {
  const url = new URL(context.request.url);
  const keyword = (url.searchParams.get('keyword') || '').trim().slice(0, MAX_KEYWORD);
  const type = url.searchParams.get('type') || 'wy';
  const page = intParam(url.searchParams.get('page'), 1, 1, MAX_PAGE);
  const limit = intParam(url.searchParams.get('limit'), 12, 1, 60);

  const empty = () =>
    new Response(JSON.stringify({ code: 0, data: [] }), {
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' },
    });

  // A retired source must stay retired: never quietly fall back to another
  // platform's catalogue for a type we no longer serve.
  const source = SOURCE_MAP[type];
  if (!source || !keyword) return empty();

  const found = await searchNetEase(keyword, page, limit);
  if (!found) return empty();
  return new Response(JSON.stringify({ code: 1, ...found }), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=120',
    },
  });
};
