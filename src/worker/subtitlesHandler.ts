import type {
  SeasonSubtitlesResponse,
  SubtitleFailureReason,
  SubtitleTrack,
  SubtitlesSearchResponse,
} from '../types/catalog';
import {
  buildCleanWebVtt,
  cleanMediaTitle,
  extractYearFromText,
  formatSubtitleReasonMessage,
  isSeasonPackText,
  parseWebVttCues,
  resolveEffectiveSeasonEpisode,
} from '../utils/subtitleParsing';

export interface SubtitlesEnv {
  SUBDL_API_KEY?: string;
  WYZIE_API_KEY?: string;
  TMDB_API_KEY?: string;
  SESSION_SECRET?: string;
}

interface SubtitleProxyTokenPayload {
  url: string;
  lang: string;
  provider?: 'subdl' | 'wyzie';
  mediaId?: string;
  season?: number;
  episode?: number;
  exp: number;
}

interface SubtitleTokenHelpers {
  encryptToken: (payload: object) => Promise<string>;
  decryptToken: <T extends {exp?: number}>(token: string) => Promise<T | null>;
  resolveExternalIds?: (
    itemId: string,
    mediaType: 'movie' | 'series',
  ) => Promise<{
    imdbId?: string;
    tmdbId?: string;
    title?: string;
    originalTitle?: string;
    year?: string;
  } | null>;
}

interface SubdlUnpackFile {
  url?: string;
  name?: string;
  file_name?: string;
  filename?: string;
  season?: number;
  season_number?: number;
  episode?: number;
  episode_number?: number;
  size?: number;
}

interface SubdlRawSubtitle {
  sub_id?: string | number;
  id?: string | number;
  url?: string;
  name?: string;
  file_name?: string;
  release_name?: string;
  display?: string;
  lang?: string;
  language?: string;
  language_code?: string;
  hi?: boolean;
  isHearingImpaired?: boolean;
  full_season?: boolean;
  season?: number;
  season_number?: number;
  episode?: number;
  episode_number?: number;
  rating?: number;
  author?: string;
  unpack_files?: SubdlUnpackFile[];
}

interface SubdlApiResponse {
  status?: boolean;
  error?: string;
  message?: string;
  subtitles?: SubdlRawSubtitle[];
  results?: Array<{sd_id?: number; type?: string; name?: string; imdb_id?: string; tmdb_id?: number}>;
  totallimit?: number;
  remaining?: number;
}

interface NormalizedSubdlCandidate {
  id: string;
  url: string;
  lang: string;
  displayName: string;
  releaseName: string;
  isHearingImpaired: boolean;
  isFullSeason: boolean;
  isUnpackedFile: boolean;
  season?: number;
  episode?: number;
  rating: number;
}

type UpstreamCallResult<T> =
  | {ok: true; data: T}
  | {
      ok: false;
      reason: SubtitleFailureReason;
      upstreamStatus?: number;
      detail: string;
    };

const SUBDL_API_BASE = 'https://api.subdl.com/api/v1/subtitles';
const SUBDL_DL_BASE = 'https://dl.subdl.com';
const WYZIE_BASE = 'https://sub.wyzie.io';
const TMDB_BASE = 'https://api.themoviedb.org/3';

const DEFAULT_LANGUAGE = 'pt-BR';
const FETCH_TIMEOUT_MS = 12000;
const DOWNLOAD_TIMEOUT_MS = 25000;
const MAX_ZIP_BYTES = 8 * 1024 * 1024; // 8MB single-subtitle archive safety cap
const MAX_SEASON_PACK_ZIP_BYTES = 12 * 1024 * 1024; // 12MB season pack archive safety cap
const MAX_VTT_BYTES = 5 * 1024 * 1024; // 5MB extracted/output safety cap
const MAX_ZIP_ENTRIES = 200;
const MAX_MEMORY_CACHE_ENTRIES = 200;

const SEARCH_CACHE_TTL_SEC = 60 * 60; // 1 hour short search cache to avoid repeated CC-menu lookups
const EMPTY_CACHE_TTL_SEC = 10 * 60; // 10 min for genuine misses
const VTT_CACHE_TTL_SEC = 30 * 24 * 60 * 60; // 30 days strong shared VTT cache
const TMDB_HIT_CACHE_TTL_SEC = 30 * 24 * 60 * 60; // 30 days
const TMDB_MISS_CACHE_TTL_SEC = 6 * 60 * 60; // 6 hours
const PROXY_TOKEN_TTL_SEC = 45 * 24 * 60 * 60; // 45 days
const RATE_LIMIT_COOLDOWN_MS = 2 * 60 * 1000; // 2 min cooldown on search 429
const DEFAULT_DL_RATE_LIMIT_SEC = 5 * 60; // 5 min fallback if upstream 429 omits Retry-After
const MAX_DL_RATE_LIMIT_SEC = 24 * 60 * 60; // 24h cap for Retry-After
const DL_COOLDOWN_CACHE_KEY = 'subdl-dl-cooldown-v1';
const DL_RATE_LIMIT_MSG = 'limite de download do SubDL, tente mais tarde';

const memoryCache = new Map<string, {value: unknown; expiresAt: number}>();
let subdlRateLimitUntil = 0;
let subdlDownloadRateLimitUntil = 0;

/** Test helper to clear ephemeral memory caches and flags between isolated checks. */
export function __resetSubtitleCachesForTest(): void {
  memoryCache.clear();
  subdlRateLimitUntil = 0;
  subdlDownloadRateLimitUntil = 0;
}

function parseRetryAfterSeconds(rawHeader: string | null): number {
  if (!rawHeader) return DEFAULT_DL_RATE_LIMIT_SEC;
  const trimmed = rawHeader.trim();
  if (!trimmed) return DEFAULT_DL_RATE_LIMIT_SEC;
  if (/^\d+$/.test(trimmed)) {
    const secs = Number(trimmed);
    if (Number.isFinite(secs) && secs > 0) {
      return Math.min(Math.max(Math.ceil(secs), 1), MAX_DL_RATE_LIMIT_SEC);
    }
    return DEFAULT_DL_RATE_LIMIT_SEC;
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const diffSec = Math.ceil((dateMs - Date.now()) / 1000);
    if (diffSec > 0) {
      return Math.min(diffSec, MAX_DL_RATE_LIMIT_SEC);
    }
  }
  return DEFAULT_DL_RATE_LIMIT_SEC;
}

async function getDownloadRateLimitRemainingSec(): Promise<number> {
  if (subdlDownloadRateLimitUntil > Date.now()) {
    return Math.max(1, Math.ceil((subdlDownloadRateLimitUntil - Date.now()) / 1000));
  }
  const cached = await readCacheJson<{until: number}>(DL_COOLDOWN_CACHE_KEY);
  if (cached && typeof cached.until === 'number' && cached.until > Date.now()) {
    subdlDownloadRateLimitUntil = cached.until;
    return Math.max(1, Math.ceil((cached.until - Date.now()) / 1000));
  }
  return 0;
}

async function setDownloadRateLimitCooldown(retryAfterSec: number): Promise<void> {
  const safeSec = Math.min(Math.max(Math.ceil(retryAfterSec), 1), MAX_DL_RATE_LIMIT_SEC);
  const until = Date.now() + safeSec * 1000;
  subdlDownloadRateLimitUntil = Math.max(subdlDownloadRateLimitUntil, until);
  await writeCacheJson(DL_COOLDOWN_CACHE_KEY, {until: subdlDownloadRateLimitUntil}, safeSec);
}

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
  const mem = memoryCache.get(key);
  if (mem && mem.expiresAt > Date.now() && typeof mem.value === 'string') {
    return mem.value;
  }
  if (mem && mem.expiresAt <= Date.now()) {
    memoryCache.delete(key);
  }

  const edgeCache = getEdgeCache();
  if (edgeCache) {
    try {
      const hit = await edgeCache.match(new Request(cacheUrlFor(key)));
      if (hit) {
        const text = await hit.text();
        writeMemoryCache(key, text, 15 * 60);
        return text;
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
  if (text.length <= 256 * 1024) {
    writeMemoryCache(key, text, Math.min(ttlSec, 60 * 60));
  }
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

function cleanSecretKey(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\r\n\t\s]+/g, '').trim();
}

function redactSecret(text: string, apiKey?: string): string {
  let out = String(text || '');
  if (apiKey && apiKey.length >= 4) {
    out = out.split(apiKey).join('[REDACTED]');
    const encodedKey = encodeURIComponent(apiKey);
    if (encodedKey !== apiKey) {
      out = out.split(encodedKey).join('[REDACTED]');
    }
  }
  out = out.replace(/https?:\/\/[^\s"'<>]+/gi, '[URL]');
  out = out.replace(/([?&](?:api_key|key)=)[^&\s"']+/gi, '$1[REDACTED]');
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED]');
  return out.replace(/\s+/g, ' ').trim().slice(0, 220);
}

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

function isSubdlHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === 'dl.subdl.com' ||
    host === 'api.subdl.com' ||
    host === 'subdl.com' ||
    host.endsWith('.subdl.com')
  );
}

function isBlockedPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '::1' ||
    host.startsWith('fe80:') ||
    host.startsWith('fc') ||
    host.startsWith('fd')
  ) {
    return true;
  }
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ) {
      return true;
    }
  }
  return false;
}

function isAllowedSubdlUrl(rawUrl: string): URL | null {
  try {
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('//')) return null;
    const isAbsolute = /^https?:\/\//i.test(trimmed);
    const parsed = isAbsolute
      ? new URL(trimmed)
      : new URL(trimmed.startsWith('/') ? trimmed : `/${trimmed}`, SUBDL_DL_BASE);
    if (parsed.protocol !== 'https:') return null;
    if (!isSubdlHost(parsed.hostname)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function isSafeHttpsRedirectUrl(rawUrl: string, allowExternalHost: boolean): URL | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return null;
    if (isBlockedPrivateHost(parsed.hostname)) return null;
    if (!allowExternalHost && !isSubdlHost(parsed.hostname)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function isAllowedWyzieUrl(rawUrl: string): URL | null {
  try {
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;
    const parsed = trimmed.startsWith('/')
      ? new URL(trimmed, WYZIE_BASE)
      : new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'wyzie.io' ||
      host.endsWith('.wyzie.io') ||
      host === 'wyzie.ru' ||
      host.endsWith('.wyzie.ru')
    ) {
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
  if (/^[a-zA-Z]{2,3}([-_][a-zA-Z0-9]{2,4})?$/.test(trimmed)) {
    return trimmed.replace('_', '-');
  }
  return DEFAULT_LANGUAGE;
}

function normalizeExternalMediaId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (/^tt\d{5,12}$/i.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  if (/^\d{1,12}$/.test(trimmed) && trimmed !== '0') {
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

function normalizeLangCode(lang?: string): string {
  return String(lang || '').trim().toLowerCase().replace(/_/g, '-');
}

function isPtBrHint(lang?: string, display?: string): boolean {
  const code = normalizeLangCode(lang);
  if (
    code === 'pt-br' ||
    code === 'br-pt' ||
    code === 'pob' ||
    code === 'pb' ||
    code === 'br'
  ) {
    return true;
  }
  const text = `${lang || ''} ${display || ''}`.toLowerCase();
  return /brazil|brasil|\bpt[-_]?br\b|\bbr[-_]?pt\b|\(br\)|\bpob\b/.test(text);
}

function isPortugueseHint(lang?: string, display?: string): boolean {
  if (isPtBrHint(lang, display)) return true;
  const code = normalizeLangCode(lang);
  if (
    code === 'pt' ||
    code === 'pt-pt' ||
    code === 'por' ||
    code.startsWith('pt-') ||
    code.startsWith('br-')
  ) {
    return true;
  }
  const text = `${lang || ''} ${display || ''}`.toLowerCase();
  return /portugu|\bpt[-_]?pt\b/.test(text);
}

function formatSubdlTrackLabel(
  candidate: NormalizedSubdlCandidate,
  index: number,
  total: number,
): string {
  const code = normalizeLangCode(candidate.lang);
  const baseLang = isPtBrHint(candidate.lang, candidate.displayName)
    ? 'Português (BR)'
    : code === 'pt-pt'
      ? 'Português (PT)'
      : 'Português';

  const tags: string[] = [];
  if (candidate.isHearingImpaired) tags.push('SDH');

  const suffix = total > 1 ? ` ${index + 1}` : '';
  const tagText = tags.length > 0 ? ` · ${tags.join(' · ')}` : '';
  return `${baseLang}${suffix}${tagText}`;
}

function decodeSubtitleBytes(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    try {
      return new TextDecoder('utf-16le').decode(bytes.subarray(2));
    } catch {
      // Fallback below
    }
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    try {
      return new TextDecoder('utf-16be').decode(bytes.subarray(2));
    } catch {
      // Fallback below
    }
  }

  try {
    return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
  } catch {
    // Common encoding for Brazilian Portuguese .srt files
    try {
      return new TextDecoder('windows-1252').decode(bytes);
    } catch {
      return new TextDecoder('iso-8859-1').decode(bytes);
    }
  }
}

function formatAssTimestamp(raw: string): string | null {
  const m = raw.trim().match(/^(\d{1,2}):(\d{2}):(\d{2})[.,](\d{1,3})$/);
  if (!m) return null;
  const hh = m[1].padStart(2, '0');
  const mm = m[2];
  const ss = m[3];
  const frac = m[4].length === 2 ? `${m[4]}0` : m[4].padEnd(3, '0').slice(0, 3);
  return `${hh}:${mm}:${ss}.${frac}`;
}

function assTimeToMs(ts: string): number {
  const m = ts.match(/^(\d{2}):(\d{2}):(\d{2})\.(\d{3})$/);
  if (!m) return 0;
  return (
    Number(m[1]) * 3600000 +
    Number(m[2]) * 60000 +
    Number(m[3]) * 1000 +
    Number(m[4])
  );
}

function assToWebVttCues(raw: string): Array<{startMs: number; endMs: number; text: string}> {
  const lines = raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n');

  let inEvents = false;
  let formatCols: string[] = [];
  const cues: Array<{startMs: number; endMs: number; text: string}> = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^\[events\]$/i.test(trimmed)) {
      inEvents = true;
      continue;
    }
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      if (inEvents) break;
      continue;
    }
    if (!inEvents) continue;

    if (/^format:/i.test(trimmed)) {
      formatCols = trimmed
        .slice(7)
        .split(',')
        .map((c) => c.trim().toLowerCase());
      continue;
    }
    if (/^dialogue:/i.test(trimmed)) {
      const rest = trimmed.slice(9).trim();
      const colCount = formatCols.length > 0 ? formatCols.length : 10;
      const parts: string[] = [];
      let cursor = 0;
      for (let i = 0; i < colCount - 1; i++) {
        const comma = rest.indexOf(',', cursor);
        if (comma === -1) break;
        parts.push(rest.slice(cursor, comma));
        cursor = comma + 1;
      }
      parts.push(rest.slice(cursor));

      const startIdx = formatCols.length > 0 ? formatCols.indexOf('start') : 1;
      const endIdx = formatCols.length > 0 ? formatCols.indexOf('end') : 2;
      const textIdx = formatCols.length > 0 ? formatCols.indexOf('text') : 9;
      if (startIdx < 0 || endIdx < 0 || textIdx < 0) continue;

      const start = formatAssTimestamp(parts[startIdx] || '');
      const end = formatAssTimestamp(parts[endIdx] || '');
      if (!start || !end) continue;

      const startMs = assTimeToMs(start);
      const endMs = assTimeToMs(end);
      if (endMs <= startMs) continue;

      const text = (parts[textIdx] || '')
        .replace(/\{[^}]*\}/g, '')
        .replace(/\\[Nn]/g, '\n')
        .replace(/\\h/g, ' ')
        .trim();
      if (!text) continue;

      cues.push({startMs, endMs, text});
    }
  }

  cues.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  return cues;
}

function convertSubtitleToWebVtt(
  rawText: string,
  fileName = '',
): {vtt: string; cueCount: number} {
  const lower = fileName.toLowerCase();
  const isAss =
    lower.endsWith('.ass') ||
    lower.endsWith('.ssa') ||
    /^\[Script Info\]/i.test(rawText.trimStart());

  const cues = isAss ? assToWebVttCues(rawText) : parseWebVttCues(rawText);
  return {
    vtt: buildCleanWebVtt(cues, 0),
    cueCount: cues.length,
  };
}

function looksLikeErrorBody(text: string): boolean {
  const head = text.trimStart().slice(0, 200).toLowerCase();
  if (!head) return true;
  if (head.startsWith('<!doctype html') || head.startsWith('<html')) return true;
  if (head.startsWith('{') && (head.includes('"error"') || head.includes('"status":false'))) {
    return true;
  }
  return false;
}

function isZipMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08)
  );
}

interface ZipEntry {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function parseZipCentralDirectory(bytes: Uint8Array): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minEocdOffset = Math.max(0, bytes.length - 65557);
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= minEocdOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) return [];

  const totalEntries = Math.min(view.getUint16(eocdOffset + 10, true), MAX_ZIP_ENTRIES);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (cdOffset + cdSize > bytes.length || cdOffset >= bytes.length) return [];

  const nameDecoder = new TextDecoder('utf-8', {fatal: false});
  const entries: ZipEntry[] = [];
  let offset = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > bytes.length) break;
    if (view.getUint32(offset, true) !== 0x02014b50) break;

    const compressionMethod = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const fileNameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localHeaderOffset = view.getUint32(offset + 42, true);

    if (offset + 46 + fileNameLen > bytes.length) break;
    const rawName = nameDecoder.decode(bytes.subarray(offset + 46, offset + 46 + fileNameLen));
    offset += 46 + fileNameLen + extraLen + commentLen;

    if (!rawName || rawName.endsWith('/')) continue;
    if (rawName.includes('__MACOSX/') || rawName.split('/').pop()?.startsWith('._')) continue;

    entries.push({
      name: rawName,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
  }

  return entries;
}

function scoreZipSubtitleEntry(
  entryName: string,
  targetSeason?: number,
  targetEpisode?: number,
): number {
  const lower = entryName.toLowerCase();
  const baseName = lower.split('/').pop() || lower;
  let score = 0;

  if (lower.endsWith('.vtt')) score += 8;
  else if (lower.endsWith('.srt')) score += 6;
  else if (lower.endsWith('.ass') || lower.endsWith('.ssa')) score += 3;
  else return -1000;

  if (targetSeason !== undefined && targetEpisode !== undefined) {
    const parsed = resolveEffectiveSeasonEpisode({texts: [baseName]});
    if (parsed.season === targetSeason && parsed.episode === targetEpisode) {
      score += 200;
    } else if (parsed.episode === targetEpisode && parsed.season === undefined) {
      score += 90;
    } else if (parsed.season !== undefined && parsed.season !== targetSeason) {
      score -= 200;
    } else if (parsed.episode !== undefined && parsed.episode !== targetEpisode) {
      score -= 180;
    }
  }

  if (isPtBrHint(undefined, baseName)) score += 30;
  else if (isPortugueseHint(undefined, baseName)) score += 15;

  if (!/\b(sdh|hi|hearing[\s._-]?impaired)\b/i.test(baseName)) {
    score += 4;
  }

  return score;
}

async function decompressDeflateRawCapped(
  payload: Uint8Array,
  maxBytes: number,
): Promise<Uint8Array | null> {
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();

  const writePromise = writer
    .write(payload as unknown as BufferSource)
    .then(() => writer.close())
    .catch(() => {
      // Errors surface via reader.read()
    });

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    }
  } catch {
    return null;
  } finally {
    await writePromise;
  }

  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

async function extractSubtitleFromZip(
  zipBytes: Uint8Array,
  targetSeason?: number,
  targetEpisode?: number,
): Promise<{fileName: string; bytes: Uint8Array} | null> {
  const entries = parseZipCentralDirectory(zipBytes);
  const subtitleEntries = entries
    .map((entry) => ({
      entry,
      score: scoreZipSubtitleEntry(entry.name, targetSeason, targetEpisode),
    }))
    .filter((item) => item.score > -500)
    .sort((a, b) => b.score - a.score);

  if (subtitleEntries.length === 0) return null;

  // Reject mismatched episodes (even on single-file zips) and multi-episode packs with no match
  if (targetSeason !== undefined && targetEpisode !== undefined) {
    if (subtitleEntries[0].score < 0) {
      return null;
    }
    if (subtitleEntries.length > 1 && subtitleEntries[0].score < 50) {
      return null;
    }
  }

  const chosen = subtitleEntries[0].entry;
  if (chosen.uncompressedSize > MAX_VTT_BYTES) return null;

  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const lh = chosen.localHeaderOffset;
  if (lh + 30 > zipBytes.length || view.getUint32(lh, true) !== 0x04034b50) {
    return null;
  }

  const fnameLen = view.getUint16(lh + 26, true);
  const extraLen = view.getUint16(lh + 28, true);
  const dataStart = lh + 30 + fnameLen + extraLen;
  const dataEnd = dataStart + chosen.compressedSize;
  if (dataStart > zipBytes.length || dataEnd > zipBytes.length) {
    return null;
  }

  const compressedSlice = zipBytes.subarray(dataStart, dataEnd);
  if (chosen.compressionMethod === 0) {
    if (compressedSlice.byteLength > MAX_VTT_BYTES) return null;
    return {fileName: chosen.name, bytes: compressedSlice};
  }
  if (chosen.compressionMethod === 8) {
    const decompressed = await decompressDeflateRawCapped(compressedSlice, MAX_VTT_BYTES);
    if (!decompressed) return null;
    return {fileName: chosen.name, bytes: decompressed};
  }
  return null;
}

function canonicalSubdlLangKey(lang?: string): string {
  if (isPtBrHint(lang)) return 'pt-br';
  if (isPortugueseHint(lang)) return 'pt';
  return normalizeLangCode(lang) || 'pt';
}

function buildSubdlVttCacheKey(
  mediaId: string,
  season: number | undefined,
  episode: number | undefined,
  lang?: string,
): string {
  return `subdl-vtt-v3:${mediaId}:s${season ?? ''}:e${episode ?? ''}:${canonicalSubdlLangKey(lang)}`;
}

async function extractEntryBytesFromZip(
  zipBytes: Uint8Array,
  chosen: ZipEntry,
): Promise<Uint8Array | null> {
  if (chosen.uncompressedSize > MAX_VTT_BYTES) return null;
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const lh = chosen.localHeaderOffset;
  if (lh + 30 > zipBytes.length || view.getUint32(lh, true) !== 0x04034b50) {
    return null;
  }
  const fnameLen = view.getUint16(lh + 26, true);
  const extraLen = view.getUint16(lh + 28, true);
  const dataStart = lh + 30 + fnameLen + extraLen;
  const dataEnd = dataStart + chosen.compressedSize;
  if (dataStart > zipBytes.length || dataEnd > zipBytes.length) {
    return null;
  }
  const compressedSlice = zipBytes.subarray(dataStart, dataEnd);
  if (chosen.compressionMethod === 0) {
    return compressedSlice.byteLength <= MAX_VTT_BYTES ? compressedSlice : null;
  }
  if (chosen.compressionMethod === 8) {
    return decompressDeflateRawCapped(compressedSlice, MAX_VTT_BYTES);
  }
  return null;
}

async function extractAllEpisodesFromZip(
  zipBytes: Uint8Array,
  targetSeason: number,
): Promise<Array<{episode: number; fileName: string; vtt: string; cueCount: number}>> {
  const entries = parseZipCentralDirectory(zipBytes);
  const bestByEpisode = new Map<number, {entry: ZipEntry; score: number}>();

  for (const entry of entries) {
    const baseName = entry.name.toLowerCase().split('/').pop() || entry.name.toLowerCase();
    const score = scoreZipSubtitleEntry(entry.name, targetSeason, undefined);
    if (score < 0) continue;

    const parsed = resolveEffectiveSeasonEpisode({texts: [baseName]});
    if (!parsed.episode || parsed.episode <= 0) continue;
    if (parsed.season !== undefined && parsed.season !== targetSeason) continue;

    const existing = bestByEpisode.get(parsed.episode);
    if (!existing || score > existing.score) {
      bestByEpisode.set(parsed.episode, {entry, score});
    }
  }

  const results: Array<{episode: number; fileName: string; vtt: string; cueCount: number}> = [];
  const sortedEntries = [...bestByEpisode.entries()].sort((a, b) => a[0] - b[0]);

  for (const [episode, {entry}] of sortedEntries) {
    const fileBytes = await extractEntryBytesFromZip(zipBytes, entry);
    if (!fileBytes || fileBytes.byteLength === 0) continue;
    const rawText = decodeSubtitleBytes(fileBytes);
    if (looksLikeErrorBody(rawText)) continue;
    const {vtt, cueCount} = convertSubtitleToWebVtt(rawText, entry.name);
    if (cueCount > 0) {
      results.push({episode, fileName: entry.name, vtt, cueCount});
    }
  }

  return results;
}

function findSeasonPackCandidates(
  rawList: SubdlRawSubtitle[],
  targetSeason: number,
): NormalizedSubdlCandidate[] {
  const packs: NormalizedSubdlCandidate[] = [];

  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    if (!item?.url) continue;
    const safeUrl = isAllowedSubdlUrl(item.url);
    if (!safeUrl) continue;

    const lang = String(item.language_code || item.lang || item.language || '').trim();
    const displayName = String(item.language || item.display || lang || '').trim();
    const releaseName = String(
      item.release_name || item.file_name || item.name || item.display || '',
    ).trim();

    if (!isPortugueseHint(lang, `${displayName} ${releaseName}`)) continue;

    const itemSeason =
      typeof item.season_number === 'number' && item.season_number > 0
        ? item.season_number
        : typeof item.season === 'number' && item.season > 0
          ? item.season
          : undefined;
    const itemEpisode =
      typeof item.episode_number === 'number' && item.episode_number > 0
        ? item.episode_number
        : typeof item.episode === 'number' && item.episode > 0
          ? item.episode
          : undefined;

    const parsed = resolveEffectiveSeasonEpisode({
      seasonNumber: itemSeason,
      episodeNumber: itemEpisode,
      texts: [releaseName, String(item.file_name || ''), String(item.name || '')],
    });
    if (parsed.season !== undefined && parsed.season !== targetSeason) continue;

    const isPack =
      Boolean(item.full_season) ||
      isSeasonPackText(releaseName) ||
      (parsed.episode === undefined && safeUrl.pathname.toLowerCase().endsWith('.zip'));
    if (!isPack) continue;

    packs.push({
      id: `pack-${String(item.sub_id ?? item.id ?? i)}`,
      url: safeUrl.toString(),
      lang: lang || DEFAULT_LANGUAGE,
      displayName,
      releaseName,
      isHearingImpaired: Boolean(item.hi || item.isHearingImpaired),
      isFullSeason: true,
      isUnpackedFile: false,
      season: targetSeason,
      rating: typeof item.rating === 'number' ? item.rating : 0,
    });
  }

  return rankSubdlCandidates(packs);
}

async function readResponseBytesCapped(
  res: Response,
  maxBytes: number,
): Promise<Uint8Array | null> {
  const contentLength = Number(res.headers.get('content-length') || '0');
  if (contentLength > maxBytes) {
    await res.body?.cancel().catch(() => {});
    return null;
  }

  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    return buf.byteLength > maxBytes ? null : buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const {value, done} = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  }

  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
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
        Accept: 'application/json, text/vtt, text/plain, application/zip, */*',
        'User-Agent': 'Cineva-Worker/1.0',
        ...headers,
      },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function queryTmdbSearch(
  endpoint: 'movie' | 'tv',
  query: string,
  year: string | undefined,
  language: string,
  tmdbApiKey: string,
): Promise<number | null> {
  const searchUrl = new URL(`${TMDB_BASE}/search/${endpoint}`);
  searchUrl.searchParams.set('query', query);
  searchUrl.searchParams.set('language', language);
  searchUrl.searchParams.set('api_key', tmdbApiKey);
  if (year) {
    searchUrl.searchParams.set(endpoint === 'tv' ? 'first_air_date_year' : 'year', year);
  }

  try {
    const res = await fetchWithTimeout(searchUrl.toString(), FETCH_TIMEOUT_MS);
    if (!res.ok) {
      const bodyText = redactSecret(await res.text().catch(() => ''), tmdbApiKey);
      console.warn('[Cineva Legendas] TMDB search error', {
        endpoint,
        status: res.status,
        language,
        message: bodyText,
      });
      return null;
    }
    const data = (await res.json().catch(() => null)) as {
      results?: Array<{id?: number}>;
    } | null;
    const first = data?.results?.[0];
    return typeof first?.id === 'number' && first.id > 0 ? first.id : null;
  } catch (err) {
    console.warn('[Cineva Legendas] TMDB search failed', {
      endpoint,
      message: err instanceof Error ? redactSecret(err.message, tmdbApiKey) : 'network_error',
    });
    return null;
  }
}

async function resolveImdbFromTmdbId(
  endpoint: 'movie' | 'tv',
  tmdbId: number,
  tmdbApiKey: string,
): Promise<string | null> {
  const extUrl = new URL(`${TMDB_BASE}/${endpoint}/${tmdbId}/external_ids`);
  extUrl.searchParams.set('api_key', tmdbApiKey);
  try {
    const res = await fetchWithTimeout(extUrl.toString(), FETCH_TIMEOUT_MS);
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const data = (await res.json().catch(() => null)) as {imdb_id?: string | null} | null;
    const imdb = data?.imdb_id ? normalizeExternalMediaId(data.imdb_id) : null;
    return imdb && imdb.startsWith('tt') ? imdb : null;
  } catch {
    return null;
  }
}

async function resolveExternalIdByTitle(
  title: string,
  originalTitle: string | undefined,
  mediaType: 'movie' | 'series',
  year: string | undefined,
  tmdbApiKey: string,
): Promise<string | null> {
  const cleanedTitle = cleanMediaTitle(title);
  const cleanedOriginal = originalTitle ? cleanMediaTitle(originalTitle) : '';
  if (!cleanedTitle && !cleanedOriginal) return null;

  const cacheKey = `tmdb-v2:${mediaType}:${cleanedTitle.toLowerCase()}:${cleanedOriginal.toLowerCase()}:${year || ''}`;
  const cached = await readCacheJson<{id: string | null}>(cacheKey);
  if (cached) return cached.id;

  const endpoint: 'movie' | 'tv' = mediaType === 'series' ? 'tv' : 'movie';
  const attempts: Array<{query: string; year?: string; language: string}> = [];

  if (cleanedTitle) {
    if (year) attempts.push({query: cleanedTitle, year, language: 'pt-BR'});
    attempts.push({query: cleanedTitle, language: 'pt-BR'});
  }
  if (cleanedOriginal && cleanedOriginal.toLowerCase() !== cleanedTitle.toLowerCase()) {
    if (year) attempts.push({query: cleanedOriginal, year, language: 'en-US'});
    attempts.push({query: cleanedOriginal, language: 'en-US'});
  }
  if (cleanedTitle) {
    attempts.push({query: cleanedTitle, language: 'en-US'});
  }

  let matchedTmdbId: number | null = null;
  for (const attempt of attempts) {
    matchedTmdbId = await queryTmdbSearch(
      endpoint,
      attempt.query,
      attempt.year,
      attempt.language,
      tmdbApiKey,
    );
    if (matchedTmdbId) break;
  }

  let resolved: string | null = null;
  if (matchedTmdbId) {
    resolved =
      (await resolveImdbFromTmdbId(endpoint, matchedTmdbId, tmdbApiKey)) ||
      String(matchedTmdbId);
  }

  await writeCacheJson(
    cacheKey,
    {id: resolved},
    resolved ? TMDB_HIT_CACHE_TTL_SEC : TMDB_MISS_CACHE_TTL_SEC,
  );
  return resolved;
}

function extractSubdlErrorMessage(rawText: string, apiKey: string): string {
  try {
    const parsed = JSON.parse(rawText) as {error?: unknown; message?: unknown};
    const msg =
      typeof parsed?.error === 'string'
        ? parsed.error
        : typeof parsed?.message === 'string'
          ? parsed.message
          : '';
    if (msg) return redactSecret(msg, apiKey);
  } catch {
    // Non-JSON response body (e.g., HTML/plain text)
  }
  return redactSecret(rawText.replace(/<[^>]+>/g, ' '), apiKey);
}

function classifySubdlPayloadError(rawMessage: string, httpStatus: number): {
  reason: SubtitleFailureReason;
  upstreamStatus?: number;
  detail: string;
} {
  if (httpStatus === 403) {
    return {
      reason: 'api_error',
      upstreamStatus: 403,
      detail: 'SubDL recusou a chave (403)',
    };
  }
  const lower = rawMessage.toLowerCase();
  if (
    httpStatus === 429 ||
    /rate\s*limit|too many requests|quota|daily limit|limit reached|limit exceeded/.test(lower)
  ) {
    return {
      reason: 'rate_limit',
      upstreamStatus: 429,
      detail: 'Limite diário atingido',
    };
  }
  if (/invalid\s*api|unauthorized|forbidden|bad\s*api\s*key/.test(lower)) {
    const status = httpStatus >= 400 ? httpStatus : 401;
    return {
      reason: 'api_error',
      upstreamStatus: status,
      detail:
        status === 403
          ? 'SubDL recusou a chave (403)'
          : formatSubtitleReasonMessage('api_error', status),
    };
  }
  return {
    reason: 'api_error',
    upstreamStatus: httpStatus >= 400 ? httpStatus : undefined,
    detail:
      httpStatus >= 400
        ? formatSubtitleReasonMessage('api_error', httpStatus)
        : rawMessage
          ? rawMessage.slice(0, 48)
          : 'Erro retornado pela API',
  };
}

async function callSubdlSearch(
  params: Record<string, string>,
  apiKey: string,
): Promise<UpstreamCallResult<SubdlApiResponse>> {
  if (Date.now() < subdlRateLimitUntil) {
    return {
      ok: false,
      reason: 'rate_limit',
      upstreamStatus: 429,
      detail: 'Limite diário atingido',
    };
  }

  const reqUrl = new URL(SUBDL_API_BASE);
  for (const [k, v] of Object.entries(params)) {
    reqUrl.searchParams.set(k, v);
  }
  // SubDL v1 expects api_key strictly as a server-side query parameter (no auth headers)
  reqUrl.searchParams.set('api_key', apiKey);

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('Timeout')), FETCH_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(reqUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers: {
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    const rawText = await res.text();

    if (res.status === 403) {
      const safeMsg = extractSubdlErrorMessage(rawText, apiKey);
      console.warn('[Cineva Legendas] SubDL recusou a chave', {
        status: 403,
        message: safeMsg,
      });
      return {
        ok: false,
        reason: 'api_error',
        upstreamStatus: 403,
        detail: 'SubDL recusou a chave (403)',
      };
    }

    if (res.status === 429) {
      subdlRateLimitUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS;
      console.warn('[Cineva Legendas] SubDL rate limit', {
        status: 429,
        message: extractSubdlErrorMessage(rawText, apiKey),
      });
      return {
        ok: false,
        reason: 'rate_limit',
        upstreamStatus: 429,
        detail: 'Limite diário atingido',
      };
    }

    if (res.status === 404) {
      return {ok: true, data: {status: true, subtitles: []}};
    }

    if (!res.ok) {
      const safeMsg = extractSubdlErrorMessage(rawText, apiKey);
      console.warn('[Cineva Legendas] SubDL HTTP error', {
        status: res.status,
        message: safeMsg,
      });
      const classified = classifySubdlPayloadError(safeMsg, res.status);
      return {ok: false, ...classified};
    }

    let parsed: SubdlApiResponse | null = null;
    try {
      parsed = JSON.parse(rawText) as SubdlApiResponse;
    } catch {
      console.warn('[Cineva Legendas] SubDL invalid JSON', {
        status: res.status,
        message: redactSecret(rawText.replace(/<[^>]+>/g, ' '), apiKey),
      });
      return {
        ok: false,
        reason: 'api_error',
        upstreamStatus: res.status,
        detail: 'Resposta inválida da API',
      };
    }

    if (parsed && parsed.status === false) {
      const errMsg = redactSecret(parsed.error || parsed.message || '', apiKey);
      // SubDL sometimes returns status:false with "can't find" / "not found" for genuine empty matches
      if (/no subtitle|not found|can'?t find|nothing found/i.test(errMsg)) {
        return {ok: true, data: {status: true, subtitles: []}};
      }
      console.warn('[Cineva Legendas] SubDL payload error', {
        status: res.status,
        message: errMsg,
      });
      const classified = classifySubdlPayloadError(errMsg, res.status);
      if (classified.reason === 'rate_limit') {
        subdlRateLimitUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS;
      }
      return {ok: false, ...classified};
    }

    return {ok: true, data: parsed || {status: true, subtitles: []}};
  } catch (err) {
    const isTimeout = err instanceof Error && /timeout|abort/i.test(err.message);
    console.warn('[Cineva Legendas] SubDL fetch failure', {
      status: isTimeout ? 'timeout' : 'network_error',
      message: err instanceof Error ? redactSecret(err.message, apiKey) : 'network_error',
    });
    return {
      ok: false,
      reason: isTimeout ? 'timeout' : 'api_error',
      detail: isTimeout ? 'Tempo esgotado na API' : 'Falha ao conectar à API',
    };
  }
}

function expandSubdlCandidates(
  rawList: SubdlRawSubtitle[],
  targetSeason?: number,
  targetEpisode?: number,
  requirePortuguese = false,
): NormalizedSubdlCandidate[] {
  const out: NormalizedSubdlCandidate[] = [];

  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    const lang = String(item.language_code || item.lang || item.language || '').trim();
    const displayName = String(item.language || item.display || lang || '').trim();
    const releaseName = String(
      item.release_name || item.file_name || item.name || item.display || '',
    ).trim();

    if (requirePortuguese && !isPortugueseHint(lang, `${displayName} ${releaseName}`)) {
      continue;
    }

    const baseId = String(item.sub_id ?? item.id ?? i);
    const isHi = Boolean(item.hi || item.isHearingImpaired);
    const rating = typeof item.rating === 'number' ? item.rating : 0;
    const itemSeason =
      typeof item.season_number === 'number' && item.season_number > 0
        ? item.season_number
        : typeof item.season === 'number' && item.season > 0
          ? item.season
          : undefined;
    const itemEpisode =
      typeof item.episode_number === 'number' && item.episode_number > 0
        ? item.episode_number
        : typeof item.episode === 'number' && item.episode > 0
          ? item.episode
          : undefined;

    const itemIsSeasonPack = Boolean(item.full_season) || isSeasonPackText(releaseName);

    // Inspect unpack_files for season packs when available (exact season & episode match only)
    if (Array.isArray(item.unpack_files) && item.unpack_files.length > 0) {
      let matchedUnpacked = false;
      for (let j = 0; j < item.unpack_files.length; j++) {
        const uf = item.unpack_files[j];
        if (!uf?.url) continue;
        const safeUrl = isAllowedSubdlUrl(uf.url);
        if (!safeUrl) continue;

        const ufName = String(uf.file_name || uf.filename || uf.name || '').trim();
        const parsedUf = resolveEffectiveSeasonEpisode({
          seasonNumber: uf.season_number ?? uf.season ?? itemSeason,
          episodeNumber: uf.episode_number ?? uf.episode,
          texts: [ufName, releaseName],
        });

        if (targetSeason !== undefined && targetEpisode !== undefined) {
          if (parsedUf.season !== targetSeason || parsedUf.episode !== targetEpisode) {
            continue;
          }
          matchedUnpacked = true;
          out.push({
            id: `${baseId}-u${j}`,
            url: safeUrl.toString(),
            lang: lang || DEFAULT_LANGUAGE,
            displayName,
            releaseName: ufName || releaseName,
            isHearingImpaired: isHi,
            isFullSeason: false,
            isUnpackedFile: true,
            season: parsedUf.season,
            episode: parsedUf.episode,
            rating,
          });
        } else {
          if (targetSeason !== undefined && parsedUf.season !== undefined && parsedUf.season !== targetSeason) {
            continue;
          }
          out.push({
            id: `${baseId}-u${j}`,
            url: safeUrl.toString(),
            lang: lang || DEFAULT_LANGUAGE,
            displayName,
            releaseName: ufName || releaseName,
            isHearingImpaired: isHi,
            isFullSeason: false,
            isUnpackedFile: true,
            season: parsedUf.season,
            episode: parsedUf.episode,
            rating,
          });
        }
      }
      if (matchedUnpacked || itemIsSeasonPack) continue;
    }

    // Never treat a full-season pack zip as a single episode subtitle
    if (itemIsSeasonPack) {
      continue;
    }

    if (!item.url) continue;
    const safeUrl = isAllowedSubdlUrl(item.url);
    if (!safeUrl) continue;

    // For individual episode requests, confirm season and episode match release/file name or metadata
    if (targetSeason !== undefined && targetEpisode !== undefined) {
      const parsedItem = resolveEffectiveSeasonEpisode({
        seasonNumber: itemSeason,
        episodeNumber: itemEpisode,
        texts: [
          String(item.file_name || ''),
          String(item.name || ''),
          String(item.release_name || ''),
          String(item.display || ''),
        ],
      });
      if (parsedItem.season !== undefined && parsedItem.season !== targetSeason) {
        continue;
      }
      if (parsedItem.episode !== undefined && parsedItem.episode !== targetEpisode) {
        continue;
      }
      // Require exact season + episode confirmation when the release/metadata names either one
      if (parsedItem.episode !== targetEpisode) {
        continue;
      }
      out.push({
        id: baseId,
        url: safeUrl.toString(),
        lang: lang || DEFAULT_LANGUAGE,
        displayName,
        releaseName,
        isHearingImpaired: isHi,
        isFullSeason: false,
        isUnpackedFile: false,
        season: parsedItem.season ?? targetSeason,
        episode: parsedItem.episode,
        rating,
      });
      continue;
    }

    out.push({
      id: baseId,
      url: safeUrl.toString(),
      lang: lang || DEFAULT_LANGUAGE,
      displayName,
      releaseName,
      isHearingImpaired: isHi,
      isFullSeason: false,
      isUnpackedFile: false,
      season: itemSeason,
      episode: itemEpisode,
      rating,
    });
  }

  return out;
}

function rankSubdlCandidates(candidates: NormalizedSubdlCandidate[]): NormalizedSubdlCandidate[] {
  return [...candidates].sort((a, b) => {
    const score = (c: NormalizedSubdlCandidate): number => {
      let s = 0;
      if (isPtBrHint(c.lang, c.displayName)) s += 100;
      else if (isPortugueseHint(c.lang, c.displayName)) s += 60;
      if (!c.isFullSeason) s += 30;
      if (c.isUnpackedFile) s += 10;
      if (!c.isHearingImpaired) s += 8;
      s += Math.min(Math.max(c.rating, 0), 10);
      return s;
    };
    return score(b) - score(a);
  });
}

async function buildSubdlTracks(
  candidates: NormalizedSubdlCandidate[],
  helpers: SubtitleTokenHelpers,
  apiKey: string,
  targetSeason?: number,
  targetEpisode?: number,
  mediaId?: string,
): Promise<SubtitleTrack[]> {
  const ranked = rankSubdlCandidates(candidates);
  const seen = new Set<string>();
  const unique: NormalizedSubdlCandidate[] = [];
  for (const c of ranked) {
    if (seen.has(c.url)) continue;
    seen.add(c.url);
    unique.push(c);
    if (unique.length >= 8) break;
  }

  const exp = Math.floor(Date.now() / 1000) + PROXY_TOKEN_TTL_SEC;
  const tracks: SubtitleTrack[] = [];

  for (let i = 0; i < unique.length; i++) {
    const c = unique[i];
    const safeUrl = isAllowedSubdlUrl(c.url);
    if (!safeUrl) continue;

    // Never allow any API key to slip into the proxy token URL
    if (safeUrl.searchParams.has('api_key') || safeUrl.searchParams.get('api_key') === apiKey) {
      safeUrl.searchParams.delete('api_key');
    }
    if (safeUrl.searchParams.has('key')) {
      safeUrl.searchParams.delete('key');
    }

    const token = await helpers.encryptToken({
      url: safeUrl.toString(),
      lang: c.lang || DEFAULT_LANGUAGE,
      provider: 'subdl',
      mediaId,
      season: c.isFullSeason ? targetSeason : c.season,
      episode: c.isFullSeason ? targetEpisode : c.episode,
      exp,
    } satisfies SubtitleProxyTokenPayload);

    tracks.push({
      id: `subdl-${c.id}-${normalizeLangCode(c.lang) || 'pt'}`,
      label: formatSubdlTrackLabel(c, i, unique.length),
      language: c.lang || DEFAULT_LANGUAGE,
      url: `/api/legendas/vtt?st=${encodeURIComponent(token)}`,
      isTranslated: false,
      isHearingImpaired: c.isHearingImpaired,
      source: 'SubDL',
    });
  }

  return tracks;
}

function subtitleErrorResponse(
  status: number,
  diagnostic: string,
  extraHeaders: Record<string, string> = {},
): Response {
  const safeDiag = diagnostic.replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
  return new Response('WEBVTT\n\n', {
    status,
    headers: {
      'Content-Type': 'text/vtt; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Cineva-Subtitle-Cues': '0',
      'X-Cineva-Subtitle-Error': safeDiag,
      ...extraHeaders,
    },
  });
}

async function handleSubtitleVttProxy(
  url: URL,
  env: SubtitlesEnv,
  helpers: SubtitleTokenHelpers,
): Promise<Response> {
  const st = url.searchParams.get('st') || '';
  if (!st || st.length > 4096) {
    return subtitleErrorResponse(404, 'busca ok, download falhou (token inválido)');
  }

  const payload = await helpers.decryptToken<SubtitleProxyTokenPayload>(st);
  if (!payload?.url) {
    return subtitleErrorResponse(404, 'busca ok, download falhou (token expirado)');
  }

  const isSubdl =
    payload.provider === 'subdl' || Boolean(isAllowedSubdlUrl(payload.url));
  const allowedUrl = isSubdl
    ? isAllowedSubdlUrl(payload.url)
    : isAllowedWyzieUrl(payload.url);

  if (!allowedUrl) {
    return subtitleErrorResponse(400, 'busca ok, download falhou (endereço inválido)');
  }

  const cacheKey = isSubdl
    ? payload.mediaId
      ? buildSubdlVttCacheKey(payload.mediaId, payload.season, payload.episode, payload.lang)
      : `subdl-vtt-v3:${allowedUrl.hostname}${allowedUrl.pathname}${allowedUrl.search}:s${payload.season ?? ''}:e${payload.episode ?? ''}`
    : `vtt-v3:${allowedUrl.hostname}${allowedUrl.pathname}${allowedUrl.search}`;

  const cachedVtt = await readCacheText(cacheKey);
  if (cachedVtt) {
    const cachedCueCount = parseWebVttCues(cachedVtt).length;
    if (cachedCueCount > 0) {
      return new Response(cachedVtt, {
        status: 200,
        headers: {
          'Content-Type': 'text/vtt; charset=utf-8',
          'Cache-Control': `public, max-age=${VTT_CACHE_TTL_SEC}`,
          'X-Cineva-Subtitle-Cache': 'HIT',
          'X-Cineva-Subtitle-Cues': String(cachedCueCount),
        },
      });
    }
  }

  // Respect active SubDL download cooldown (shared via memory + edge cache) before hitting upstream
  if (isSubdl) {
    const remainingCooldownSec = await getDownloadRateLimitRemainingSec();
    if (remainingCooldownSec > 0) {
      return subtitleErrorResponse(429, DL_RATE_LIMIT_MSG, {
        'Retry-After': String(remainingCooldownSec),
      });
    }
  }

  const fetchUrl = new URL(allowedUrl.toString());
  const baseHeaders: Record<string, string> = {
    Accept: 'application/zip, application/octet-stream, text/vtt, text/plain, */*',
    'User-Agent': BROWSER_USER_AGENT,
  };

  const secretKey = isSubdl
    ? cleanSecretKey(env?.SUBDL_API_KEY)
    : cleanSecretKey(env?.WYZIE_API_KEY);

  // Authenticate SubDL downloads strictly inside the Worker from the very first attempt
  if (isSubdl && secretKey && isSubdlHost(fetchUrl.hostname)) {
    fetchUrl.searchParams.set('api_key', secretKey);
  }

  if (!isSubdl && !fetchUrl.searchParams.has('to')) {
    fetchUrl.searchParams.set('to', 'vtt');
  }

  try {
    let currentUrl = fetchUrl;
    let upstream: Response | null = null;
    let redirectBlocked = false;

    for (let hop = 0; hop < 5; hop++) {
      const hopHeaders: Record<string, string> = {...baseHeaders};
      const host = currentUrl.hostname.toLowerCase();
      if (!isSubdl && secretKey && (host === 'wyzie.io' || host.endsWith('.wyzie.io'))) {
        hopHeaders['X-API-Key'] = secretKey;
      }

      const res = await fetchWithTimeout(currentUrl.toString(), DOWNLOAD_TIMEOUT_MS, hopHeaders);

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        await res.body?.cancel().catch(() => {});
        if (!location) {
          redirectBlocked = true;
          break;
        }
        const resolvedLoc = new URL(location, currentUrl).toString();
        const nextUrl = isSubdl
          ? isSafeHttpsRedirectUrl(resolvedLoc, true)
          : isAllowedWyzieUrl(resolvedLoc);
        if (!nextUrl) {
          redirectBlocked = true;
          break;
        }
        // Never leak api_key onto external redirect hosts
        if (isSubdl && !isSubdlHost(nextUrl.hostname) && nextUrl.searchParams.has('api_key')) {
          nextUrl.searchParams.delete('api_key');
        }
        currentUrl = nextUrl;
        continue;
      }

      upstream = res;
      break;
    }

    if (!upstream) {
      const stageMsg = redirectBlocked
        ? 'busca ok, download falhou (redirecionamento)'
        : 'busca ok, download falhou (redirecionamento)';
      console.warn('[Cineva Legendas] Download interrompido', {
        stage: 'download',
        status: 'redirect_error',
      });
      return subtitleErrorResponse(502, stageMsg);
    }

    if (!upstream.ok) {
      const status = upstream.status;
      if (isSubdl && status === 429) {
        const retryAfterSec = parseRetryAfterSeconds(upstream.headers.get('retry-after'));
        await upstream.body?.cancel().catch(() => {});
        await setDownloadRateLimitCooldown(retryAfterSec);
        console.warn('[Cineva Legendas] Download limitado (429)', {
          stage: 'download',
          status: 429,
          retryAfterSec,
        });
        return subtitleErrorResponse(429, DL_RATE_LIMIT_MSG, {
          'Retry-After': String(retryAfterSec),
        });
      }
      console.warn('[Cineva Legendas] Download falhou', {
        stage: 'download',
        status,
      });
      await upstream.body?.cancel().catch(() => {});
      return subtitleErrorResponse(
        status >= 400 && status < 600 ? status : 404,
        `busca ok, download falhou (HTTP ${status})`,
      );
    }

    const bytes = await readResponseBytesCapped(
      upstream,
      isSubdl ? MAX_ZIP_BYTES : MAX_VTT_BYTES,
    );
    if (!bytes) {
      console.warn('[Cineva Legendas] Arquivo excedeu limite', {
        stage: 'download',
        status: 413,
      });
      return subtitleErrorResponse(413, 'busca ok, download falhou (HTTP 413)');
    }
    if (bytes.byteLength === 0) {
      console.warn('[Cineva Legendas] Arquivo baixado vazio', {
        stage: 'download',
        status: 'empty_body',
      });
      return subtitleErrorResponse(422, 'arquivo vazio');
    }

    let rawText = '';
    let fileName = currentUrl.pathname;

    // Only unzip when bytes truly start with ZIP PK magic (direct .srt files work even if URL ends in .zip)
    if (isZipMagic(bytes)) {
      const extracted = await extractSubtitleFromZip(bytes, payload.season, payload.episode);
      if (!extracted) {
        console.warn('[Cineva Legendas] ZIP sem arquivo do episódio', {
          stage: 'unzip',
          status: 'missing_episode_in_zip',
          season: payload.season,
          episode: payload.episode,
        });
        return subtitleErrorResponse(404, 'zip sem arquivo do episódio');
      }
      fileName = extracted.fileName;
      rawText = decodeSubtitleBytes(extracted.bytes);
    } else {
      rawText = decodeSubtitleBytes(bytes);
    }

    if (looksLikeErrorBody(rawText)) {
      console.warn('[Cineva Legendas] Download retornou página de erro', {
        stage: 'parse',
        status: 'invalid_body',
      });
      return subtitleErrorResponse(422, 'busca ok, download falhou (resposta inválida)');
    }

    const {vtt: vttText, cueCount} = convertSubtitleToWebVtt(rawText, fileName);
    if (cueCount === 0) {
      console.warn('[Cineva Legendas] Legenda sem falas válidas', {
        stage: 'convert',
        status: 'zero_cues',
      });
      return subtitleErrorResponse(422, 'arquivo vazio');
    }

    await writeCacheText(
      cacheKey,
      vttText,
      'text/vtt; charset=utf-8',
      VTT_CACHE_TTL_SEC,
    );

    return new Response(vttText, {
      status: 200,
      headers: {
        'Content-Type': 'text/vtt; charset=utf-8',
        'Cache-Control': `public, max-age=${VTT_CACHE_TTL_SEC}`,
        'X-Cineva-Subtitle-Cache': 'MISS',
        'X-Cineva-Subtitle-Cues': String(cueCount),
      },
    });
  } catch (err) {
    const isTimeout = err instanceof Error && /timeout|abort/i.test(err.message);
    console.warn('[Cineva Legendas] Download exception', {
      stage: 'download',
      status: isTimeout ? 'timeout' : 'network_error',
    });
    return subtitleErrorResponse(
      isTimeout ? 504 : 502,
      isTimeout ? 'busca ok, download falhou (timeout)' : 'busca ok, download falhou (rede)',
    );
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
  // Read strictly from env.SUBDL_API_KEY and strip any accidental whitespace/newlines
  const rawSubdlKey = env?.SUBDL_API_KEY;
  const apiKey = cleanSecretKey(rawSubdlKey);
  if (!apiKey) {
    console.warn('[Cineva Legendas] Secret ausente ou vazia no Worker', {
      variableName: 'SUBDL_API_KEY',
      hasBinding: Boolean(env && Object.prototype.hasOwnProperty.call(env, 'SUBDL_API_KEY')),
      isString: typeof rawSubdlKey === 'string',
      isEmpty: apiKey.length === 0,
    });
    return jsonResponse(
      {
        ok: false,
        tracks: [],
        reason: 'missing_key',
        detail: formatSubtitleReasonMessage('missing_key'),
      } satisfies SubtitlesSearchResponse,
      200,
    );
  }

  const language = normalizeLanguageParam(url.searchParams.get('language'));
  const scope = (url.searchParams.get('scope') || '').trim().toLowerCase();
  const rawSeasonParam = normalizePositiveInt(url.searchParams.get('season'), true);
  const rawEpisodeParam = normalizePositiveInt(url.searchParams.get('episode'), false);
  const rawType = (url.searchParams.get('type') || '').trim().toLowerCase();
  const rawTitle = (url.searchParams.get('title') || '').trim();
  const rawOriginalTitle = (url.searchParams.get('originalTitle') || '').trim();
  const rawEpisodeTitle = (url.searchParams.get('episodeTitle') || '').trim();
  const mediaType: 'movie' | 'series' =
    rawType === 'series' || rawSeasonParam !== undefined || rawEpisodeParam !== undefined
      ? 'series'
      : 'movie';

  const parsedEp = resolveEffectiveSeasonEpisode({
    seasonNumber: rawSeasonParam,
    episodeNumber: rawEpisodeParam,
    texts: [rawEpisodeTitle, rawTitle],
  });
  const season = parsedEp.season ?? rawSeasonParam;
  const episode = parsedEp.episode ?? rawEpisodeParam;

  if (mediaType === 'series' && scope !== 'season' && (season === undefined || episode === undefined)) {
    return jsonResponse(
      {
        ok: false,
        season,
        episode,
        language,
        tracks: [],
        reason: 'missing_episode',
        detail: formatSubtitleReasonMessage('missing_episode'),
      } satisfies SubtitlesSearchResponse,
      200,
    );
  }

  if (scope === 'season' && season === undefined) {
    return jsonResponse(
      {
        ok: false,
        language,
        episodes: {},
        reason: 'missing_episode',
        detail: formatSubtitleReasonMessage('missing_episode'),
      } satisfies SeasonSubtitlesResponse,
      200,
    );
  }

  let mediaId =
    normalizeExternalMediaId(url.searchParams.get('id')) ||
    normalizeExternalMediaId(url.searchParams.get('imdbId')) ||
    normalizeExternalMediaId(url.searchParams.get('tmdbId'));

  let lookupTitle = rawTitle;
  let lookupOriginalTitle = rawOriginalTitle;
  let lookupYear =
    extractYearFromText(url.searchParams.get('year')) ||
    extractYearFromText(rawTitle) ||
    extractYearFromText(rawOriginalTitle);
  const itemId = (url.searchParams.get('itemId') || '').trim();

  if (!mediaId && itemId && helpers.resolveExternalIds) {
    const resolvedFromSession = await helpers
      .resolveExternalIds(itemId, mediaType)
      .catch(() => null);
    if (resolvedFromSession) {
      mediaId =
        normalizeExternalMediaId(resolvedFromSession.imdbId) ||
        normalizeExternalMediaId(resolvedFromSession.tmdbId);
      if (!lookupTitle && resolvedFromSession.title) {
        lookupTitle = resolvedFromSession.title.trim();
      }
      if (!lookupOriginalTitle && resolvedFromSession.originalTitle) {
        lookupOriginalTitle = resolvedFromSession.originalTitle.trim();
      }
      if (!lookupYear && resolvedFromSession.year) {
        lookupYear = extractYearFromText(resolvedFromSession.year);
      }
    }
  }

  if (!mediaId && (lookupTitle || lookupOriginalTitle) && env.TMDB_API_KEY?.trim()) {
    mediaId = await resolveExternalIdByTitle(
      lookupTitle,
      lookupOriginalTitle || undefined,
      mediaType,
      lookupYear,
      env.TMDB_API_KEY.trim(),
    );
  }

  if (!mediaId) {
    return jsonResponse(
      {
        ok: false,
        season,
        episode,
        language,
        tracks: [],
        reason: 'unidentified_title',
        detail: formatSubtitleReasonMessage('unidentified_title'),
      } satisfies SubtitlesSearchResponse,
      200,
    );
  }

  const baseParams: Record<string, string> = {
    type: mediaType === 'series' ? 'tv' : 'movie',
    unpack: '1',
    subs_per_page: '30',
  };
  if (mediaId.startsWith('tt')) {
    baseParams.imdb_id = mediaId;
  } else {
    baseParams.tmdb_id = mediaId;
  }
  if (lookupYear) {
    baseParams.year = lookupYear;
  }

  // Whole-season batch lookup via SubDL (season pack ZIP first, then individual episode tracks)
  if (scope === 'season' && season !== undefined) {
    const canonicalLang = canonicalSubdlLangKey(language);
    const seasonCacheKey = `subdl-season-v3:${mediaId}:s${season}:${canonicalLang}`;
    const cachedSeason = await readCacheJson<SeasonSubtitlesResponse>(seasonCacheKey);
    if (cachedSeason && cachedSeason.ok) {
      const preparedEps: number[] = [];
      for (const epKey of Object.keys(cachedSeason.episodes || {})) {
        const epNum = Number(epKey);
        if (!Number.isFinite(epNum) || epNum <= 0) continue;
        const hitPtBr = await readCacheText(buildSubdlVttCacheKey(mediaId, season, epNum, 'pt-br'));
        const hitPt = !hitPtBr
          ? await readCacheText(buildSubdlVttCacheKey(mediaId, season, epNum, 'pt'))
          : hitPtBr;
        if (hitPt) preparedEps.push(epNum);
      }
      preparedEps.sort((a, b) => a - b);
      return jsonResponse(
        {
          ...cachedSeason,
          preparedEpisodes: preparedEps,
          totalEpisodes: Math.max(
            cachedSeason.totalEpisodes || 0,
            Object.keys(cachedSeason.episodes || {}).length,
          ),
          cached: true,
        },
        200,
        300,
      );
    }

    const baseSeasonParams: Record<string, string> = {
      ...baseParams,
      season_number: String(season),
    };

    // Step 1: languages=PT_BR (no episode_number so SubDL returns season packs and all episodes)
    let seasonRes = await callSubdlSearch({...baseSeasonParams, languages: 'PT_BR'}, apiKey);
    if (!seasonRes.ok) {
      return jsonResponse(
        {
          ok: false,
          id: mediaId,
          season,
          language,
          episodes: {},
          reason: seasonRes.reason,
          upstreamStatus: seasonRes.upstreamStatus,
          detail: seasonRes.detail,
        } satisfies SeasonSubtitlesResponse,
        200,
      );
    }

    let rawSubs = Array.isArray(seasonRes.data.subtitles) ? seasonRes.data.subtitles : [];
    // Step 2: languages=PT if PT_BR returned empty
    if (rawSubs.length === 0) {
      const ptSeasonRes = await callSubdlSearch({...baseSeasonParams, languages: 'PT'}, apiKey);
      if (ptSeasonRes.ok) {
        seasonRes = ptSeasonRes;
        rawSubs = Array.isArray(ptSeasonRes.data.subtitles) ? ptSeasonRes.data.subtitles : [];
      } else if (ptSeasonRes.reason === 'rate_limit' || ptSeasonRes.upstreamStatus === 403 || ptSeasonRes.upstreamStatus === 401) {
        return jsonResponse(
          {
            ok: false,
            id: mediaId,
            season,
            language,
            episodes: {},
            reason: ptSeasonRes.reason,
            upstreamStatus: ptSeasonRes.upstreamStatus,
            detail: ptSeasonRes.detail,
          } satisfies SeasonSubtitlesResponse,
          200,
        );
      }
    }

    // Step 3: unfiltered search with local Portuguese filter if still empty
    if (rawSubs.length === 0) {
      const anySeasonRes = await callSubdlSearch(baseSeasonParams, apiKey);
      if (anySeasonRes.ok) {
        rawSubs = (Array.isArray(anySeasonRes.data.subtitles) ? anySeasonRes.data.subtitles : []).filter(
          (item) =>
            isPortugueseHint(
              String(item.language_code || item.lang || item.language || ''),
              String(item.release_name || item.file_name || item.name || ''),
            ),
        );
      }
    }

    // Prefer downloading and unpacking ONE full-season pack ZIP to serve every episode from shared cache
    const packCandidates = findSeasonPackCandidates(rawSubs, season);
    if (packCandidates.length > 0) {
      const bestPack = packCandidates[0];
      const remainingCooldownSec = await getDownloadRateLimitRemainingSec();
      if (remainingCooldownSec > 0) {
        return jsonResponse(
          {
            ok: false,
            id: mediaId,
            season,
            language,
            episodes: {},
            reason: 'rate_limit',
            upstreamStatus: 429,
            retryAfterSec: remainingCooldownSec,
            detail: DL_RATE_LIMIT_MSG,
          } satisfies SeasonSubtitlesResponse,
          200,
        );
      }

      const packStartUrl = isAllowedSubdlUrl(bestPack.url);
      if (packStartUrl) {
        if (isSubdlHost(packStartUrl.hostname)) {
          packStartUrl.searchParams.set('api_key', apiKey);
        }
        try {
          let currentUrl = packStartUrl;
          let upstream: Response | null = null;
          for (let hop = 0; hop < 5; hop++) {
            const res = await fetchWithTimeout(currentUrl.toString(), DOWNLOAD_TIMEOUT_MS, {
              Accept: 'application/zip, application/octet-stream, */*',
              'User-Agent': BROWSER_USER_AGENT,
            });
            if (res.status >= 300 && res.status < 400) {
              const loc = res.headers.get('location');
              await res.body?.cancel().catch(() => {});
              if (!loc) break;
              const nextUrl = isSafeHttpsRedirectUrl(new URL(loc, currentUrl).toString(), true);
              if (!nextUrl) break;
              if (!isSubdlHost(nextUrl.hostname) && nextUrl.searchParams.has('api_key')) {
                nextUrl.searchParams.delete('api_key');
              }
              currentUrl = nextUrl;
              continue;
            }
            upstream = res;
            break;
          }

          if (upstream) {
            if (upstream.status === 429) {
              const retryAfterSec = parseRetryAfterSeconds(upstream.headers.get('retry-after'));
              await upstream.body?.cancel().catch(() => {});
              await setDownloadRateLimitCooldown(retryAfterSec);
              console.warn('[Cineva Legendas] Pacote da temporada limitado (429)', {
                stage: 'season_pack_download',
                status: 429,
                retryAfterSec,
              });
              return jsonResponse(
                {
                  ok: false,
                  id: mediaId,
                  season,
                  language,
                  episodes: {},
                  reason: 'rate_limit',
                  upstreamStatus: 429,
                  retryAfterSec,
                  detail: DL_RATE_LIMIT_MSG,
                } satisfies SeasonSubtitlesResponse,
                200,
              );
            }

            if (upstream.ok) {
              const packBytes = await readResponseBytesCapped(upstream, MAX_SEASON_PACK_ZIP_BYTES);
              if (packBytes && isZipMagic(packBytes)) {
                const extractedList = await extractAllEpisodesFromZip(packBytes, season);
                if (extractedList.length > 0) {
                  const packLangKey = canonicalSubdlLangKey(bestPack.lang);
                  const exp = Math.floor(Date.now() / 1000) + PROXY_TOKEN_TTL_SEC;
                  const episodesMap: Record<string, SubtitleTrack[]> = {};
                  const preparedEpisodes: number[] = [];

                  for (const item of extractedList) {
                    const epCacheKey = buildSubdlVttCacheKey(mediaId, season, item.episode, packLangKey);
                    await writeCacheText(epCacheKey, item.vtt, 'text/vtt; charset=utf-8', VTT_CACHE_TTL_SEC);

                    const token = await helpers.encryptToken({
                      url: bestPack.url,
                      lang: packLangKey,
                      provider: 'subdl',
                      mediaId,
                      season,
                      episode: item.episode,
                      exp,
                    } satisfies SubtitleProxyTokenPayload);

                    episodesMap[String(item.episode)] = [
                      {
                        id: `subdl-pack-${bestPack.id}-e${item.episode}-${packLangKey}`,
                        label: formatSubdlTrackLabel(bestPack, 0, 1),
                        language: packLangKey === 'pt-br' ? 'pt-BR' : 'pt',
                        url: `/api/legendas/vtt?st=${encodeURIComponent(token)}`,
                        isTranslated: false,
                        isHearingImpaired: bestPack.isHearingImpaired,
                        source: 'SubDL',
                      },
                    ];
                    preparedEpisodes.push(item.episode);
                  }

                  preparedEpisodes.sort((a, b) => a - b);
                  const packResponse: SeasonSubtitlesResponse = {
                    ok: true,
                    id: mediaId,
                    season,
                    language,
                    episodes: episodesMap,
                    mode: 'pack',
                    preparedEpisodes,
                    totalEpisodes: preparedEpisodes.length,
                  };
                  await writeCacheJson(seasonCacheKey, packResponse, SEARCH_CACHE_TTL_SEC);
                  return jsonResponse(packResponse, 200, 300);
                }
              }
            } else {
              console.warn('[Cineva Legendas] Pacote da temporada falhou', {
                stage: 'season_pack_download',
                status: upstream.status,
              });
              await upstream.body?.cancel().catch(() => {});
            }
          }
        } catch (err) {
          const isTimeout = err instanceof Error && /timeout|abort/i.test(err.message);
          console.warn('[Cineva Legendas] Pacote da temporada exception', {
            stage: 'season_pack_download',
            status: isTimeout ? 'timeout' : 'network_error',
          });
        }
      }
    }

    // Fallback when no usable season pack exists: return individual episode tracks for ordered background preparation
    const grouped = new Map<number, NormalizedSubdlCandidate[]>();
    for (const c of expandSubdlCandidates(rawSubs, season, undefined, true)) {
      if (c.episode && c.episode > 0) {
        const list = grouped.get(c.episode) || [];
        list.push(c);
        grouped.set(c.episode, list);
      }
    }

    const episodesMap: Record<string, SubtitleTrack[]> = {};
    const preparedEpisodes: number[] = [];
    for (const [epNum, list] of grouped.entries()) {
      const built = await buildSubdlTracks(list, helpers, apiKey, season, epNum, mediaId);
      if (built.length > 0) {
        episodesMap[String(epNum)] = built;
        const hitPtBr = await readCacheText(buildSubdlVttCacheKey(mediaId, season, epNum, 'pt-br'));
        const hitPt = !hitPtBr
          ? await readCacheText(buildSubdlVttCacheKey(mediaId, season, epNum, 'pt'))
          : hitPtBr;
        if (hitPt) preparedEpisodes.push(epNum);
      }
    }

    preparedEpisodes.sort((a, b) => a - b);
    const totalFound = Object.keys(episodesMap).length;
    const hasAny = totalFound > 0;
    const responsePayload: SeasonSubtitlesResponse = {
      ok: true,
      id: mediaId,
      season,
      language,
      episodes: episodesMap,
      mode: 'individual',
      preparedEpisodes,
      totalEpisodes: totalFound,
      reason: hasAny ? undefined : 'no_pt_subtitle',
      detail: hasAny ? undefined : formatSubtitleReasonMessage('no_pt_subtitle'),
    };

    await writeCacheJson(
      seasonCacheKey,
      responsePayload,
      hasAny ? SEARCH_CACHE_TTL_SEC : EMPTY_CACHE_TTL_SEC,
    );
    return jsonResponse(responsePayload, 200, hasAny ? 300 : 120);
  }

  // Single movie or episode lookup via SubDL
  const itemCacheKey = `subdl-v4:${mediaId}:s${season ?? ''}:e${episode ?? ''}:${language.toLowerCase()}`;
  const cachedItem = await readCacheJson<SubtitlesSearchResponse>(itemCacheKey);
  if (cachedItem) {
    return jsonResponse({...cachedItem, cached: true}, 200, 3600);
  }

  const itemParams: Record<string, string> = {...baseParams};
  if (season !== undefined && episode !== undefined) {
    itemParams.season_number = String(season);
    itemParams.episode_number = String(episode);
  }

  // Step 1: languages=PT_BR
  const ptBrRes = await callSubdlSearch({...itemParams, languages: 'PT_BR'}, apiKey);
  if (!ptBrRes.ok) {
    return jsonResponse(
      {
        ok: false,
        id: mediaId,
        season,
        episode,
        language,
        tracks: [],
        reason: ptBrRes.reason,
        upstreamStatus: ptBrRes.upstreamStatus,
        detail: ptBrRes.detail,
      } satisfies SubtitlesSearchResponse,
      200,
    );
  }

  let candidates = expandSubdlCandidates(
    Array.isArray(ptBrRes.data.subtitles) ? ptBrRes.data.subtitles : [],
    season,
    episode,
    false,
  );
  let fallbackError: {
    reason: SubtitleFailureReason;
    upstreamStatus?: number;
    detail: string;
  } | null = null;

  // Step 2: if PT_BR returned empty, try languages=PT
  if (candidates.length === 0) {
    const ptRes = await callSubdlSearch({...itemParams, languages: 'PT'}, apiKey);
    if (ptRes.ok) {
      candidates = expandSubdlCandidates(
        Array.isArray(ptRes.data.subtitles) ? ptRes.data.subtitles : [],
        season,
        episode,
        false,
      );
    } else {
      fallbackError = {
        reason: ptRes.reason,
        upstreamStatus: ptRes.upstreamStatus,
        detail: ptRes.detail,
      };
    }
  }

  // Step 3: if both PT_BR and PT returned empty without auth/rate errors, try unfiltered and filter locally for Portuguese
  if (
    candidates.length === 0 &&
    fallbackError?.reason !== 'rate_limit' &&
    fallbackError?.upstreamStatus !== 403 &&
    fallbackError?.upstreamStatus !== 401
  ) {
    const anyRes = await callSubdlSearch(itemParams, apiKey);
    if (anyRes.ok) {
      candidates = expandSubdlCandidates(
        Array.isArray(anyRes.data.subtitles) ? anyRes.data.subtitles : [],
        season,
        episode,
        true,
      );
      if (candidates.length > 0) {
        fallbackError = null;
      }
    } else if (!fallbackError) {
      fallbackError = {
        reason: anyRes.reason,
        upstreamStatus: anyRes.upstreamStatus,
        detail: anyRes.detail,
      };
    }
  }

  const tracks =
    candidates.length > 0
      ? await buildSubdlTracks(candidates, helpers, apiKey, season, episode, mediaId)
      : [];

  // Never mask an API error or rate limit as "Sem legenda em português"
  if (tracks.length === 0 && fallbackError) {
    return jsonResponse(
      {
        ok: false,
        id: mediaId,
        season,
        episode,
        language,
        tracks: [],
        reason: fallbackError.reason,
        upstreamStatus: fallbackError.upstreamStatus,
        detail: fallbackError.detail,
      } satisfies SubtitlesSearchResponse,
      200,
    );
  }

  const responsePayload: SubtitlesSearchResponse = {
    ok: true,
    id: mediaId,
    season,
    episode,
    language,
    tracks,
    reason: tracks.length > 0 ? undefined : 'no_pt_subtitle',
    detail: tracks.length > 0 ? undefined : formatSubtitleReasonMessage('no_pt_subtitle'),
  };

  await writeCacheJson(
    itemCacheKey,
    responsePayload,
    tracks.length > 0 ? SEARCH_CACHE_TTL_SEC : EMPTY_CACHE_TTL_SEC,
  );
  return jsonResponse(responsePayload, 200, tracks.length > 0 ? 300 : 120);
}
