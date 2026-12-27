// Server half of custom sources: storage in KV, the admin password check,
// calling the configured API, and signed stream links (so /api/custom never
// relays an address the site did not hand out itself).
import { buildRequest, fill, mapHits, pick, type CustomRequest, type CustomSource } from './custom';
import { isPublicUrl } from './stream';

export interface CustomEnv {
  SOURCES?: KVNamespace;
  ADMIN_PASSWORD?: string;
}

const SOURCES_KEY = 'sources';
const SECRET_KEY = 'stream-secret';
const UPSTREAM_TIMEOUT_MS = 8_000;
const MAX_REPLY_BYTES = 2_000_000;

export const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'no-store',
};

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

export async function loadSources(env: CustomEnv): Promise<CustomSource[]> {
  if (!env.SOURCES) return [];
  const raw = await env.SOURCES.get(SOURCES_KEY, 'json');
  return Array.isArray(raw) ? (raw as CustomSource[]) : [];
}

export async function saveSources(env: CustomEnv, sources: CustomSource[]): Promise<void> {
  if (!env.SOURCES) throw new Error('KV binding SOURCES is missing');
  await env.SOURCES.put(SOURCES_KEY, JSON.stringify(sources));
}

async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

// Constant-time comparison of digests, so the reply time says nothing.
export async function passwordOk(env: CustomEnv, given: string | null): Promise<boolean> {
  if (!env.ADMIN_PASSWORD || !given) return false;
  const [a, b] = await Promise.all([sha256(given), sha256(env.ADMIN_PASSWORD)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function streamKey(env: CustomEnv): Promise<CryptoKey> {
  let secret = env.SOURCES ? await env.SOURCES.get(SECRET_KEY) : null;
  if (!secret) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    secret = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    if (env.SOURCES) await env.SOURCES.put(SECRET_KEY, secret);
  }
  return crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

function hex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function signedStream(env: CustomEnv, sourceId: string, audioUrl: string): Promise<string> {
  const key = await streamKey(env);
  const sig = hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${sourceId}\n${audioUrl}`)));
  return `/api/custom?action=stream&s=${encodeURIComponent(sourceId)}&u=${encodeURIComponent(audioUrl)}&sig=${sig}`;
}

export async function streamSignatureOk(env: CustomEnv, sourceId: string, audioUrl: string, sig: string): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/.test(sig)) return false;
  const key = await streamKey(env);
  const bytes = new Uint8Array(sig.match(/../g)!.map((h) => parseInt(h, 16)));
  return crypto.subtle.verify('HMAC', key, bytes, new TextEncoder().encode(`${sourceId}\n${audioUrl}`));
}

export class UpstreamError extends Error {}

// Calls one configured request and returns the parsed JSON (or the text when
// the reply is not JSON). Redirects are followed by fetch itself.
export async function callUpstream(source: CustomSource, req: CustomRequest, values: Record<string, string>): Promise<{ body: any; finalUrl: string; status: number; contentType: string }> {
  const { url, init } = buildRequest(source, req, values);
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new UpstreamError('地址无效'); }
  if (!isPublicUrl(parsed)) throw new UpstreamError('地址不是公网地址');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const contentType = response.headers.get('Content-Type') || '';
    if (/^(audio|video)\//i.test(contentType)) {
      response.body?.cancel().catch(() => {});
      return { body: null, finalUrl: response.url || url, status: response.status, contentType };
    }
    const textBody = (await response.text()).slice(0, MAX_REPLY_BYTES);
    let body: any = textBody;
    try { body = JSON.parse(textBody.replace(/^\uFEFF/, '')); } catch {
      // JSONP: callback({...})
      const m = textBody.match(/^[\w$.]+\s*\(([\s\S]*)\)\s*;?\s*$/);
      if (m) { try { body = JSON.parse(m[1]); } catch {} }
    }
    if (!response.ok) throw new UpstreamError(`对方返回 HTTP ${response.status}`);
    return { body, finalUrl: response.url || url, status: response.status, contentType };
  } catch (error) {
    if (error instanceof UpstreamError) throw error;
    throw new UpstreamError(controller.signal.aborted ? '对方超时没有回应' : '连接失败');
  } finally {
    clearTimeout(timer);
  }
}

// Search one source and hand back hits whose direct audio urls (if the
// search reply had them) are already turned into signed stream links.
export async function searchSource(env: CustomEnv, source: CustomSource, keyword: string, page: number, limit: number) {
  const values = { keyword, page: String(page), limit: String(limit), offset: String((page - 1) * limit) };
  const { body } = await callUpstream(source, source.search, values);
  const hits = mapHits(source, body);
  const out = await Promise.all(hits.map(async (hit) => ({
    ...hit,
    url: hit.url ? await signedStream(env, source.id, hit.url) : '',
  })));
  return { hits: out, raw: body };
}

// The audio address for one song: from the play request, or '' if none.
export async function resolveAudio(source: CustomSource, id: string): Promise<string> {
  if (!source.play) return '';
  const values = { id };
  if (!source.play.path) {
    return fill(source.play.url, values, 'url');
  }
  const { body, finalUrl, contentType } = await callUpstream(source, source.play, values);
  if (/^(audio|video)\//i.test(contentType)) return finalUrl;
  const found = pick(body, source.play.path);
  const url = typeof found === 'string' ? found.trim() : '';
  return /^https?:\/\//.test(url) ? url : '';
}

export async function resolveLyric(source: CustomSource, id: string): Promise<string> {
  if (!source.lyric) return '';
  try {
    const { body } = await callUpstream(source, source.lyric, { id });
      const found = pick(body, source.lyric.path);
    return typeof found === 'string' ? found.slice(0, 200_000) : '';
  } catch {
    return '';
  }
}
