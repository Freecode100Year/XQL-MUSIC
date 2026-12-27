import { useState, useRef, useCallback } from 'react';
import { OpenverseSource, Song, StandardPlatform } from '../types';
import { API, CACHE_TTL, SEARCH_DEBOUNCE_MS, DEFAULT_LIMIT, DEFAULT_PLATFORM, PLATFORMS } from '../config';
import { requestCache } from '../utils/cache';
import { addSearchHistory } from '../utils/storage';
import { customIdFromKey, customKey, customSourceName, customSources } from '../customSources';
import { COMMONS_API, commonsSearchQuery, commonsSearchResult } from '../../shared/wikimedia';
import { OPENVERSE_API, OPENVERSE_PAGE_SIZE, openverseSearchQuery, openverseSearchResult } from '../../shared/openverse';

export type SourceStatus = 'idle' | 'loading' | 'ready' | 'error';
type SourceStatusMap = Record<string, SourceStatus>;
// One page of results. hasMore and nextOffset come from the server when the
// source can tell; otherwise a full page is taken to mean there may be more.
type Page = { songs: Song[]; hasMore?: boolean; nextOffset?: number };
// page is the last one read: pages left empty by the length filter are passed over.
type SearchResponse = Page & { statuses: SourceStatusMap; page?: number };

function pageFrom(data: any, songs: Song[]): Page {
  return {
    songs,
    hasMore: typeof data.hasMore === 'boolean' ? data.hasMore : undefined,
    nextOffset: Number.isInteger(data.nextOffset) ? data.nextOffset : undefined,
  };
}

const BUILT_IN_KEYS: string[] = PLATFORMS.filter((platform) => platform.key !== 'all').map((platform) => platform.key);
const sourceKeys = () => [...BUILT_IN_KEYS, ...customSources().map((source) => customKey(source.id))];
const SEARCH_TIMEOUT_MS = 12_000;
const MAX_EMPTY_PAGES = 3;

function deduplicateSongs(songs: Song[]): Song[] {
  const seen = new Map<string, Song>();
  for (const song of songs) {
    const key = `${song.name.toLowerCase().trim()}|${song.artist.toLowerCase().trim()}`;
    if (!seen.has(key)) seen.set(key, song);
  }
  return Array.from(seen.values());
}

function readyStatus(key: string): SourceStatusMap {
  return { [key]: 'ready' };
}

async function searchJson(url: string, signal: AbortSignal): Promise<any> {
  signal.throwIfAborted();
  const controller = new AbortController();
  let timedOut = false;
  const timeout = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, SEARCH_TIMEOUT_MS);
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`Search failed (${response.status})`);
    return await response.json();
  } catch (error) {
    if (timedOut && !signal.aborted) {
      throw new DOMException('Search timed out', 'TimeoutError');
    }
    throw error;
  } finally {
    window.clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
  }
}

async function searchStandard(kw: string, plat: string, pg: number, signal: AbortSignal): Promise<Page> {
  const url = `${API.SEARCH}?keyword=${encodeURIComponent(kw)}&type=${plat}&page=${pg}&limit=${DEFAULT_LIMIT}`;
  const data = await searchJson(url, signal);
  if (data.code !== 1 || !Array.isArray(data.data)) throw new Error(`${plat} search unavailable`);
  return pageFrom(data, data.data.map((item: any) => ({
    id: String(item.id || item.ID),
    name: item.name || item.songname || '',
    artist: item.artist || item.singer || '',
    album: item.album || '',
    pic: item.pic == null ? '' : String(item.pic),
    duration: item.duration,
    source: plat as StandardPlatform,
    sourceType: 'standard' as const,
  })));
}

async function searchAudius(kw: string, pg: number, signal: AbortSignal, offset?: number): Promise<Page> {
  const from = offset === undefined ? '' : `&offset=${offset}`;
  const url = `${API.AUDIUS}?action=search&keyword=${encodeURIComponent(kw)}&page=${pg}&limit=${DEFAULT_LIMIT}${from}`;
  const data = await searchJson(url, signal);
  if (data.code !== 1 || !Array.isArray(data.data)) throw new Error('Audius search unavailable');
  return pageFrom(data, data.data.map((item: any) => ({
    id: String(item.id), name: item.name || '', artist: item.artist || '', album: item.album || '',
    pic: item.pic, duration: item.duration, source: 'au' as const, sourceType: 'audius' as const,
  })));
}

async function searchCcMixter(kw: string, pg: number, signal: AbortSignal): Promise<Page> {
  const url = `${API.CCMIXTER}?action=search&keyword=${encodeURIComponent(kw)}&page=${pg}&limit=${DEFAULT_LIMIT}`;
  const data = await searchJson(url, signal);
  if (data.code !== 1 || !Array.isArray(data.data)) throw new Error('ccMixter search unavailable');
  return pageFrom(data, data.data.map((item: any) => ({
    id: String(item.id), name: item.name || '', artist: item.artist || '',
    album: item.license || 'Creative Commons', pic: item.pic, duration: item.duration,
    source: 'cc' as const, sourceType: 'ccmixter' as const,
  })));
}

async function searchArchive(kw: string, pg: number, signal: AbortSignal): Promise<Page> {
  const url = `${API.ARCHIVE}?action=search&keyword=${encodeURIComponent(kw)}&page=${pg}&limit=${DEFAULT_LIMIT}`;
  const data = await searchJson(url, signal);
  if (data.code !== 1 || !Array.isArray(data.data)) throw new Error('Internet Archive search unavailable');
  return pageFrom(data, data.data.map((item: any) => ({
    id: String(item.id), name: item.name || '', artist: item.artist || 'Internet Archive',
    album: item.license || 'Creative Commons', pic: item.pic,
    source: 'ia' as const, sourceType: 'archive' as const,
  })));
}

const OPENVERSE_CATALOG_BY_PLATFORM: Partial<Record<OpenverseSource, 'jamendo' | 'freesound'>> = {
  jm: 'jamendo',
  fs: 'freesound',
};

function openversePlatform(catalogSource: unknown, requestedPlatform: OpenverseSource): OpenverseSource {
  if (requestedPlatform !== 'ov') return requestedPlatform;
  if (catalogSource === 'jamendo') return 'jm';
  if (catalogSource === 'freesound') return 'fs';
  return 'ov';
}

async function searchOpenverse(
  kw: string,
  pg: number,
  signal: AbortSignal,
  requestedPlatform: OpenverseSource = 'ov',
): Promise<Page> {
  const catalogSource = OPENVERSE_CATALOG_BY_PLATFORM[requestedPlatform] || '';
  // Ask Openverse from the visitor's own browser first: its anonymous search
  // quota is per IP, and the Function's shared Cloudflare IP is always spent.
  let data: any;
  try {
    const direct = await searchJson(`${OPENVERSE_API}?${openverseSearchQuery(kw, pg, OPENVERSE_PAGE_SIZE, catalogSource)}`, signal);
    data = { code: 1, ...openverseSearchResult(direct, pg, OPENVERSE_PAGE_SIZE) };
  } catch (error) {
    if (signal.aborted) throw error;
    const sourceQuery = catalogSource ? `&source=${catalogSource}` : '';
    data = await searchJson(`${API.OPENVERSE}?action=search&keyword=${encodeURIComponent(kw)}&page=${pg}&limit=${OPENVERSE_PAGE_SIZE}${sourceQuery}`, signal);
  }
  if (data.code !== 1 || !Array.isArray(data.data)) throw new Error('Openverse search unavailable');
  return pageFrom(data, data.data.map((item: any) => ({
    id: String(item.id), name: item.name || '', artist: item.artist || 'Openverse',
    album: item.license || 'Creative Commons', pic: item.pic, duration: item.duration,
    source: openversePlatform(item.catalogSource, requestedPlatform), sourceType: 'openverse' as const,
  })));
}

async function searchWikimedia(kw: string, pg: number, signal: AbortSignal): Promise<Page> {
  // Commons often turns away Cloudflare's shared IPs; ask it from the browser first.
  let data: any;
  try {
    const direct = await searchJson(`${COMMONS_API}?${commonsSearchQuery(kw, pg, DEFAULT_LIMIT)}`, signal);
    if (!direct || direct.error) throw new Error('Commons search busy');
    data = { code: 1, ...commonsSearchResult(direct) };
  } catch (error) {
    if (signal.aborted) throw error;
    data = await searchJson(`${API.WIKIMEDIA}?action=search&keyword=${encodeURIComponent(kw)}&page=${pg}&limit=${DEFAULT_LIMIT}`, signal);
  }
  if (data.code !== 1 || !Array.isArray(data.data)) throw new Error('Wikimedia search unavailable');
  return pageFrom(data, data.data.map((item: any) => ({
    id: String(item.id), name: item.name || '', artist: item.artist || 'Wikimedia Commons',
    album: item.license || 'Wikimedia Commons', pic: item.pic, duration: item.duration, audioUrl: item.audioUrl || undefined,
    source: 'wm' as const, sourceType: 'wikimedia' as const,
  })));
}

async function searchOpenAudio(kw: string, pg: number, signal: AbortSignal): Promise<Page> {
  const url = `${API.OPENAUDIO}?action=search&keyword=${encodeURIComponent(kw)}&page=${pg}&limit=${DEFAULT_LIMIT}`;
  const data = await searchJson(url, signal);
  if (data.code !== 1 || !Array.isArray(data.data)) throw new Error('Open.Audio search unavailable');
  return pageFrom(data, data.data.map((item: any) => ({
    id: String(item.id), name: item.name || '', artist: item.artist || 'Open.Audio',
    album: item.license || item.album || 'CC0 1.0', pic: item.pic, duration: item.duration,
    source: 'oa' as const, sourceType: 'openaudio' as const,
  })));
}

async function searchLoc(kw: string, pg: number, signal: AbortSignal): Promise<Page> {
  const endpoint = new URL('https://www.loc.gov/collections/national-jukebox/');
  endpoint.searchParams.set('fo', 'json');
  endpoint.searchParams.set('at', 'results');
  endpoint.searchParams.set('q', kw.slice(0, 100));
  endpoint.searchParams.set('c', String(DEFAULT_LIMIT));
  endpoint.searchParams.set('sp', String(pg));
  endpoint.searchParams.set('dates', '1900/1922');
  const data = await searchJson(endpoint.toString(), signal);
  if (!Array.isArray(data.results)) throw new Error('Library of Congress search unavailable');
  const songs = data.results.map((item: any) => {
    const id = String(item.id || '').match(/\/item\/(jukebox-\d+)/i)?.[1] || '';
    const year = Number(String(item.date || '').match(/^(\d{4})/)?.[1] || 0);
    const formats = Array.isArray(item.online_format) ? item.online_format : [];
    const resources = Array.isArray(item.resources) ? item.resources : [];
    const audioUrl = String(resources.map((resource: any) => resource?.media).find(Boolean) || '');
    const images = Array.isArray(item.image_url) ? item.image_url : [];
    const primary = Array.isArray(item.contributor_primary) ? item.contributor_primary : [];
    const contributors = Array.isArray(item.contributor) ? item.contributor : [];
    let validAudio = false;
    try {
      const parsed = new URL(audioUrl);
      validAudio = parsed.protocol === 'https:' && parsed.hostname === 'tile.loc.gov' && parsed.pathname.startsWith('/streaming-services/');
    } catch {}
    if (!id || year < 1900 || year > 1922 || item.access_restricted === true || !formats.includes('audio') || !validAudio) return null;
    return {
      id, name: item.title || '', artist: String(primary[0] || contributors[0] || 'Library of Congress'),
      album: `Public Domain · ${year}`, pic: String(images[0] || ''), audioUrl,
      source: 'loc' as const, sourceType: 'loc' as const,
    };
  }).filter(Boolean) as Song[];
  return { songs, hasMore: data.results.length >= DEFAULT_LIMIT };
}

async function searchCustom(kw: string, key: string, pg: number, signal: AbortSignal): Promise<Page> {
  const id = customIdFromKey(key) || '';
  const url = `${API.CUSTOM}?action=search&source=${encodeURIComponent(id)}&keyword=${encodeURIComponent(kw)}&page=${pg}&limit=30`;
  const data = await searchJson(url, signal);
  if (data.code !== 1 || !Array.isArray(data.data)) throw new Error('Custom search unavailable');
  const label = customSourceName(key);
  return pageFrom(data, data.data.map((item: any) => ({
    id: String(item.id), name: item.name || '', artist: item.artist || '', album: item.album || '',
    pic: item.pic || '', duration: item.duration, audioUrl: item.url || undefined,
    source: customKey(id), sourceType: 'custom' as const, sourceLabel: label,
  })));
}

async function searchAggregate(kw: string, pg: number, signal: AbortSignal): Promise<SearchResponse> {
  const searches: Array<{ key: string; run: () => Promise<Page> }> = [
    { key: 'wy', run: () => searchStandard(kw, 'wy', pg, signal) },
    { key: 'au', run: () => searchAudius(kw, pg, signal) },
    { key: 'cc', run: () => searchCcMixter(kw, pg, signal) },
    { key: 'ia', run: () => searchArchive(kw, pg, signal) },
    { key: 'ov', run: () => searchOpenverse(kw, pg, signal) },
    { key: 'wm', run: () => searchWikimedia(kw, pg, signal) },
    { key: 'oa', run: () => searchOpenAudio(kw, pg, signal) },
    { key: 'loc', run: () => searchLoc(kw, pg, signal) },
    ...customSources().map((source) => {
      const key = customKey(source.id);
      return { key, run: () => searchCustom(kw, key, pg, signal) };
    }),
  ];
  const results = await Promise.all(searches.map(async ({ key, run }) => {
    try {
      const page = await run();
      return { key, songs: page.songs, hasMore: page.hasMore ?? page.songs.length >= DEFAULT_LIMIT, status: 'ready' as const };
    } catch {
      return { key, songs: [] as Song[], hasMore: false, status: 'error' as const };
    }
  }));
  const statuses = Object.fromEntries(results.map(({ key, status }) => [key, status]));
  const merged: Song[] = [];
  const maxLength = Math.max(0, ...results.map((result) => result.songs.length));
  for (let index = 0; index < maxLength; index++) {
    for (const result of results) {
      if (result.songs[index]) merged.push(result.songs[index]);
    }
  }
  return { songs: deduplicateSongs(merged).slice(0, DEFAULT_LIMIT), hasMore: results.some((result) => result.hasMore), statuses };
}

type PlatformInfo = { key: string; type: string };

async function searchOne(platformInfo: PlatformInfo, kw: string, plat: string, pg: number,
  signal: AbortSignal, offset?: number): Promise<SearchResponse> {
  const statuses = readyStatus(plat);
  switch (platformInfo.type) {
    case 'aggregate': {
      const response = await searchAggregate(kw, pg, signal);
      return response;
    }
    case 'audius': return { ...(await searchAudius(kw, pg, signal, offset)), statuses };
    case 'ccmixter': return { ...(await searchCcMixter(kw, pg, signal)), statuses };
    case 'archive': return { ...(await searchArchive(kw, pg, signal)), statuses };
    case 'openverse': return { ...(await searchOpenverse(kw, pg, signal, plat as OpenverseSource)), statuses };
    case 'wikimedia': return { ...(await searchWikimedia(kw, pg, signal)), statuses };
    case 'openaudio': return { ...(await searchOpenAudio(kw, pg, signal)), statuses };
    case 'loc': return { ...(await searchLoc(kw, pg, signal)), statuses };
    case 'custom': return { ...(await searchCustom(kw, plat, pg, signal)), statuses };
    default: return { ...(await searchStandard(kw, plat, pg, signal)), statuses };
  }
}

export function useSearch() {
  const [results, setResults] = useState<Song[]>([]);
  const [loading, setLoading] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [platform, setPlatform] = useState<string>(DEFAULT_PLATFORM);
  const [hasMore, setHasMore] = useState(false);
  const [sourceStatus, setSourceStatus] = useState<SourceStatusMap>({});
  const abortRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestRef = useRef(0);
  // What the list on screen shows: the query, the last page loaded and where
  // the next page starts. Kept in refs so a burst of scroll events sees the
  // current values, and only advanced once a page has arrived.
  const shownRef = useRef<{ kw: string; plat: string; page: number; nextOffset?: number }>({ kw: '', plat: DEFAULT_PLATFORM, page: 0 });
  const loadingMoreRef = useRef(false);

  // Forget any search in flight or waiting for the debounce.
  const cancelPending = useCallback(() => {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    requestRef.current++;
    abortRef.current?.abort();
    abortRef.current = null;
    loadingMoreRef.current = false;
  }, []);

  const reset = useCallback(() => {
    cancelPending();
    shownRef.current = { kw: '', plat: shownRef.current.plat, page: 0 };
    setResults([]);
    setHasMore(false);
    setLoading(false);
    setSourceStatus({});
  }, [cancelPending]);

  const setLoadingStatuses = useCallback((plat: string) => {
    if (plat === 'all') {
      setSourceStatus(Object.fromEntries(sourceKeys().map((key) => [key, 'loading'])));
    } else {
      setSourceStatus((previous) => ({ ...previous, [plat]: 'loading' }));
    }
  }, []);

  const doSearch = useCallback(async (kw: string, plat: string, pg: number, append = false) => {
    if (!kw.trim()) {
      reset();
      return;
    }
    const platformInfo: PlatformInfo | undefined = customIdFromKey(plat)
      ? (customSources().some((source) => customKey(source.id) === plat) ? { key: plat, type: 'custom' } : undefined)
      : PLATFORMS.find((item) => item.key === plat);
    if (!platformInfo) return;

    cancelPending();
    const requestId = requestRef.current;
    const controller = new AbortController();
    abortRef.current = controller;
    const signal = controller.signal;
    if (append) loadingMoreRef.current = true;
    setLoading(true);
    setLoadingStatuses(plat);
    const offset = append ? shownRef.current.nextOffset : undefined;

    const finish = (response: SearchResponse) => {
      shownRef.current = { kw, plat, page: response.page ?? pg, nextOffset: response.nextOffset };
      setResults((previous) => append ? deduplicateSongs([...previous, ...response.songs]) : response.songs);
      setHasMore(response.hasMore ?? response.songs.length >= DEFAULT_LIMIT);
      setSourceStatus(response.statuses);
    };

    const cacheKey = `search_${plat}_${kw}_${pg}_${offset ?? ''}`;
    const cached = requestCache.get<SearchResponse>(cacheKey);
    if (cached) {
      finish(cached);
      abortRef.current = null;
      loadingMoreRef.current = false;
      setLoading(false);
      return;
    }

    try {
      let page = pg;
      let response = await searchOne(platformInfo, kw, plat, page, signal, offset);
      while (requestId === requestRef.current && !response.songs.length && response.hasMore && page - pg < MAX_EMPTY_PAGES) {
        page++;
        response = await searchOne(platformInfo, kw, plat, page, signal, response.nextOffset);
      }
      if (requestId !== requestRef.current) return;
      response = { ...response, page };
      requestCache.set(cacheKey, response, CACHE_TTL.SEARCH);
      finish(response);
      addSearchHistory(kw);
    } catch (error: any) {
      if (requestId !== requestRef.current || error?.name === 'AbortError') return;
      if (!append) {
        shownRef.current = { kw, plat, page: 0 };
        setResults([]);
        setHasMore(false);
      }
      // A failed next page keeps hasMore, so scrolling retries the same page.
      setSourceStatus(plat === 'all'
        ? Object.fromEntries(sourceKeys().map((key) => [key, 'error']))
        : { [plat]: 'error' });
    } finally {
      if (requestId === requestRef.current) {
        abortRef.current = null;
        loadingMoreRef.current = false;
        setLoading(false);
      }
    }
  }, [cancelPending, reset, setLoadingStatuses]);

  const search = useCallback((kw: string, plat?: string) => {
    const nextPlatform = plat || platform;
    setKeyword(kw);
    if (plat) setPlatform(plat);
    cancelPending();
    if (!kw.trim()) {
      reset();
      return;
    }
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      doSearch(kw, nextPlatform, 1);
    }, SEARCH_DEBOUNCE_MS);
  }, [platform, cancelPending, reset, doSearch]);

  const searchImmediate = useCallback((kw: string, plat?: string) => {
    const nextPlatform = plat || platform;
    setKeyword(kw);
    if (plat) setPlatform(plat);
    doSearch(kw, nextPlatform, 1);
  }, [platform, doSearch]);

  const loadMore = useCallback(() => {
    const shown = shownRef.current;
    // One page at a time, and never on top of a new search still loading.
    if (loadingMoreRef.current || abortRef.current || !shown.kw || shown.page < 1) return;
    doSearch(shown.kw, shown.plat, shown.page + 1, true);
  }, [doSearch]);

  const changePlatform = useCallback((nextPlatform: string) => {
    setPlatform(nextPlatform);
    if (keyword.trim()) doSearch(keyword, nextPlatform, 1);
    else cancelPending();
  }, [keyword, cancelPending, doSearch]);

  const clear = useCallback(() => {
    setKeyword('');
    reset();
  }, [reset]);

  return {
    results, loading, keyword, platform, hasMore, sourceStatus,
    search, searchImmediate, loadMore, changePlatform, setKeyword, clear,
  };
}
