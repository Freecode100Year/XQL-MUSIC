import { fetchMedia, relayAudio, streamErrorResponse } from '../../shared/stream';
import { intParam, MAX_KEYWORD, MAX_PAGE } from '../../shared/params';
import { OPENVERSE_API, OPENVERSE_PAGE_SIZE, OPENVERSE_SOURCES, openverseSearchQuery, openverseSearchResult } from '../../shared/openverse';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OPENVERSE_TIMEOUT_MS = 5_000;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Range',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
};

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify(data), {
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, 'Cache-Control': 'public, max-age=300' },
  });
}

// data is null on failure; status is the HTTP code, or 0 for a timeout.
async function openverseFetch(path: string): Promise<{ data: any | null; status: number }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), OPENVERSE_TIMEOUT_MS);
  try {
    const response = await fetch(`${OPENVERSE_API}${path}`, {
      headers: { 'User-Agent': 'XQL-MUSIC/2.0 (public CC music player)' },
      signal: controller.signal,
    });
    return { data: response.ok ? await response.json() : null, status: response.status };
  } catch {
    return { data: null, status: 0 };
  } finally {
    clearTimeout(timeout);
  }
}

export const onRequestOptions: PagesFunction = async () => new Response(null, {
  status: 204,
  headers: { ...CORS_HEADERS, 'Access-Control-Max-Age': '86400' },
});

export const onRequestGet: PagesFunction = async (context) => {
  const requestUrl = new URL(context.request.url);
  const action = requestUrl.searchParams.get('action') || 'search';

  if (action === 'search') {
    const keyword = requestUrl.searchParams.get('keyword')?.trim().slice(0, MAX_KEYWORD) || '';
    const page = intParam(requestUrl.searchParams.get('page'), 1, 1, MAX_PAGE);
    const limit = intParam(requestUrl.searchParams.get('limit'), 12, 1, OPENVERSE_PAGE_SIZE);
    const source = requestUrl.searchParams.get('source') || '';
    if (!keyword) return jsonResponse({ code: 1, data: [] });
    if (source && !OPENVERSE_SOURCES.has(source)) {
      return jsonResponse({ code: 0, data: [], msg: 'Invalid Openverse source' });
    }

    const { data: result, status } = await openverseFetch(`?${openverseSearchQuery(keyword, page, limit, source)}`);
    if (result === null) {
      return jsonResponse({ code: 0, data: [], msg: `Openverse search failed (${status || 'timeout'})` });
    }
    const { data, hasMore } = openverseSearchResult(result, page, limit);
    return jsonResponse({ code: 1, data, hasMore });
  }

  const id = requestUrl.searchParams.get('id') || '';
  if (!UUID.test(id)) return jsonResponse({ code: 0, data: null, msg: 'Invalid Openverse track' });

  const { data: track } = await openverseFetch(`${encodeURIComponent(id)}/`);
  const audioUrl = String(track?.url || '');
  try {
    const parsed = new URL(audioUrl);
    if (!/^https?:$/.test(parsed.protocol)) throw new Error('Invalid protocol');
  } catch {
    return action === 'stream'
      ? new Response('Audio unavailable', { status: 404, headers: CORS_HEADERS })
      : jsonResponse({ code: 0, data: null, msg: 'Openverse audio unavailable' });
  }

  if (action === 'song') {
    // Resolve through this endpoint so only URLs returned by Openverse are ever fetched.
    return jsonResponse({ code: 1, data: { url: `/api/openverse?action=stream&id=${encodeURIComponent(id)}`, pic: track.thumbnail || '', lrc: '' } });
  }

  if (action === 'stream') {
    try {
      const headers: Record<string, string> = { 'User-Agent': 'XQL-MUSIC/2.0 (public CC music player)' };
      const range = context.request.headers.get('Range');
      if (range) headers.Range = range;
      // Openverse indexes files on many hosts (Jamendo, Freesound, Commons...),
      // so any public host may serve the file; only audio is passed on.
      const response = await fetchMedia(audioUrl, headers, () => true);
      return relayAudio(response, CORS_HEADERS);
    } catch (error) {
      return streamErrorResponse(error, CORS_HEADERS);
    }
  }

  return jsonResponse({ code: 0, data: null, msg: 'Invalid action' });
};
