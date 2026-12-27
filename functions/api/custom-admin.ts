// Admin side of custom sources, behind the ADMIN_PASSWORD secret.
//   GET                       → every source, enabled or not
//   PUT  { sources }          → replace the whole list
//   POST { source, keyword }  → try a source without saving it
import { validateSource, validateSources } from '../../shared/custom';
import {
  json, loadSources, passwordOk, resolveAudio, resolveLyric, saveSources, searchSource,
  UpstreamError, type CustomEnv,
} from '../../shared/custom-server';

const FAIL_DELAY_MS = 1_000;

async function guard(request: Request, env: CustomEnv): Promise<Response | null> {
  if (!env.ADMIN_PASSWORD || !env.SOURCES) return json({ code: 0, msg: '网站还没有设置管理密码或存储' }, 503);
  if (await passwordOk(env, request.headers.get('X-Admin-Password'))) return null;
  // Slow down guessing.
  await new Promise((resolve) => setTimeout(resolve, FAIL_DELAY_MS));
  return json({ code: 0, msg: '密码不对' }, 401);
}

function preview(raw: any): string {
  const textValue = typeof raw === 'string' ? raw : JSON.stringify(raw, null, 2);
  return (textValue || '').slice(0, 3000);
}

export const onRequestGet: PagesFunction<CustomEnv> = async ({ request, env }) => {
  const denied = await guard(request, env);
  if (denied) return denied;
  return json({ code: 1, data: await loadSources(env) });
};

export const onRequestPut: PagesFunction<CustomEnv> = async ({ request, env }) => {
  const denied = await guard(request, env);
  if (denied) return denied;
  let body: any;
  try { body = await request.json(); } catch { return json({ code: 0, msg: '格式不对' }, 400); }
  const result = validateSources(body?.sources);
  if (typeof result === 'string') return json({ code: 0, msg: result }, 400);
  await saveSources(env, result);
  return json({ code: 1, data: result });
};

export const onRequestPost: PagesFunction<CustomEnv> = async ({ request, env }) => {
  const denied = await guard(request, env);
  if (denied) return denied;
  let body: any;
  try { body = await request.json(); } catch { return json({ code: 0, msg: '格式不对' }, 400); }
  const source = validateSource(body?.source);
  if (typeof source === 'string') return json({ code: 0, msg: source });
  const keyword = String(body?.keyword || '').trim().slice(0, 100);
  if (!keyword) return json({ code: 0, msg: '请输入测试用的关键词' });

  let raw: any = null;
  try {
    const result = await searchSource(env, source, keyword, 1, 10);
    raw = result.raw;
    const first = result.hits[0];
    let play = first?.url ? '搜索结果里带了音频地址' : '';
    let lyric = '';
    if (first && !first.url) {
      try {
        const audio = await resolveAudio(source, first.id);
        play = audio ? `取到了：${audio.slice(0, 200)}` : '没有取到播放地址（检查播放地址和结果路径）';
      } catch (error) {
        play = `取播放地址失败：${error instanceof UpstreamError ? error.message : '出错了'}`;
      }
    }
    if (first && source.lyric) {
      const lrc = await resolveLyric(source, first.id);
      lyric = lrc ? `取到了 ${lrc.split('\n').length} 行` : '没有取到歌词';
    }
    return json({
      code: 1,
      data: {
        count: result.hits.length,
        hits: result.hits.slice(0, 10).map(({ url, ...hit }) => ({ ...hit, hasUrl: Boolean(url) })),
        play, lyric,
        raw: result.hits.length ? '' : preview(raw),
      },
    });
  } catch (error) {
    return json({ code: 0, msg: error instanceof UpstreamError ? error.message : '出错了', raw: preview(raw) });
  }
};
