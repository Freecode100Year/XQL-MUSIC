// NetEase album art by picId. The Meting mirror answers with a 302 to the
// music.126.net image; read only the Location, then ask the CDN for 300px.
const METING = 'https://api.injahow.cn/meting/';
const UPSTREAM_TIMEOUT_MS = 5_000;

function json(data: unknown, cache: string): Response {
  return new Response(JSON.stringify(data), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': cache,
    },
  });
}

export const onRequestGet: PagesFunction = async (context) => {
  const id = new URL(context.request.url).searchParams.get('id') || '';
  if (!/^\d{1,24}$/.test(id)) return json({ url: '' }, 'no-store');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const res = await fetch(`${METING}?type=pic&id=${id}`, { redirect: 'manual', signal: controller.signal });
    const location = res.headers.get('Location') || '';
    const target = new URL(location);
    if (target.protocol !== 'https:' || !target.hostname.endsWith('.music.126.net')) throw new Error('unexpected');
    target.searchParams.set('param', '300y300');
    return json({ url: target.toString() }, 'public, max-age=86400');
  } catch {
    return json({ url: '' }, 'no-store');
  } finally {
    clearTimeout(timeout);
  }
};
