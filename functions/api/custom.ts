// Public side of custom sources: list names, search, resolve a song, stream.
import { intParam, MAX_KEYWORD, MAX_PAGE } from '../../shared/params';
import { fetchMedia, relayAudio, streamErrorResponse } from '../../shared/stream';
import { isTooShort } from '../../shared/duration';
import {
  json, loadSources, resolveAudio, resolveLyric, searchSource, signedStream, streamSignatureOk,
  UpstreamError, type CustomEnv,
} from '../../shared/custom-server';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Range',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
};

export const onRequestOptions: PagesFunction = async () => new Response(null, { status: 204, headers: { ...CORS, 'Access-Control-Max-Age': '86400' } });

export const onRequestGet: PagesFunction<CustomEnv> = async ({ request, env }) => {
  const url = new URL(request.url);
  const action = url.searchParams.get('action') || 'list';
  const sources = (await loadSources(env)).filter((s) => s.enabled);

  if (action === 'list') {
    return json({ code: 1, data: sources.map((s) => ({ id: s.id, name: s.name })) });
  }

  const sourceId = url.searchParams.get('source') || url.searchParams.get('s') || '';
  const source = sources.find((s) => s.id === sourceId);
  if (!source) return action === 'stream'
    ? new Response('Unknown source', { status: 404, headers: CORS })
    : json({ code: 0, data: null, msg: '没有这个音源，或已停用' });

  try {
    if (action === 'search') {
      const keyword = (url.searchParams.get('keyword') || '').trim().slice(0, MAX_KEYWORD);
      const page = intParam(url.searchParams.get('page'), 1, 1, MAX_PAGE);
      const limit = intParam(url.searchParams.get('limit'), 30, 1, 60);
      if (!keyword) return json({ code: 1, data: [], hasMore: false });
      const { hits } = await searchSource(env, source, keyword, page, limit);
      const data = hits.filter((hit) => !isTooShort(hit.duration));
      return json({ code: 1, data, hasMore: hits.length >= limit });
    }

    if (action === 'song') {
      const id = (url.searchParams.get('id') || '').slice(0, 500);
      if (!id) return json({ code: 0, data: null, msg: '缺少歌曲编号' });
      const fast = url.searchParams.get('fast') === '1';
      const [audio, lrc] = await Promise.all([resolveAudio(source, id), fast ? '' : resolveLyric(source, id)]);
      const stream = audio ? await signedStream(env, source.id, audio) : '';
      return json({ code: stream ? 1 : 0, data: { url: stream, lrc, pic: '' }, msg: stream ? undefined : '没有取到播放地址' });
    }

    if (action === 'lyric') {
      const id = (url.searchParams.get('id') || '').slice(0, 500);
      return json({ code: 1, data: { lrc: id ? await resolveLyric(source, id) : '' } });
    }

    if (action === 'stream') {
      const audioUrl = url.searchParams.get('u') || '';
      const sig = url.searchParams.get('sig') || '';
      if (!(await streamSignatureOk(env, source.id, audioUrl, sig))) {
        return new Response('Bad signature', { status: 403, headers: CORS });
      }
      const headers: Record<string, string> = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        ...source.headers,
      };
      const range = request.headers.get('Range');
      if (range) headers.Range = range;
      try {
        // The address was signed by this site; CDNs may redirect anywhere public.
        const response = await fetchMedia(audioUrl, headers, () => true);
        return relayAudio(response, CORS);
      } catch (error) {
        return streamErrorResponse(error, CORS);
      }
    }
  } catch (error) {
    return json({ code: 0, data: null, msg: error instanceof UpstreamError ? error.message : '出错了' });
  }

  return json({ code: 0, data: null, msg: 'Invalid action' });
};
