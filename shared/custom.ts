// Custom sources: the owner describes a music API on the admin page (request
// templates plus where each field sits in the JSON reply) and the site reads
// it like any built-in source. Nothing here knows any particular service.
//
// Templates may use {keyword} {page} {limit} {offset} {id}; values are
// URL-encoded where they land in a URL and JSON-escaped in a JSON body.

export interface CustomRequest {
  url: string;
  method?: 'GET' | 'POST';
  body?: string;          // template; sent as-is with bodyType's content type
  bodyType?: 'form' | 'json';
}

export interface CustomSource {
  id: string;
  name: string;
  enabled: boolean;
  headers: Record<string, string>;
  search: CustomRequest & {
    list: string;         // path to the array of songs, '' = the reply itself
    fields: {
      id: string; name: string; artist: string;
      album?: string; pic?: string; duration?: string; url?: string;
    };
    durationUnit?: 's' | 'ms';
  };
  play?: CustomRequest & { path?: string };   // no path = the url itself is the audio
  lyric?: CustomRequest & { path?: string };
}

export interface CustomHit {
  id: string;
  name: string;
  artist: string;
  album: string;
  pic: string;
  duration?: number;
  url: string;
}

export const MAX_SOURCES = 30;
const MAX_TEXT = 2000;
const ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function text(value: unknown, max = MAX_TEXT): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function httpUrl(value: unknown): string {
  const raw = text(value);
  if (!raw) return '';
  // Placeholders are not valid URL characters until filled in, so check a sample.
  try {
    const sample = new URL(raw.replace(/\{(\w+)\}/g, '1'));
    return sample.protocol === 'http:' || sample.protocol === 'https:' ? raw : '';
  } catch {
    return '';
  }
}

function request(value: any, extra: string[] = []): any | undefined {
  const url = httpUrl(value?.url);
  if (!url) return undefined;
  const out: any = { url, method: value?.method === 'POST' ? 'POST' : 'GET' };
  if (out.method === 'POST') {
    out.body = text(value?.body);
    out.bodyType = value?.bodyType === 'json' ? 'json' : 'form';
  }
  for (const key of extra) out[key] = text(value?.[key], 200);
  return out;
}

// Returns a clean copy, or a message saying what is wrong.
export function validateSource(raw: any): CustomSource | string {
  const id = text(raw?.id, 32).toLowerCase();
  const name = text(raw?.name, 40);
  if (!ID.test(id)) return '编号只能用小写字母、数字、- 和 _（1–32 个字符）';
  if (!name) return '请填写名称';
  const search = request(raw?.search, ['list']);
  if (!search) return `“${name}”：搜索地址必须是 http 或 https 网址`;
  const f = raw?.search?.fields || {};
  const fields: any = { id: text(f.id, 200), name: text(f.name, 200), artist: text(f.artist, 200) };
  if (!fields.id || !fields.name) return `“${name}”：请填写歌曲编号和歌名所在的字段`;
  for (const key of ['album', 'pic', 'duration', 'url']) {
    const v = text(f[key], 200);
    if (v) fields[key] = v;
  }
  search.fields = fields;
  search.durationUnit = raw?.search?.durationUnit === 'ms' ? 'ms' : 's';
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw?.headers || {}).slice(0, 20)) {
    const key = text(k, 100);
    if (/^[A-Za-z0-9-]+$/.test(key)) headers[key] = text(v, 1000).replace(/[\r\n]/g, '');
  }
  const source: CustomSource = { id, name, enabled: raw?.enabled !== false, headers, search };
  const play = request(raw?.play, ['path']);
  if (play) source.play = play;
  const lyric = request(raw?.lyric, ['path']);
  if (lyric) source.lyric = lyric;
  if (!play && !fields.url) return `“${name}”：请填写播放地址，或在搜索结果里指定音频地址字段`;
  return source;
}

export function validateSources(raw: unknown): CustomSource[] | string {
  if (!Array.isArray(raw)) return '格式不对';
  if (raw.length > MAX_SOURCES) return `最多 ${MAX_SOURCES} 个音源`;
  const out: CustomSource[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const result = validateSource(item);
    if (typeof result === 'string') return result;
    if (seen.has(result.id)) return `编号“${result.id}”重复了`;
    seen.add(result.id);
    out.push(result);
  }
  return out;
}

// "data.songs", "data.list.0.url", "artists.*.name" (* joins every element).
export function pick(value: any, path: string | undefined): any {
  if (!path) return value;
  const parts = path.split('.').filter(Boolean);
  let current: any = value;
  for (let i = 0; i < parts.length; i++) {
    if (current == null) return undefined;
    const part = parts[i];
    if (part === '*') {
      if (!Array.isArray(current)) return undefined;
      const rest = parts.slice(i + 1).join('.');
      return current.map((item) => pick(item, rest)).filter((v) => v != null && v !== '');
    }
    current = current[part];
  }
  return current;
}

function asText(value: any): string {
  if (value == null) return '';
  if (Array.isArray(value)) {
    return value.map((v) => (v && typeof v === 'object' ? v.name ?? v.title ?? '' : v)).filter(Boolean).join('/');
  }
  if (typeof value === 'object') return String(value.name ?? value.title ?? '');
  return String(value);
}

export function fill(template: string, values: Record<string, string>, mode: 'url' | 'json' | 'raw'): string {
  return template.replace(/\{(\w+)\}/g, (whole, key) => {
    if (!(key in values)) return whole;
    const v = values[key];
    if (mode === 'url') return encodeURIComponent(v);
    if (mode === 'json') return JSON.stringify(v).slice(1, -1);
    return v;
  });
}

export function buildRequest(source: CustomSource, req: CustomRequest, values: Record<string, string>): { url: string; init: RequestInit } {
  const headers: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    Accept: 'application/json, text/plain, */*',
    ...source.headers,
  };
  const init: RequestInit = { method: req.method || 'GET', headers, redirect: 'follow' };
  if (req.method === 'POST') {
    if (req.bodyType === 'json') {
      headers['Content-Type'] = 'application/json';
      init.body = fill(req.body || '', values, 'json');
    } else {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      init.body = fill(req.body || '', values, 'url');
    }
  }
  return { url: fill(req.url, values, 'url'), init };
}

export function mapHits(source: CustomSource, reply: any): CustomHit[] {
  const list = pick(reply, source.search.list);
  if (!Array.isArray(list)) return [];
  const f = source.search.fields;
  const hits: CustomHit[] = [];
  for (const item of list) {
    const id = asText(pick(item, f.id));
    const name = asText(pick(item, f.name));
    if (!id || !name) continue;
    const rawDuration = Number(f.duration ? pick(item, f.duration) : NaN);
    const duration = Number.isFinite(rawDuration) && rawDuration > 0
      ? Math.round(source.search.durationUnit === 'ms' ? rawDuration / 1000 : rawDuration)
      : undefined;
    const pic = asText(f.pic ? pick(item, f.pic) : '');
    const url = asText(f.url ? pick(item, f.url) : '');
    hits.push({
      id, name,
      artist: asText(pick(item, f.artist)),
      album: asText(f.album ? pick(item, f.album) : ''),
      pic: /^https?:\/\//.test(pic) ? pic : '',
      duration,
      url: /^https?:\/\//.test(url) ? url : '',
    });
  }
  return hits;
}
