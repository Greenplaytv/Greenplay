import type {
  SeasonSubtitlesResponse,
  SubtitleTrack,
  SubtitlesSearchResponse,
} from '../types/catalog';

export interface SubtitlesEnv {
  WYZIE_API_KEY?: string;
  TMDB_API_KEY?: string;
  SESSION_SECRET?: string;
}

interface SubtitleProxyTokenPayload {
  url: string;
  lang: string;
  exp: number;
}

interface SubtitleTokenHelpers {
  encryptToken: (payload: object) => Promise<string>;
  decryptToken: <T extends {exp?: number}>(token: string) => Promise<T | null>;
  resolveExternalIds?: (
    itemId: string,
    mediaType: 'movie' | 'series',
  ) => Promise<{imdbId?: string; tmdbId?: string; title?: string; year?: string} | null>;
}

interface WyzieRawSubtitle {
  id?: string | number;
  url?: string;
  language?: string;
  display?: string;
  format?: string;
  isHearingImpaired?: boolean;
  ai?: boolean;
  source?: string;
  encoding?: string;
  season?: number;
  episode?: number;
}

interface WyzieSeasonEpisodeEntry {
  episode?: number;
  episode_number?: number;
  airDate?: string;
  air_date?: string;
  subtitle?: WyzieRawSubtitle | null;
  subtitles?: WyzieRawSubtitle[];
  url?: string;
  language?: string;
  display?: string;
  format?: string;
  isHearingImpaired?: boolean;
  ai?: boolean;
}

interface WyzieSeasonResponse {
  season?: number;
  episodes?: WyzieSeasonEpisodeEntry[] | Record<string, WyzieSeasonEpisodeEntry>;
}

const WYZIE_BASE = 'https://sub.wyzie.io';
const TMDB_BASE = 'https://api.themoviedb.org/3';
const DEFAULT_LANGUAGE = 'pt-BR';
const FETCH_TIMEOUT_MS = 10000;
const VTT_FETCH_TIMEOUT_MS = 25000; // AI translation streams can take longer on first generation
const MAX_VTT_BYTES = 5 * 1024 * 1024; // 5MB safety cap
const MAX_MEMORY_CACHE_ENTRIES = 200;

const SEARCH_CACHE_TTL_SEC = 14 * 24 * 60 * 60; // 14 days (Wyzie links stay valid for 60 days)
const EMPTY_CACHE_TTL_SEC = 6 * 60 * 60; // 6 hours for misses
const VTT_CACHE_TTL_SEC = 30 * 24 * 60 * 60; // 30 days
const TMDB_HIT_CACHE_TTL_SEC = 30 * 24 * 60 * 60; // 30 days
const TMDB_MISS_CACHE_TTL_SEC = 24 * 60 * 60; // 24 hours
const PROXY_TOKEN_TTL_SEC = 45 * 24 * 60 * 60; // 45 days (within Wyzie's 60-day link TTL)
const RATE_LIMIT_COOLDOWN_MS = 2 * 60 * 1000; // 2 min cooldown when Wyzie returns 429

const memoryCache = new Map<string, {value: unknown; expiresAt: number}>();
let wyzieRateLimitUntil = 0;

function getEdgeCache(): Cache | undefined {
  const cfCaches = (globalThis as unknown as {caches?: {default?: Cache}}).caches;
  return cfCaches?.default;
}

function cacheUrlFor(key: string): string {
  return `https://cache.greenplay.internal/subtitles/${encodeURIComponent(key)}`;
}

async function readCacheJson<T>(key: string): Promise<T | null> {
  const mem = memoryCache.get(key);
  if (mem && mem.expiresAt > Date.now()) {
    return mem.value as T;
  }
  if (mem) {
    memoryCache.delete(key);
  }

  const edgeCache = getEdgeCache();
  if (edgeCache) {
    try {
      const hit = await edgeCache.match(new Request(cacheUrlFor(key)));
      if (hit) {
        const data = (await hit.json()) as T;
        writeMemoryCache(key, data, 15 * 60);
        return data;
      }
    } catch {
      // Ignore edge cache read failures
    }
  }
  return null;
}

function writeMemoryCache(key: string, value: unknown, ttlSec: number): void {
  memoryCache.set(key, {value, expiresAt: Date.now() + ttlSec * 1000});
  if (memoryCache.size > MAX_MEMORY_CACHE_ENTRIES) {
    const oldest = memoryCache.keys().next().value;
    if (oldest) memoryCache.delete(oldest);
  }
}

async function writeCacheJson(key: string, value: unknown, ttlSec: number): Promise<void> {
  writeMemoryCache(key, value, Math.min(ttlSec, 60 * 60));
  const edgeCache = getEdgeCache();
  if (edgeCache) {
    try {
      await edgeCache.put(
        new Request(cacheUrlFor(key)),
        new Response(JSON.stringify(value), {
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': `public, max-age=${ttlSec}`,
          },
        }),
      );
    } catch {
      // Ignore edge cache write failures
    }
  }
}

async function readCacheText(key: string): Promise<string | null> {
  const edgeCache = getEdgeCache();
  if (edgeCache) {
    try {
      const hit = await edgeCache.match(new Request(cacheUrlFor(key)));
      if (hit) {
        return await hit.text();
      }
    } catch {
      // Ignore edge cache read failures
    }
  }
  return null;
}

async function writeCacheText(
  key: string,
  text: string,
  contentType: string,
  ttlSec: number,
): Promise<void> {
  const edgeCache = getEdgeCache();
  if (edgeCache) {
    try {
      await edgeCache.put(
        new Request(cacheUrlFor(key)),
        new Response(text, {
          headers: {
            'Content-Type': contentType,
            'Cache-Control': `public, max-age=${ttlSec}`,
          },
        }),
      );
    } catch {
      // Ignore edge cache write failures
    }
  }
}

function jsonResponse(data: unknown, status = 200, maxAgeSec = 0): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': maxAgeSec > 0 ? `private, max-age=${maxAgeSec}` : 'no-store',
    },
  });
}

function isAllowedWyzieUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (host === 'wyzie.io' || host.endsWith('.wyzie.io')) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function normalizeLanguageParam(raw: string | null): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return DEFAULT_LANGUAGE;
  if (/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,4})?$/.test(trimmed)) {
    return trimmed;
  }
  return DEFAULT_LANGUAGE;
}

function normalizeExternalMediaId(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^tt\d{5,12}$/i.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  if (/^\d{1,12}$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

function normalizePositiveInt(raw: string | null, allowZero = false): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!/^\d{1,5}$/.test(trimmed)) return undefined;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return undefined;
  if (allowZero ? num < 0 : num <= 0) return undefined;
  return num;
}

function normalizeYear(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const match = raw.match(/\b(19\d{2}|20\d{2})\b/);
  return match ? match[1] : undefined;
}

function cleanTitleForSearch(raw: string): string {
  return raw
    .replace(/\(\s*(19\d{2}|20\d{2})\s*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b(4k|uhd|fhd|hd|sd|dublado|legendado|dual|nacional|cam|ts|hdrip|bluray|web-?dl|h264|h265|x264|x265|hevc|1080p|720p|2160p)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

function isPortugueseCode(lang: string | undefined): boolean {
  if (!lang) return false;
  const lower = lang.toLowerCase();
  return lower === 'pt-br' || lower === 'pt' || lower === 'pt-pt' || lower === 'pob' || lower === 'por' || lower.startsWith('pt-');
}

function isPtBrCode(lang: string | undefined): boolean {
  if (!lang) return false;
  const lower = lang.toLowerCase();
  return lower === 'pt-br' || lower === 'pob';
}

function ensureVttFormatOnUrl(wyzieUrl: URL): URL {
  const next = new URL(wyzieUrl.toString());
  if (!next.searchParams.has('to')) {
    next.searchParams.set('to', 'vtt');
  }
  return next;
}

function formatTrackLabel(sub: WyzieRawSubtitle, index: number, total: number): string {
  const isAi = Boolean(sub.ai) || Boolean(sub.url && /\/translate\b/i.test(sub.url));
  const langLower = (sub.language || '').toLowerCase();
  const baseLang =
    langLower === 'pt-br' || langLower === 'pob'
      ? 'Português (BR)'
      : langLower === 'pt-pt'
        ? 'Português (PT)'
        : langLower === 'pt' || langLower === 'por'
          ? 'Português'
          : (sub.display || sub.language || 'Legenda').trim();

  const tags: string[] = [];
  if (isAi) tags.push('Traduzida');
  if (sub.isHearingImpaired) tags.push('SDH');

  const suffix = total > 1 ? ` ${index + 1}` : '';
  const tagText = tags.length > 0 ? ` · ${tags.join(' · ')}` : '';
  return `${baseLang}${suffix}${tagText}`;
}

function srtToWebVtt(raw: string): string {
  const normalized = raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();

  if (!normalized) return 'WEBVTT\n\n';
  if (/^WEBVTT\b/i.test(normalized)) {
    return `${normalized}\n`;
  }

  // Convert SRT timestamps (00:01:02,345 --> 00:01:05,678) to WebVTT dot milliseconds
  const converted = normalized.replace(
    /(\d{2}:\d{2}:\d{2}),(\d{3})(\s*-->\s*\d{2}:\d{2}:\d{2}),(\d{3})/g,
    '$1.$2$3.$4',
  );
  return `WEBVTT\n\n${converted}\n`;
}

async function fetchWithTimeout(
  targetUrl: string,
  timeoutMs: number,
  headers: Record<string, string> = {},
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Timeout')), timeoutMs);
  try {
    return await fetch(targetUrl, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        Accept: 'application/json, text/vtt, text/plain, */*',
        'User-Agent': 'Cineva-Worker/1.0',
        ...headers,
      },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function resolveTmdbIdByTitle(
  title: string,
  mediaType: 'movie' | 'series',
  year: string | undefined,
  tmdbApiKey: string,
): Promise<string | null> {
  const cleanedTitle = cleanTitleForSearch(title);
  if (!cleanedTitle) return null;

  const cacheKey = `tmdb:${mediaType}:${cleanedTitle.toLowerCase()}:${year || ''}`;
  const cached = await readCacheJson<{id: string | null}>(cacheKey);
  if (cached) return cached.id;

  const endpoint = mediaType === 'series' ? 'tv' : 'movie';
  const searchUrl = new URL(`${TMDB_BASE}/search/${endpoint}`);
  searchUrl.searchParams.set('query', cleanedTitle);
  searchUrl.searchParams.set('language', 'pt-BR');
  searchUrl.searchParams.set('api_key', tmdbApiKey);
  if (year) {
    searchUrl.searchParams.set(
      mediaType === 'series' ? 'first_air_date_year' : 'year',
      year,
    );
  }

  try {
    const res = await fetchWithTimeout(searchUrl.toString(), FETCH_TIMEOUT_MS);
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as {
      results?: Array<{id?: number}>;
    } | null;
    const firstId = data?.results?.[0]?.id;
    const resolved = typeof firstId === 'number' && firstId > 0 ? String(firstId) : null;
    await writeCacheJson(
      cacheKey,
      {id: resolved},
      resolved ? TMDB_HIT_CACHE_TTL_SEC : TMDB_MISS_CACHE_TTL_SEC,
    );
    return resolved;
  } catch {
    return null;
  }
}

async function callWyzieJson<T>(
  endpointPath: string,
  params: Record<string, string>,
  apiKey: string,
): Promise<{ok: true; data: T} | {ok: false; reason: 'rate_limit' | 'upstream_error'}> {
  if (Date.now() < wyzieRateLimitUntil) {
    return {ok: false, reason: 'rate_limit'};
  }

  const reqUrl = new URL(`${WYZIE_BASE}${endpointPath}`);
  for (const [k, v] of Object.entries(params)) {
    reqUrl.searchParams.set(k, v);
  }
  reqUrl.searchParams.set('key', apiKey);

  try {
    const res = await fetchWithTimeout(reqUrl.toString(), FETCH_TIMEOUT_MS, {
      'X-API-Key': apiKey,
    });

    if (res.status === 429) {
      wyzieRateLimitUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS;
      await res.body?.cancel().catch(() => {});
      return {ok: false, reason: 'rate_limit'};
    }

    if (res.status === 404) {
      await res.body?.cancel().catch(() => {});
      return {ok: true, data: [] as unknown as T};
    }

    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return {ok: false, reason: 'upstream_error'};
    }

    const data = (await res.json().catch(() => null)) as T | null;
    if (data === null) {
      return {ok: false, reason: 'upstream_error'};
    }
    return {ok: true, data};
  } catch {
    return {ok: false, reason: 'upstream_error'};
  }
}

function rankSubtitleCandidates(subs: WyzieRawSubtitle[]): WyzieRawSubtitle[] {
  const valid = subs.filter((s) => typeof s?.url === 'string' && isAllowedWyzieUrl(s.url));
  return [...valid].sort((a, b) => {
    const score = (item: WyzieRawSubtitle): number => {
      const isAi = Boolean(item.ai) || Boolean(item.url && /\/translate\b/i.test(item.url));
      const ptBr = isPtBrCode(item.language);
      const ptAny = isPortugueseCode(item.language);
      let s = 0;
      if (!isAi) s += 100;
      if (ptBr) s += 50;
      else if (ptAny) s += 30;
      if (!item.isHearingImpaired) s += 10;
      return s;
    };
    return score(b) - score(a);
  });
}

async function buildSubtitleTracks(
  rawList: WyzieRawSubtitle[],
  helpers: SubtitleTokenHelpers,
  apiKey: string,
  targetLanguage: string,
): Promise<SubtitleTrack[]> {
  const ranked = rankSubtitleCandidates(rawList);
  const limited = ranked.slice(0, 8);
  const exp = Math.floor(Date.now() / 1000) + PROXY_TOKEN_TTL_SEC;

  const tracks: SubtitleTrack[] = [];
  for (let i = 0; i < limited.length; i++) {
    const sub = limited[i];
    if (!sub.url) continue;
    const parsedUrl = isAllowedWyzieUrl(sub.url);
    if (!parsedUrl) continue;

    // Never leak raw API key if an upstream link ever contains one
    const hasRawKey =
      parsedUrl.searchParams.get('key') === apiKey || parsedUrl.searchParams.has('key');
    const safeUrl = ensureVttFormatOnUrl(parsedUrl);
    if (hasRawKey) {
      safeUrl.searchParams.delete('key');
    }

    const isAi = Boolean(sub.ai) || /\/translate\b/i.test(safeUrl.pathname);
    // Keep target language set on AI translation endpoints when missing
    if (isAi && !safeUrl.searchParams.has('target') && !safeUrl.searchParams.has('language')) {
      safeUrl.searchParams.set('target', targetLanguage);
    }

    const lang = sub.language || (isAi ? targetLanguage : DEFAULT_LANGUAGE);
    const token = await helpers.encryptToken({
      url: safeUrl.toString(),
      lang,
      exp,
    } satisfies SubtitleProxyTokenPayload);

    tracks.push({
      id: `${sub.id ?? i}-${lang}${isAi ? '-ai' : ''}`,
      label: formatTrackLabel(sub, i, limited.length),
      language: lang,
      url: `/api/legendas/vtt?st=${encodeURIComponent(token)}`,
      isTranslated: isAi,
      isHearingImpaired: Boolean(sub.isHearingImpaired),
      source: sub.source,
    });
  }

  return tracks;
}

function normalizeWyzieSearchPayload(data: unknown): WyzieRawSubtitle[] {
  if (Array.isArray(data)) {
    return data as WyzieRawSubtitle[];
  }
  if (data && typeof data === 'object') {
    const obj = data as {subtitles?: unknown; data?: unknown; results?: unknown};
    if (Array.isArray(obj.subtitles)) return obj.subtitles as WyzieRawSubtitle[];
    if (Array.isArray(obj.data)) return obj.data as WyzieRawSubtitle[];
    if (Array.isArray(obj.results)) return obj.results as WyzieRawSubtitle[];
  }
  return [];
}

function pickBestTranslationRow(subs: WyzieRawSubtitle[]): WyzieRawSubtitle[] {
  const aiRows = subs.filter(
    (s) =>
      (Boolean(s.ai) || Boolean(s.url && /\/translate\b/i.test(s.url))) &&
      typeof s.url === 'string' &&
      isAllowedWyzieUrl(s.url),
  );
  if (aiRows.length === 0) return [];
  const ptOrAuto = aiRows.filter((s) => !s.language || isPortugueseCode(s.language));
  return (ptOrAuto.length > 0 ? ptOrAuto : aiRows).slice(0, 3);
}

function extractSeasonSubtitleEntries(
  data: WyzieSeasonResponse,
): Array<{episodeNumber: number; list: WyzieRawSubtitle[]}> {
  const out: Array<{episodeNumber: number; list: WyzieRawSubtitle[]}> = [];
  const rawEps = data?.episodes;
  if (!rawEps) return out;

  const entries: WyzieSeasonEpisodeEntry[] = Array.isArray(rawEps)
    ? rawEps
    : Object.entries(rawEps).map(([key, value]) => ({
        ...value,
        episode: value?.episode ?? value?.episode_number ?? Number(key),
      }));

  for (const ep of entries) {
    const epNum = Number(ep.episode ?? ep.episode_number);
    if (!Number.isFinite(epNum) || epNum <= 0) continue;

    if (Array.isArray(ep.subtitles) && ep.subtitles.length > 0) {
      out.push({episodeNumber: epNum, list: ep.subtitles});
    } else if (ep.subtitle && typeof ep.subtitle.url === 'string') {
      out.push({episodeNumber: epNum, list: [ep.subtitle]});
    } else if (typeof ep.url === 'string') {
      out.push({
        episodeNumber: epNum,
        list: [
          {
            url: ep.url,
            language: ep.language,
            display: ep.display,
            format: ep.format,
            isHearingImpaired: ep.isHearingImpaired,
            ai: ep.ai,
          },
        ],
      });
    }
  }

  return out;
}

async function handleSubtitleVttProxy(
  url: URL,
  env: SubtitlesEnv,
  helpers: SubtitleTokenHelpers,
): Promise<Response> {
  const st = url.searchParams.get('st') || '';
  if (!st || st.length > 4096) {
    return new Response('WEBVTT\n\n', {
      status: 404,
      headers: {'Content-Type': 'text/vtt; charset=utf-8'},
    });
  }

  const payload = await helpers.decryptToken<SubtitleProxyTokenPayload>(st);
  if (!payload?.url) {
    return new Response('WEBVTT\n\n', {
      status: 404,
      headers: {'Content-Type': 'text/vtt; charset=utf-8'},
    });
  }

  const allowedUrl = isAllowedWyzieUrl(payload.url);
  if (!allowedUrl) {
    return new Response('WEBVTT\n\n', {
      status: 400,
      headers: {'Content-Type': 'text/vtt; charset=utf-8'},
    });
  }

  // Deterministic edge cache key based on URL without ephemeral ordering issues
  const cacheKey = `vtt:${allowedUrl.hostname}${allowedUrl.pathname}${allowedUrl.search}`;
  const cachedVtt = await readCacheText(cacheKey);
  if (cachedVtt) {
    return new Response(cachedVtt, {
      status: 200,
      headers: {
        'Content-Type': 'text/vtt; charset=utf-8',
        'Cache-Control': `public, max-age=${VTT_CACHE_TTL_SEC}`,
        'X-Cineva-Subtitle-Cache': 'HIT',
      },
    });
  }

  // Re-attach API key strictly server-side if required by the endpoint
  const fetchUrl = ensureVttFormatOnUrl(allowedUrl);
  const headers: Record<string, string> = {
    Accept: 'text/vtt, text/plain, */*',
  };
  if (env.WYZIE_API_KEY) {
    headers['X-API-Key'] = env.WYZIE_API_KEY;
    // Only append key query param on Wyzie translate endpoints that lack a tk token
    if (/\/translate\b/i.test(fetchUrl.pathname) && !fetchUrl.searchParams.has('tk')) {
      fetchUrl.searchParams.set('key', env.WYZIE_API_KEY);
    }
  }

  try {
    let currentUrl = fetchUrl;
    let upstream: Response | null = null;
    for (let hop = 0; hop < 3; hop++) {
      const res = await fetchWithTimeout(currentUrl.toString(), VTT_FETCH_TIMEOUT_MS, headers);
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        await res.body?.cancel().catch(() => {});
        if (!location) break;
        const nextUrl = isAllowedWyzieUrl(new URL(location, currentUrl).toString());
        if (!nextUrl) break;
        currentUrl = nextUrl;
        continue;
      }
      upstream = res;
      break;
    }

    if (!upstream || !upstream.ok) {
      await upstream?.body?.cancel().catch(() => {});
      return new Response('WEBVTT\n\n', {
        status: 404,
        headers: {'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'no-store'},
      });
    }

    const contentLength = Number(upstream.headers.get('content-length') || '0');
    if (contentLength > MAX_VTT_BYTES) {
      await upstream.body?.cancel().catch(() => {});
      return new Response('WEBVTT\n\n', {
        status: 413,
        headers: {'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'no-store'},
      });
    }

    const rawText = await upstream.text();
    if (rawText.length > MAX_VTT_BYTES) {
      return new Response('WEBVTT\n\n', {
        status: 413,
        headers: {'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'no-store'},
      });
    }

    const vttText = srtToWebVtt(rawText);
    if (vttText.trim().length > 10) {
      await writeCacheText(
        cacheKey,
        vttText,
        'text/vtt; charset=utf-8',
        VTT_CACHE_TTL_SEC,
      );
    }

    return new Response(vttText, {
      status: 200,
      headers: {
        'Content-Type': 'text/vtt; charset=utf-8',
        'Cache-Control': `public, max-age=${VTT_CACHE_TTL_SEC}`,
        'X-Cineva-Subtitle-Cache': 'MISS',
      },
    });
  } catch {
    return new Response('WEBVTT\n\n', {
      status: 404,
      headers: {'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'no-store'},
    });
  }
}

export async function handleSubtitleVttRequest(
  url: URL,
  env: SubtitlesEnv,
  helpers: SubtitleTokenHelpers,
): Promise<Response> {
  return handleSubtitleVttProxy(url, env, helpers);
}

export async function handleSubtitlesSearchRequest(
  url: URL,
  env: SubtitlesEnv,
  helpers: SubtitleTokenHelpers,
): Promise<Response> {
  const apiKey = env.WYZIE_API_KEY?.trim();
  if (!apiKey) {
    return jsonResponse(
      {
        ok: false,
        tracks: [],
        reason: 'missing_key',
      } satisfies SubtitlesSearchResponse,
      200,
    );
  }

  const language = normalizeLanguageParam(url.searchParams.get('language'));
  const scope = (url.searchParams.get('scope') || '').trim().toLowerCase();
  const season = normalizePositiveInt(url.searchParams.get('season'), true);
  const episode = normalizePositiveInt(url.searchParams.get('episode'), false);
  const rawType = (url.searchParams.get('type') || '').trim().toLowerCase();
  const mediaType: 'movie' | 'series' =
    rawType === 'series' || season !== undefined || episode !== undefined ? 'series' : 'movie';

  let mediaId =
    normalizeExternalMediaId(url.searchParams.get('id')) ||
    normalizeExternalMediaId(url.searchParams.get('imdbId')) ||
    normalizeExternalMediaId(url.searchParams.get('tmdbId'));

  let lookupTitle = (url.searchParams.get('title') || '').trim();
  let lookupYear = normalizeYear(url.searchParams.get('year'));
  const itemId = (url.searchParams.get('itemId') || '').trim();

  if (!mediaId && itemId && helpers.resolveExternalIds) {
    const resolvedFromSession = await helpers
      .resolveExternalIds(itemId, mediaType)
      .catch(() => null);
    if (resolvedFromSession) {
      mediaId =
        normalizeExternalMediaId(resolvedFromSession.imdbId || null) ||
        normalizeExternalMediaId(resolvedFromSession.tmdbId || null);
      if (!lookupTitle && resolvedFromSession.title) {
        lookupTitle = resolvedFromSession.title.trim();
      }
      if (!lookupYear && resolvedFromSession.year) {
        lookupYear = normalizeYear(resolvedFromSession.year);
      }
    }
  }

  if (!mediaId && lookupTitle && env.TMDB_API_KEY?.trim()) {
    mediaId = await resolveTmdbIdByTitle(
      lookupTitle,
      mediaType,
      lookupYear,
      env.TMDB_API_KEY.trim(),
    );
  }

  if (!mediaId) {
    return jsonResponse(
      {
        ok: true,
        tracks: [],
        reason: 'not_found',
      } satisfies SubtitlesSearchResponse,
      200,
      3600,
    );
  }

  // Whole-season batch lookup via https://sub.wyzie.io/search/season
  if (scope === 'season' && season !== undefined) {
    const seasonCacheKey = `season:${mediaId}:s${season}:${language.toLowerCase()}`;
    const cachedSeason = await readCacheJson<SeasonSubtitlesResponse>(seasonCacheKey);
    if (cachedSeason) {
      return jsonResponse({...cachedSeason, cached: true}, 200, 3600);
    }

    const seasonRes = await callWyzieJson<WyzieSeasonResponse>(
      '/search/season',
      {
        id: mediaId,
        season: String(season),
        language,
      },
      apiKey,
    );

    if (!seasonRes.ok) {
      return jsonResponse(
        {
          ok: false,
          id: mediaId,
          season,
          language,
          episodes: {},
          reason: seasonRes.reason,
        } satisfies SeasonSubtitlesResponse,
        200,
      );
    }

    const episodeEntries = extractSeasonSubtitleEntries(seasonRes.data);
    const episodesMap: Record<string, SubtitleTrack[]> = {};

    for (const entry of episodeEntries) {
      const built = await buildSubtitleTracks(entry.list, helpers, apiKey, language);
      if (built.length > 0) {
        episodesMap[String(entry.episodeNumber)] = built;
      }
    }

    const hasAny = Object.keys(episodesMap).length > 0;
    const responsePayload: SeasonSubtitlesResponse = {
      ok: true,
      id: mediaId,
      season,
      language,
      episodes: episodesMap,
      reason: hasAny ? undefined : 'not_found',
    };

    await writeCacheJson(
      seasonCacheKey,
      responsePayload,
      hasAny ? SEARCH_CACHE_TTL_SEC : EMPTY_CACHE_TTL_SEC,
    );
    return jsonResponse(responsePayload, 200, hasAny ? 3600 : 300);
  }

  // Single movie or episode lookup via https://sub.wyzie.io/search
  const itemCacheKey = `item:${mediaId}:s${season ?? ''}:e${episode ?? ''}:${language.toLowerCase()}`;
  const cachedItem = await readCacheJson<SubtitlesSearchResponse>(itemCacheKey);
  if (cachedItem) {
    return jsonResponse({...cachedItem, cached: true}, 200, 3600);
  }

  const baseParams: Record<string, string> = {
    id: mediaId,
    language,
  };
  if (season !== undefined && episode !== undefined) {
    baseParams.season = String(season);
    baseParams.episode = String(episode);
  }

  const primaryRes = await callWyzieJson<unknown>('/search', baseParams, apiKey);
  if (!primaryRes.ok) {
    return jsonResponse(
      {
        ok: false,
        id: mediaId,
        season,
        episode,
        language,
        tracks: [],
        reason: primaryRes.reason,
      } satisfies SubtitlesSearchResponse,
      200,
    );
  }

  let rawSubs = normalizeWyzieSearchPayload(primaryRes.data);
  let tracks = await buildSubtitleTracks(rawSubs, helpers, apiKey, language);

  // Fallback 1: if pt-BR returned nothing, try general Portuguese ("pt") or any AI translation row
  if (tracks.length === 0 && language.toLowerCase() === 'pt-br') {
    const ptParams: Record<string, string> = {
      id: mediaId,
      language: 'pt',
    };
    if (season !== undefined && episode !== undefined) {
      ptParams.season = String(season);
      ptParams.episode = String(episode);
    }

    const ptRes = await callWyzieJson<unknown>('/search', ptParams, apiKey);
    if (ptRes.ok) {
      rawSubs = normalizeWyzieSearchPayload(ptRes.data);
      tracks = await buildSubtitleTracks(rawSubs, helpers, apiKey, language);
    }
  }

  // Fallback 2: if still empty, request unfiltered search and pick AI translation rows targeting pt-BR
  if (tracks.length === 0) {
    const anyParams: Record<string, string> = {id: mediaId};
    if (season !== undefined && episode !== undefined) {
      anyParams.season = String(season);
      anyParams.episode = String(episode);
    }
    const anyRes = await callWyzieJson<unknown>('/search', anyParams, apiKey);
    if (anyRes.ok) {
      const anySubs = normalizeWyzieSearchPayload(anyRes.data);
      const ptMatches = anySubs.filter((s) => isPortugueseCode(s.language));
      const aiFallbacks = ptMatches.length > 0 ? ptMatches : pickBestTranslationRow(anySubs);
      if (aiFallbacks.length > 0) {
        tracks = await buildSubtitleTracks(aiFallbacks, helpers, apiKey, language);
      }
    }
  }

  const responsePayload: SubtitlesSearchResponse = {
    ok: true,
    id: mediaId,
    season,
    episode,
    language,
    tracks,
    reason: tracks.length > 0 ? undefined : 'not_found',
  };

  await writeCacheJson(
    itemCacheKey,
    responsePayload,
    tracks.length > 0 ? SEARCH_CACHE_TTL_SEC : EMPTY_CACHE_TTL_SEC,
  );
  return jsonResponse(responsePayload, 200, tracks.length > 0 ? 3600 : 300);
}
