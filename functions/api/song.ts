// NetEase playback, lyrics and nothing else. GD Studio, which used to serve
// urls, covers and lyrics for every source, is gone (HTTP 521 since 2026-12),
// so each piece now comes straight from a service that still answers:
//   url    → Meting mirror (302 to the music.126.net CDN file)
//   lyrics → NetEase's own public lyric endpoint
const METING = 'https://api.injahow.cn/meting/';
const NETEASE_LYRIC = 'https://music.163.com/api/song/lyric';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const UPSTREAM_TIMEOUT_MS = 5_000;

const NETEASE_TYPES = new Set(['wy', 'netease']);

function json(data: unknown, cache = 'public, max-age=600'): Response {
  return new Response(JSON.stringify(data), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': cache,
    },
  });
}

async function neteaseLyric(id: string): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const u = new URL(NETEASE_LYRIC);
    u.searchParams.set('id', id);
    u.searchParams.set('lv', '1');
    u.searchParams.set('tv', '-1');
    const res = await fetch(u.toString(), {
      headers: { 'User-Agent': UA, Referer: 'https://music.163.com/' },
      signal: controller.signal,
    });
    if (!res.ok) return '';
    const data: any = await res.json();
    return typeof data?.lrc?.lyric === 'string' ? data.lrc.lyric : '';
  } catch {
    return '';
  } finally {
    clearTimeout(timeout);
  }
}

export const onRequestGet: PagesFunction = async (context) => {
  const url = new URL(context.request.url);
  const id = url.searchParams.get('id') || '';
  const type = url.searchParams.get('type') || 'wy';
  const fast = url.searchParams.get('fast') === '1';
  if (!NETEASE_TYPES.has(type) || !/^\d{1,20}$/.test(id)) {
    return json({ code: 0, data: null, msg: 'Unsupported source' }, 'no-store');
  }

  const songUrl = `${METING}?type=url&id=${id}`;
  // Playback only needs the stream url; lyrics load separately.
  const lrc = fast ? '' : await neteaseLyric(id);
  return json({ code: 1, data: { url: songUrl, pic: '', lrc, name: '', artist: '', album: '' } });
};
