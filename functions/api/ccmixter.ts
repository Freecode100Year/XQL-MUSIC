import { intParam, MAX_KEYWORD, MAX_PAGE } from '../../shared/params';
import { isTooShort, toSeconds } from '../../shared/duration';
const CCMIXTER_POOL = 'https://ccmixter.org/api/pool';
const CCMIXTER_QUERY = 'https://ccmixter.org/api/query';
// The pool feed never returns more than 15 items, whatever limit asks for.
// Paging by a larger number skipped results and ended the list on page one.
const PAGE_SIZE = 15;
const QUERY_TIMEOUT_MS = 4_000;

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify(data), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=300',
    },
  });
}

function decodeXml(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function tagValue(item: string, tag: string): string {
  const match = item.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return match ? decodeXml(match[1]) : '';
}

function attribute(item: string, tag: string, name: string): string {
  const match = item.match(new RegExp(`<${tag}\\b[^>]*\\b${name}="([^"]*)"`, 'i'));
  return match ? decodeXml(match[1]) : '';
}

function licenseLabel(licenseUrl: string): string {
  const match = licenseUrl.match(/creativecommons\.org\/licenses\/([^/]+)\/([\d.]+)/i);
  return match ? `CC ${match[1].toUpperCase()} ${match[2]}` : 'Creative Commons';
}

function parseItems(xml: string) {
  const matches = xml.match(/<item>[\s\S]*?<\/item>/gi) || [];
  return matches.map((item) => ({
    id: tagValue(item, 'guid'),
    name: tagValue(item, 'title'),
    artist: tagValue(item, 'dc:creator'),
    license: licenseLabel(tagValue(item, 'cc:license')),
    pic: attribute(item, 'media:thumbnail', 'url'),
    url: attribute(item, 'enclosure', 'url'),
    mime: attribute(item, 'enclosure', 'type'),
  })).filter((item) => item.id && item.url && /^audio\//i.test(item.mime));
}

async function poolFetch(path: string): Promise<string | null> {
  try {
    const response = await fetch(`${CCMIXTER_POOL}${path}`, {
      headers: { 'User-Agent': 'XQL-MUSIC/2.0 (public CC music player)' },
    });
    return response.ok ? await response.text() : null;
  } catch {
    return null;
  }
}

// The query API gives track lengths, which the pool feed lacks, but it is often
// down; null means use the feed instead.
async function querySearch(keyword: string, limit: number, offset: number): Promise<any[] | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), QUERY_TIMEOUT_MS);
  try {
    const response = await fetch(
      `${CCMIXTER_QUERY}?f=json&search=${encodeURIComponent(keyword)}&limit=${limit}&offset=${offset}`,
      { headers: { 'User-Agent': 'XQL-MUSIC/2.0 (public CC music player)' }, signal: controller.signal },
    );
    const list = response.ok ? await response.json() : null;
    return Array.isArray(list) ? list : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function queryItem(item: any) {
  const files = Array.isArray(item?.files) ? item.files : [];
  const file = files.find((f: any) => /^audio\//i.test(String(f?.file_format_info?.mime_type || '')));
  return {
    id: String(item?.file_page_url || ''),
    name: String(item?.upload_name || ''),
    artist: String(item?.user_real_name || item?.user_name || ''),
    license: licenseLabel(String(item?.license_url || '')),
    pic: '',
    url: String(file?.download_url || ''),
    duration: toSeconds(file?.file_format_info?.ps),
  };
}

export const onRequestGet: PagesFunction = async (context) => {
  const url = new URL(context.request.url);
  const action = url.searchParams.get('action') || 'search';

  if (action === 'search') {
    const keyword = url.searchParams.get('keyword')?.trim().slice(0, MAX_KEYWORD) || '';
    const page = intParam(url.searchParams.get('page'), 1, 1, MAX_PAGE);
    const limit = intParam(url.searchParams.get('limit'), 12, 1, PAGE_SIZE);
    if (!keyword) return jsonResponse({ code: 1, data: [] });

    const offset = (page - 1) * limit;
    const list = await querySearch(keyword, limit, offset);
    if (list) {
      const data = list.map(queryItem)
        .filter((item) => item.id.startsWith('https://ccmixter.org/files/') && item.url && !isTooShort(item.duration));
      return jsonResponse({ code: 1, data, hasMore: list.length >= limit });
    }
    const xml = await poolFetch(
      `/search?query=${encodeURIComponent(keyword)}&type=any&limit=${limit}&offset=${offset}`,
    );
    if (!xml) return jsonResponse({ code: 0, data: [], msg: 'ccMixter search failed' });
    const items = parseItems(xml);
    // ccMixter does not report a total; a full page means there may be more.
    const raw = (xml.match(/<item[\s>]/g) || []).length;
    return jsonResponse({ code: 1, data: items, hasMore: Math.max(raw, items.length) >= limit });
  }

  if (action === 'song') {
    const id = url.searchParams.get('id') || '';
    if (!id.startsWith('https://ccmixter.org/files/')) {
      return jsonResponse({ code: 0, data: null, msg: 'Invalid ccMixter track' });
    }

    const xml = await poolFetch(`/file?guid=${encodeURIComponent(id)}`);
    const track = xml ? parseItems(xml)[0] : undefined;
    return jsonResponse({
      code: track?.url ? 1 : 0,
      data: track ? { url: track.url, pic: track.pic, lrc: '' } : null,
    });
  }

  return jsonResponse({ code: 0, data: null, msg: 'Invalid action' });
};
