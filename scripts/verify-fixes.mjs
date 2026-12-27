// Regression checks for the 2026-10 audit fixes: proxy content and redirects,
// paging cursors, parameter parsing, storage, cache size and LRC parsing.
// Loads the real TypeScript sources (transpiled in memory); upstream fetches
// are replaced by fixed responses, so this needs no network.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import ts from 'typescript';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const loaded = new Map();
async function load(file) {
  const full = path.resolve(root, file);
  if (loaded.has(full)) return loaded.get(full);
  let code = ts.transpileModule(fs.readFileSync(full, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  // Resolve relative imports to transpiled copies.
  const deps = [...code.matchAll(/from '(\.[^']+)'/g)].map((m) => m[1]);
  for (const dep of deps) {
    const target = ['.ts', '.tsx', '/index.ts'].map((ext) => path.resolve(path.dirname(full), dep + ext)).find(fs.existsSync);
    const mod = await load(path.relative(root, target));
    code = code.replaceAll(`from '${dep}'`, `from '${mod.__url}'`);
  }
  const url = 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
  const mod = { ...(await import(url)), __url: url };
  loaded.set(full, mod);
  return mod;
}

let failures = 0;
async function test(name, fn) {
  try { await fn(); console.log('PASS:', name); } catch (e) { failures++; console.error('FAIL:', name, '-', e.message); }
}

// fetch double: each call takes the next scripted response.
let script = [];
const calls = [];
globalThis.fetch = async (url, init = {}) => {
  calls.push({ url: String(url), init });
  const next = script.shift();
  if (!next) throw new Error('unexpected fetch ' + url);
  return typeof next === 'function' ? next(String(url), init) : next;
};
const respond = (body, status = 200, headers = {}) => new Response(body, { status, headers });
const get = (handler, url, headers = {}) => handler({ request: new Request(url, { headers }) });

const proxy = await load('functions/api/audio-proxy.ts');

await test('proxy passes audio through with safe headers', async () => {
  script = [respond('ID3', 206, { 'Content-Type': 'audio/mpeg', 'Content-Range': 'bytes 0-2/3' })];
  const r = await get(proxy.onRequestGet, 'https://x/api/audio-proxy?url=' + encodeURIComponent('https://ccmixter.org/a.mp3'), { Range: 'bytes=0-2' });
  assert.equal(r.status, 206);
  assert.equal(r.headers.get('Content-Type'), 'audio/mpeg');
  assert.match(r.headers.get('Content-Security-Policy'), /sandbox/);
  assert.equal(r.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(calls.at(-1).init.headers.Range, 'bytes=0-2');
  assert.equal(calls.at(-1).init.redirect, 'manual');
});

await test('proxy refuses HTML, SVG and script from upstream (F01)', async () => {
  for (const type of ['text/html; charset=utf-8', 'image/svg+xml', 'application/javascript', 'text/plain']) {
    script = [respond('<script>alert(1)</script>', 200, { 'Content-Type': type })];
    const r = await get(proxy.onRequestGet, 'https://x/api/audio-proxy?url=' + encodeURIComponent('https://archive.org/x'));
    assert.equal(r.status, 415, type);
    assert.doesNotMatch(await r.text(), /script/);
  }
});

await test('proxy error pages are not passed on', async () => {
  script = [respond('<html>not found</html>', 404, { 'Content-Type': 'text/html' })];
  const r = await get(proxy.onRequestGet, 'https://x/api/audio-proxy?url=' + encodeURIComponent('https://archive.org/x'));
  assert.equal(r.status, 404);
  assert.equal(r.headers.get('Content-Type'), 'text/plain; charset=utf-8');
});

await test('proxy checks every redirect hop (F02)', async () => {
  script = [respond(null, 302, { Location: 'https://evil.example/page' })];
  let r = await get(proxy.onRequestGet, 'https://x/api/audio-proxy?url=' + encodeURIComponent('https://archive.org/x'));
  assert.equal(r.status, 403);
  script = [respond(null, 302, { Location: 'https://ia800.us.archive.org/f.mp3' }), respond('ID3', 200, { 'Content-Type': 'audio/mpeg' })];
  r = await get(proxy.onRequestGet, 'https://x/api/audio-proxy?url=' + encodeURIComponent('https://archive.org/download/x/f.mp3'));
  assert.equal(r.status, 200);
  for (const bad of ['http://169.254.169.254/latest', 'https://127.0.0.1/x', 'https://localhost/x', 'https://[::1]/x', 'https://archive.org:8443/x', 'ftp://archive.org/x']) {
    script = [respond(null, 302, { Location: bad })];
    r = await get(proxy.onRequestGet, 'https://x/api/audio-proxy?url=' + encodeURIComponent('https://archive.org/x'));
    assert.equal(r.status, 403, bad);
  }
});

await test('Audius may hand off to its content nodes', async () => {
  script = [respond(null, 302, { Location: 'https://creatornode.example-operator.net/tracks/stream/abc' }), respond('ID3', 200, { 'Content-Type': 'audio/mpeg' })];
  const r = await get(proxy.onRequestGet, 'https://x/api/audio-proxy?url=' + encodeURIComponent('https://api.audius.co/v1/tracks/1/stream'));
  assert.equal(r.status, 200);
});

await test('redirect chains are limited', async () => {
  script = Array.from({ length: 10 }, (_, i) => respond(null, 302, { Location: `https://archive.org/${i}` }));
  const r = await get(proxy.onRequestGet, 'https://x/api/audio-proxy?url=' + encodeURIComponent('https://archive.org/x'));
  assert.equal(r.status, 508);
  script = [];
});

const { intParam } = await load('shared/params.ts');
await test('parameters never reach upstream as NaN (F12)', () => {
  assert.equal(intParam('no', 1, 1, 500), 1);
  assert.equal(intParam('-5', 1, 1, 500), 1);
  assert.equal(intParam('3abc', 1, 1, 500), 1);
  assert.equal(intParam('', 12, 1, 60), 12);
  assert.equal(intParam(null, 12, 1, 60), 12);
  assert.equal(intParam('0', 1, 1, 500), 1);
  assert.equal(intParam('999999', 1, 1, 500), 500);
  assert.equal(intParam(' 7 ', 1, 1, 500), 7);
});

const openverse = await load('functions/api/openverse.ts');
await test('Openverse reports more pages from page_count (F04)', async () => {
  const results = Array.from({ length: 20 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, url: 'https://a/b.mp3', title: 't' + i }));
  script = [respond(JSON.stringify({ results, page_count: 5 }), 200, { 'Content-Type': 'application/json' })];
  let r = await (await get(openverse.onRequestGet, 'https://x/api/openverse?action=search&keyword=a&page=1&limit=60')).json();
  assert.equal(r.data.length, 20); assert.equal(r.hasMore, true);
  assert.match(calls.at(-1).url, /page_size=20/);
  script = [respond(JSON.stringify({ results, page_count: 5 }), 200)];
  r = await (await get(openverse.onRequestGet, 'https://x/api/openverse?action=search&keyword=a&page=5&limit=60')).json();
  assert.equal(r.hasMore, false);
  script = [respond(JSON.stringify({ results: [], page_count: 0 }), 200)];
  await get(openverse.onRequestGet, 'https://x/api/openverse?action=search&keyword=a&page=no&limit=no');
  assert.doesNotMatch(calls.at(-1).url, /NaN/);
});

const audius = await load('functions/api/audius.ts');
await test('Audius pages continue where the last one stopped (F06)', async () => {
  const tracks = Array.from({ length: 300 }, (_, i) => ({ id: 't' + i, title: 'T' + i, user: { name: 'u' }, is_streamable: i >= 10 }));
  const upstream = (url) => {
    const u = new URL(url);
    const offset = Number(u.searchParams.get('offset')), limit = Number(u.searchParams.get('limit'));
    return respond(JSON.stringify({ data: tracks.slice(offset, offset + limit) }), 200);
  };
  script = [upstream];
  const first = await (await get(audius.onRequestGet, 'https://x/api/audius?action=search&keyword=a&page=1&limit=60')).json();
  script = [upstream];
  const second = await (await get(audius.onRequestGet, `https://x/api/audius?action=search&keyword=a&page=2&limit=60&offset=${first.nextOffset}`)).json();
  const ids = [...first.data, ...second.data].map((t) => t.id);
  assert.equal(new Set(ids).size, 120, 'no overlap');
  assert.equal(ids[0], 't10'); assert.equal(ids.at(-1), 't129'); assert.equal(first.hasMore, true);
});

const { parseLyrics } = await load('src/utils/format.ts');
await test('LRC lines with several time tags (F14)', () => {
  const lines = parseLyrics('[ar:Someone]\n[00:10.00][00:20.50]chorus\n[00:15.00]verse\n[00:30]\n[01:02.5]end');
  assert.deepEqual(lines.map((l) => [l.time, l.text]), [[10, 'chorus'], [15, 'verse'], [20.5, 'chorus'], [62.5, 'end']]);
  assert.equal(parseLyrics('[offset:+500]\n[00:10.00]a')[0].time, 9.5);
});

const { requestCache } = await load('src/utils/cache.ts');
await test('the request cache has a hard size limit (F13)', () => {
  for (let i = 0; i < 1000; i++) requestCache.set('k' + i, i, 60_000);
  assert.ok(requestCache.cache.size <= 300, `size ${requestCache.cache.size}`);
  assert.equal(requestCache.get('k999'), 999);
  assert.equal(requestCache.get('k0'), null);
});

// storage with a fake localStorage that can be broken on demand
const store = new Map(); let broken = false;
globalThis.localStorage = {
  getItem: (k) => { if (broken) throw new DOMException('denied', 'SecurityError'); return store.has(k) ? store.get(k) : null; },
  setItem: (k, v) => { if (broken) throw new DOMException('full', 'QuotaExceededError'); store.set(k, String(v)); },
  removeItem: (k) => { if (broken) throw new DOMException('denied', 'SecurityError'); store.delete(k); },
};
const storage = await load('src/utils/storage.ts');
await test('damaged or blocked storage does not break the player (F11)', () => {
  store.set('xql_search_history', '{}');
  storage.addSearchHistory('a');
  assert.deepEqual(storage.getSearchHistory(), ['a']);
  store.set('xql_search_history', JSON.stringify(['x', 3, null, 'y']));
  assert.deepEqual(storage.getSearchHistory(), ['x', 'y']);
  store.set('xql_volume', 'NaN'); assert.equal(storage.getVolume(), 0.8);
  store.set('xql_volume', '7'); assert.equal(storage.getVolume(), 1);
  store.set('xql_eq_gains', JSON.stringify(Array(31).fill('3'))); assert.equal(storage.getEqGains(), null);
  store.set('xql_eq_gains', JSON.stringify(Array(31).fill(99))); assert.equal(storage.getEqGains()[0], 20);
  store.set('xql_play_mode', 'bogus'); assert.equal(storage.getPlayMode(), 'sequential');
  broken = true;
  assert.equal(storage.getRegisteredUsername(), null);
  assert.deepEqual(storage.getSearchHistory(), []);
  storage.addSearchHistory('b');
  storage.setVolume(0.5);
  assert.equal(storage.getVolume(), 0.8);
  broken = false;
});

const search = await load('functions/api/search.ts');
await test('standard search normalizes malformed paging before calling upstream', async () => {
  for (const query of ['page=abc&limit=abc', 'page=-5&limit=3oops', 'page=0&limit=0', 'page=999999&limit=999999']) {
    script = [respond(JSON.stringify({ result: { songs: [] } }))];
    await get(search.onRequestGet, 'https://x/api/search?keyword=piano&type=wy&' + query);
    const upstream = new URL(calls.at(-1).url);
    const expectedLimit = query.includes('999999') ? '60' : query.includes('limit=0') ? '1' : '12';
    assert.equal(upstream.searchParams.get('limit'), expectedLimit);
    assert.equal(upstream.searchParams.get('offset'), query.includes('999999') ? String(499 * 60) : '0');
  }
});
await test('empty standard search does not call upstream', async () => {
  const before = calls.length;
  const r = await get(search.onRequestGet, 'https://x/api/search?keyword=%20%20&type=wy');
  assert.equal((await r.json()).code, 0);
  assert.equal(calls.length, before);
});

const { toSeconds, isTooShort } = await load('shared/duration.ts');
await test('lengths are read in every format the sources use', () => {
  assert.equal(toSeconds('3:49'), 229); assert.equal(toSeconds('1:02:03'), 3723);
  assert.equal(toSeconds('153.68'), 153.68); assert.equal(toSeconds(438.6), 438.6);
  for (const unknown of [undefined, null, '', 0, NaN, Infinity, 'n/a', {}]) {
    assert.equal(toSeconds(unknown), undefined); assert.equal(isTooShort(unknown), false);
  }
  assert.equal(isTooShort(59.9), true); assert.equal(isTooShort('0:59'), true);
  assert.equal(isTooShort(60), false); assert.equal(isTooShort('1:00'), false);
});

const json = (value, status = 200) => respond(JSON.stringify(value), status);
const searchBy = async (handler, query) => (await get(handler, 'https://x/api/s?action=search&keyword=a&' + query)).json();
const names = (r) => r.data.map((item) => item.name);
await test('tracks under a minute are left out of every source that gives a length', async () => {
  script = [json({ result: { songs: [{ id: 1, name: 'short', duration: 59000 }, { id: 2, name: 'long', duration: 60000 }, { id: 3, name: 'unknown' }] } })];
  let r = await searchBy(search.onRequestGet, 'type=wy&limit=3');
  assert.deepEqual(names(r), ['long', 'unknown']);
  assert.equal(r.data[0].duration, 60); assert.equal(r.hasMore, true, 'a thinned page does not end the list');

  script = [json({ data: [{ id: 'a', title: 'short', duration: 30 }, { id: 'b', title: 'long', duration: 200 }] })];
  r = await searchBy(audius.onRequestGet, 'limit=1');
  assert.deepEqual(names(r), ['long']); assert.equal(r.nextOffset, 2);

  const uuid = (n) => `00000000-0000-4000-8000-00000000000${n}`;
  script = [json({ page_count: 2, results: [{ id: uuid(1), url: 'https://a/b', title: 'short', duration: 41000 }, { id: uuid(2), url: 'https://a/b', title: 'long', duration: 75000 }] })];
  r = await searchBy(openverse.onRequestGet, 'limit=20');
  assert.deepEqual(names(r), ['long']); assert.equal(r.hasMore, true);

  const openaudio = await load('functions/api/openaudio.ts');
  const cc0 = { license: 'cc0-1.0', content_category: 'music', is_playable: true };
  script = [json({ results: [{ ...cc0, id: 1, title: 'short', uploads: [{ duration: 12 }] }, { ...cc0, id: 2, title: 'long', uploads: [{ duration: 120 }] }], count: 2 })];
  assert.deepEqual(names(await searchBy(openaudio.onRequestGet, 'limit=2')), ['long']);
});

const wikimedia = await load('functions/api/wikimedia.ts');
await test('Wikimedia: short files dropped, busy search retried, then reported', async () => {
  const file = (pageid, title, duration) => ({ pageid, title: 'File:' + title, imageinfo: [{ mime: 'audio/ogg', url: 'https://u/x.ogg', duration }] });
  const busy = () => json({ error: { code: 'cirrussearch-too-busy-error' } });
  script = [busy(), json({ query: { pages: { 1: file(1, 'short', 8.5), 2: file(2, 'long', 90) } } })];
  assert.deepEqual(names(await searchBy(wikimedia.onRequestGet, 'limit=2')), ['long']);
  script = [busy(), busy()];
  assert.equal((await searchBy(wikimedia.onRequestGet, 'limit=2')).code, 0);
});

const ccmixter = await load('functions/api/ccmixter.ts');
await test('ccMixter: lengths from the query API, the feed as fallback, pages of 15', async () => {
  const item = (n, ps) => ({ file_page_url: 'https://ccmixter.org/files/u/' + n, upload_name: 't' + n, files: [{ download_url: 'https://ccmixter.org/content/t.mp3', file_format_info: { mime_type: 'audio/mpeg', ps } }] });
  script = [json([item(1, '0:31'), item(2, '3:49')])];
  assert.deepEqual(names(await searchBy(ccmixter.onRequestGet, 'limit=60')), ['t2']);
  const feed = '<item><title>x</title><guid>https://ccmixter.org/files/u/1</guid><enclosure url="https://ccmixter.org/a.mp3" type="audio/mpeg"></enclosure></item>'.repeat(15);
  script = [respond('bad gateway', 502), respond(feed)];
  const r = await searchBy(ccmixter.onRequestGet, 'limit=60&page=2');
  assert.equal(r.data.length, 15); assert.equal(r.hasMore, true);
  assert.match(calls.at(-1).url, /limit=15&offset=15/);
});

const archive = await load('functions/api/archive.ts');
await test('Internet Archive plays the first file of a minute or more', async () => {
  const mp3 = (name, length) => ({ name, format: 'VBR MP3', length });
  const song = async (files) => { script = [json({ files })]; return (await get(archive.onRequestGet, 'https://x/api/archive?action=song&id=item')).json(); };
  assert.match((await song([mp3('intro.mp3', '12.5'), mp3('song.mp3', '3:20')])).data.url, /song\.mp3$/);
  assert.equal((await song([mp3('intro.mp3', '12.5')])).code, 0);
});


// Custom sources: config checks, JSON paths, mapping, signed streams, password.
const custom = await load('shared/custom.ts');
const customServer = await load('shared/custom-server.ts');
const customApi = await load('functions/api/custom.ts');
const customAdmin = await load('functions/api/custom-admin.ts');
const goodSource = {
  id: 'demo', name: 'Demo', headers: { Referer: 'https://api.example.com/' },
  search: { url: 'https://api.example.com/s?q={keyword}&p={page}', list: 'data.songs', fields: { id: 'id', name: 'title', artist: 'ar.*.name', pic: 'al.pic', duration: 'dt', url: 'mp3' }, durationUnit: 'ms' },
};
function memoryKV() {
  const store = new Map();
  return { get: async (k, type) => { const v = store.get(k); return v == null ? null : type === 'json' ? JSON.parse(v) : v; }, put: async (k, v) => { store.set(k, v); }, store };
}

await test('custom: config is checked and cleaned', async () => {
  assert.equal(typeof custom.validateSource(goodSource), 'object');
  assert.match(custom.validateSource({ ...goodSource, id: 'Bad Id!' }), /编号/);
  assert.match(custom.validateSource({ ...goodSource, search: { ...goodSource.search, url: 'ftp://x/{keyword}' } }), /http/);
  assert.match(custom.validateSource({ ...goodSource, search: { ...goodSource.search, fields: { id: 'id', name: 'title' } } }), /播放地址/);
  assert.match(custom.validateSources([goodSource, goodSource]), /重复/);
  const cleaned = custom.validateSource({ ...goodSource, headers: { 'Bad Header': 'x', Cookie: 'a\r\nb' } });
  assert.deepEqual(cleaned.headers, { Cookie: 'ab' });
});

await test('custom: JSON paths, artist lists, ms durations, templates', async () => {
  const reply = { data: { songs: [
    { id: 7, title: 'Song', ar: [{ name: 'A' }, { name: 'B' }], al: { pic: 'https://img/x.jpg' }, dt: 185000, mp3: 'https://cdn/x.mp3' },
    { id: 8, title: '', ar: [] },
    { id: 9, title: 'Rel', ar: [{ name: 'C' }], al: { pic: 'javascript:alert(1)' }, mp3: '/relative.mp3' },
  ] } };
  const hits = custom.mapHits(custom.validateSource(goodSource), reply);
  assert.equal(hits.length, 2);
  assert.deepEqual(hits[0], { id: '7', name: 'Song', artist: 'A/B', album: '', pic: 'https://img/x.jpg', duration: 185, url: 'https://cdn/x.mp3' });
  assert.equal(hits[1].pic, ''); assert.equal(hits[1].url, '');
  assert.equal(custom.fill('https://x/?q={keyword}&n={page}', { keyword: 'a b&c', page: '2' }, 'url'), 'https://x/?q=a%20b%26c&n=2');
  assert.equal(custom.fill('{"q":"{keyword}"}', { keyword: 'say "hi"' }, 'json'), '{"q":"say \\"hi\\""}');
});

await test('custom: search signs urls; stream refuses unsigned or altered links', async () => {
  const env = { SOURCES: memoryKV(), ADMIN_PASSWORD: '123456' };
  await customServer.saveSources(env, [custom.validateSource(goodSource)]);
  script = [respond(JSON.stringify({ data: { songs: [{ id: 1, title: 'T', ar: [{ name: 'A' }], dt: 120000, mp3: 'https://cdn.example.com/1.mp3' }] } }), 200, { 'Content-Type': 'application/json' })];
  const r = await (await customApi.onRequestGet({ request: new Request('https://x/api/custom?action=search&source=demo&keyword=hi'), env })).json();
  assert.equal(r.code, 1);
  assert.equal(calls.at(-1).url, 'https://api.example.com/s?q=hi&p=1');
  assert.equal(calls.at(-1).init.headers.Referer, 'https://api.example.com/');
  const link = r.data[0].url;
  assert.match(link, /^\/api\/custom\?action=stream&s=demo&u=.*&sig=[0-9a-f]{64}$/);
  script = [respond('ID3', 200, { 'Content-Type': 'audio/mpeg' })];
  const ok = await customApi.onRequestGet({ request: new Request('https://x' + link), env });
  assert.equal(ok.status, 200);
  const forged = link.replace(encodeURIComponent('https://cdn.example.com/1.mp3'), encodeURIComponent('https://evil.example/x.mp3'));
  assert.equal((await customApi.onRequestGet({ request: new Request('https://x' + forged), env })).status, 403);
});

await test('custom admin: wrong password refused, right one lists and saves', async () => {
  const env = { SOURCES: memoryKV(), ADMIN_PASSWORD: '123456' };
  const req = (method, pw, body) => new Request('https://x/api/custom-admin', { method, headers: { 'X-Admin-Password': pw, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  assert.equal((await customAdmin.onRequestGet({ request: req('GET', 'wrong'), env })).status, 401);
  assert.equal((await customAdmin.onRequestGet({ request: new Request('https://x/api/custom-admin'), env })).status, 401);
  const saved = await (await customAdmin.onRequestPut({ request: req('PUT', '123456', { sources: [goodSource] }), env })).json();
  assert.equal(saved.code, 1);
  const listed = await (await customApi.onRequestGet({ request: new Request('https://x/api/custom?action=list'), env })).json();
  assert.deepEqual(listed.data, [{ id: 'demo', name: 'Demo' }]);
  const bad = await customAdmin.onRequestPut({ request: req('PUT', '123456', { sources: [{ id: 'x' }] }), env });
  assert.equal(bad.status, 400);
});

if (failures) process.exitCode = 1;
