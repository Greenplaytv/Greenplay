import type {
  AuthSessionInfo,
  CategoryItem,
  EpisodeItem,
  GlobalSearchResponse,
  HomeCatalogResponse,
  HomeSectionResponse,
  MediaItem,
  MediaType,
  PaginatedCatalogResponse,
  PlaybackSourceResponse,
  SeasonGroup,
  SeriesDetail,
} from '../types/catalog';

export interface WorkerEnv {
  SESSION_SECRET?: string;
  DEFAULT_LIVE_PLAYLIST_URL?: string;
}

interface SessionTokenPayload {
  mode: 'xtream' | 'm3u';
  serverUrl?: string;
  username?: string;
  password?: string;
  m3uUrl?: string;
  info: AuthSessionInfo;
  exp: number;
}

interface StreamTokenPayload {
  url: string;
  format?: StreamFormatType;
  mediaType?: MediaType;
  exp: number;
}

type StreamFormatType = 'hls' | 'mp4' | 'mkv' | 'ts' | 'unsupported';

interface RawCatalogItem {
  id: string;
  type: MediaType;
  title: string;
  description: string;
  rawPoster: string;
  rawBanner: string;
  genres: string[];
  categoryId: string;
  categoryName: string;
  year?: string;
  rating?: string;
  channelNumber?: number;
  containerExt?: string;
  rawStreamUrl?: string;
}

interface RawTypeCatalog {
  categories: CategoryItem[];
  items: RawCatalogItem[];
  fetchedAt: number;
}

const SESSION_TTL_SEC = 30 * 24 * 60 * 60; // 30 days persistent session (capped by real provider expiration)
const SESSION_COOKIE_NAME = 'greenplay_session';
const STREAM_TOKEN_TTL_SEC = 4 * 60 * 60; // 4 hours
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const XTREAM_TIMEOUT_MS = 25000; // 25 seconds for larger provider responses
const MAX_M3U_BYTES = 25 * 1024 * 1024; // 25MB cap

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

// Ephemeral fallback secret shared via Edge Cache when SESSION_SECRET env var is not yet configured
const FALLBACK_KEY_CACHE_URL = 'https://cache.greenplay.internal/__greenplay_session_key_v1';
let isolateFallbackSecretBytes: Uint8Array | null = null;
const memoryCatalogCache = new Map<string, {data: unknown; expiresAt: number}>();
const inflightRequests = new Map<string, Promise<unknown>>();

async function getFallbackSecretBytes(): Promise<Uint8Array> {
  if (isolateFallbackSecretBytes) {
    return isolateFallbackSecretBytes;
  }

  return deduplicateTask('__fallback_session_secret', async () => {
    if (isolateFallbackSecretBytes) {
      return isolateFallbackSecretBytes;
    }

    const edgeCache = getEdgeCache();
    if (edgeCache) {
      try {
        const hit = await edgeCache.match(new Request(FALLBACK_KEY_CACHE_URL));
        if (hit) {
          const hex = (await hit.text()).trim();
          if (/^[0-9a-f]{64}$/i.test(hex)) {
            const bytes = new Uint8Array(32);
            for (let i = 0; i < 32; i++) {
              bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
            }
            isolateFallbackSecretBytes = bytes;
            return bytes;
          }
        }
      } catch {
        // Ignore edge cache read failures
      }
    }

    const generated = crypto.getRandomValues(new Uint8Array(32));
    isolateFallbackSecretBytes = generated;

    if (edgeCache) {
      try {
        const hex = Array.from(generated)
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');
        await edgeCache.put(
          new Request(FALLBACK_KEY_CACHE_URL),
          new Response(hex, {
            headers: {
              'Content-Type': 'text/plain',
              'Cache-Control': `public, max-age=${SESSION_TTL_SEC}`,
            },
          }),
        );
      } catch {
        // Ignore edge cache write failures
      }
    }

    return generated;
  });
}

async function getAesKey(env: WorkerEnv): Promise<CryptoKey> {
  const rawBytes = env.SESSION_SECRET
    ? textEncoder.encode(env.SESSION_SECRET)
    : await getFallbackSecretBytes();
  const keyDigest = await crypto.subtle.digest('SHA-256', new Uint8Array(rawBytes));
  return crypto.subtle.importKey('raw', keyDigest, {name: 'AES-GCM'}, false, [
    'encrypt',
    'decrypt',
  ]);
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function encryptToken(payload: object, env: WorkerEnv): Promise<string> {
  const key = await getAesKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = textEncoder.encode(JSON.stringify(payload));
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt({name: 'AES-GCM', iv}, key, plaintext),
  );
  return `${base64UrlEncode(iv)}.${base64UrlEncode(encrypted)}`;
}

async function decryptToken<T extends {exp?: number}>(
  token: string,
  env: WorkerEnv,
): Promise<T | null> {
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;
  try {
    const iv = base64UrlDecode(token.slice(0, dotIdx));
    const ciphertext = base64UrlDecode(token.slice(dotIdx + 1));
    if (iv.length !== 12 || ciphertext.length < 16) return null;
    const key = await getAesKey(env);
    const decrypted = await crypto.subtle.decrypt(
      {name: 'AES-GCM', iv: new Uint8Array(iv)},
      key,
      new Uint8Array(ciphertext),
    );
    const parsed = JSON.parse(textDecoder.decode(decrypted)) as T;
    if (parsed.exp && Math.floor(Date.now() / 1000) > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function sha256Hex(input: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', textEncoder.encode(input));
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// --- Edge & Memory Caching ---

function getEdgeCache(): Cache | undefined {
  const cfCaches = (globalThis as unknown as {caches?: {default?: Cache}}).caches;
  return cfCaches?.default;
}

async function getCachedJson<T>(cacheKey: string): Promise<T | null> {
  const mem = memoryCatalogCache.get(cacheKey);
  if (mem && mem.expiresAt > Date.now()) {
    return mem.data as T;
  }
  if (mem) {
    memoryCatalogCache.delete(cacheKey);
  }

  const edgeCache = getEdgeCache();
  if (edgeCache) {
    try {
      const hit = await edgeCache.match(new Request(`https://cache.greenplay.internal/${cacheKey}`));
      if (hit) {
        const data = (await hit.json()) as T;
        memoryCatalogCache.set(cacheKey, {data, expiresAt: Date.now() + CACHE_TTL_MS});
        return data;
      }
    } catch {
      // Ignore cache read failures
    }
  }
  return null;
}

async function setCachedJson(cacheKey: string, data: unknown): Promise<void> {
  memoryCatalogCache.set(cacheKey, {data, expiresAt: Date.now() + CACHE_TTL_MS});
  if (memoryCatalogCache.size > 150) {
    const oldestKey = memoryCatalogCache.keys().next().value;
    if (oldestKey) memoryCatalogCache.delete(oldestKey);
  }

  const edgeCache = getEdgeCache();
  if (edgeCache) {
    try {
      const req = new Request(`https://cache.greenplay.internal/${cacheKey}`);
      const res = new Response(JSON.stringify(data), {
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': `public, max-age=${Math.floor(CACHE_TTL_MS / 1000)}`,
        },
      });
      await edgeCache.put(req, res);
    } catch {
      // Ignore cache write errors
    }
  }
}

// --- SSRF Protection & Safe Fetch ---

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isRestrictedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.arpa') ||
    host === 'metadata.google.internal'
  ) {
    return true;
  }

  // Block numeric/hex/octal obfuscated single-integer IPs
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
    return true;
  }

  // IPv4 literal check
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    return isPrivateOrReservedIpv4(host);
  }

  // IPv6 literal checks
  if (host.includes(':')) {
    if (host === '::1' || host === '::') return true;
    if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) {
      return true;
    }
    if (host.startsWith('::ffff:')) {
      const mapped = host.slice(7);
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(mapped)) {
        return isPrivateOrReservedIpv4(mapped);
      }
      return true;
    }
  }

  return false;
}

function normalizeServerInput(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/^["']+|["']+$/g, '');
  if (!trimmed) return '';
  if (!trimmed.includes('://') && !/^(javascript|data|vbscript|file|ftp|mailto):/i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  return trimmed;
}

function buildXtreamBaseOrigin(parsedUrl: URL): string {
  let cleanPath = parsedUrl.pathname.replace(/\/+$/, '');
  cleanPath = cleanPath.replace(/\/(player_api|panel_api|get|xmltv)\.php$/i, '');
  cleanPath = cleanPath.replace(/\/+$/, '');
  return `${parsedUrl.protocol}//${parsedUrl.host}${cleanPath === '/' ? '' : cleanPath}`;
}

export async function validateExternalUrl(rawUrl: string): Promise<URL> {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    throw new Error('URL inválida ou muito longa.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Formato de URL inválido. Informe um domínio ou URL com http:// ou https://.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Apenas protocolos HTTP e HTTPS são permitidos.');
  }

  if (isRestrictedHost(parsed.hostname)) {
    throw new Error('Endereços de rede privada ou local não são permitidos.');
  }

  return parsed;
}

class UpstreamFetchError extends Error {
  statusCode: number;
  constructor(message: string, statusCode: number) {
    super(message);
    this.name = 'UpstreamFetchError';
    this.statusCode = statusCode;
  }
}

function classifyFetchFailure(err: unknown, contextLabel: string): UpstreamFetchError {
  if (err instanceof UpstreamFetchError) {
    return err;
  }
  const msg = err instanceof Error ? err.message : '';
  const name = err instanceof Error ? err.name : '';

  if (
    /inválid|permitidos|muito longa|privada ou local/i.test(msg)
  ) {
    return new UpstreamFetchError(msg, 400);
  }

  if (
    name === 'TimeoutError' ||
    name === 'AbortError' ||
    /timeout|timed out|aborted/i.test(msg)
  ) {
    return new UpstreamFetchError(
      `Falha de conexão: o servidor ${contextLabel} demorou para responder (tempo esgotado).`,
      504,
    );
  }

  if (/redirecionamentos/i.test(msg)) {
    return new UpstreamFetchError(
      `Falha de conexão: excesso de redirecionamentos no servidor ${contextLabel}.`,
      502,
    );
  }

  return new UpstreamFetchError(
    `Falha de conexão com o servidor ${contextLabel}. Verifique o endereço DNS, protocolo (http/https) e porta.`,
    502,
  );
}

async function safeFetchWithUrl(
  targetUrl: string,
  options: {
    timeoutMs?: number;
    headers?: Record<string, string>;
    maxRedirects?: number;
    signal?: AbortSignal;
    keepAliveStreaming?: boolean;
    userAgent?: string;
    method?: 'GET' | 'HEAD';
  } = {},
): Promise<{response: Response; finalUrl: string}> {
  const maxRedirects = options.maxRedirects ?? 5;
  let currentUrl = targetUrl;
  const connectTimeoutMs = options.timeoutMs ?? 15000;
  const userAgent =
    options.userAgent ||
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const validated = await validateExternalUrl(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error('Timeout'));
    }, connectTimeoutMs);

    const onExternalAbort = () => controller.abort(options.signal?.reason);
    if (options.signal) {
      if (options.signal.aborted) {
        clearTimeout(timer);
        controller.abort(options.signal.reason);
      } else {
        options.signal.addEventListener('abort', onExternalAbort, {once: true});
      }
    }

    let res: Response;
    try {
      res = await fetch(validated.toString(), {
        method: options.method || 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': userAgent,
          Accept: options.keepAliveStreaming ? '*/*' : 'application/json, text/plain, */*',
          ...(options.headers || {}),
        },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
      if (options.signal) {
        options.signal.removeEventListener('abort', onExternalAbort);
      }
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        return {response: res, finalUrl: validated.toString()};
      }
      await res.body?.cancel().catch(() => {});
      currentUrl = new URL(location, validated).toString();
      continue;
    }
    return {response: res, finalUrl: validated.toString()};
  }

  throw new Error('Muitos redirecionamentos no servidor IPTV.');
}

async function safeFetch(
  targetUrl: string,
  options: {timeoutMs?: number; headers?: Record<string, string>; maxRedirects?: number; signal?: AbortSignal} = {},
): Promise<Response> {
  const {response} = await safeFetchWithUrl(targetUrl, options);
  return response;
}

const STREAM_FALLBACK_USER_AGENTS = [
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'VLC/3.0.20 LibVLC/3.0.20',
  'Lavf/60.16.100',
];

async function fetchStreamWithFallback(
  targetUrl: string,
  options: {
    timeoutMs?: number;
    headers?: Record<string, string>;
    signal?: AbortSignal;
    mediaType?: MediaType;
    method?: 'GET' | 'HEAD';
  } = {},
): Promise<{response: Response; finalUrl: string}> {
  let activeHeaders = options.headers ? {...options.headers} : undefined;
  let activeMethod: 'GET' | 'HEAD' = options.method || 'GET';

  let lastResult = await safeFetchWithUrl(targetUrl, {
    timeoutMs: options.timeoutMs ?? 15000,
    headers: activeHeaders,
    signal: options.signal,
    keepAliveStreaming: true,
    userAgent: STREAM_FALLBACK_USER_AGENTS[0],
    method: activeMethod,
  });

  // If upstream rejects HEAD (405) or returns empty stub HEAD (200 with Content-Length: 0 and no Range info),
  // fall back to GET byte-0 probe so MIME, Content-Range, and Accept-Ranges stay accurate
  const headLen = lastResult.response.headers.get('content-length');
  const headCt = (lastResult.response.headers.get('content-type') || '').toLowerCase();
  const isStubHead =
    activeMethod === 'HEAD' &&
    (lastResult.response.status === 405 ||
      (lastResult.response.ok &&
        headLen === '0' &&
        !lastResult.response.headers.get('content-range') &&
        (!headCt || headCt === 'application/octet-stream')));

  if (isStubHead) {
    await lastResult.response.body?.cancel().catch(() => {});
    activeMethod = 'GET';
    const probeHeaders = activeHeaders?.Range
      ? activeHeaders
      : {...(activeHeaders || {}), Range: 'bytes=0-0'};
    lastResult = await safeFetchWithUrl(targetUrl, {
      timeoutMs: options.timeoutMs ?? 15000,
      headers: probeHeaders,
      signal: options.signal,
      keepAliveStreaming: true,
      userAgent: STREAM_FALLBACK_USER_AGENTS[0],
      method: 'GET',
    });
  }

  // Retry cleanly without Range when upstream responds 416 Range Not Satisfiable
  if (lastResult.response.status === 416 && activeHeaders?.Range) {
    await lastResult.response.body?.cancel().catch(() => {});
    const withoutRange = {...activeHeaders};
    delete withoutRange.Range;
    delete withoutRange['If-Range'];
    activeHeaders = Object.keys(withoutRange).length > 0 ? withoutRange : undefined;
    lastResult = await safeFetchWithUrl(targetUrl, {
      timeoutMs: options.timeoutMs ?? 15000,
      headers: activeHeaders,
      signal: options.signal,
      keepAliveStreaming: true,
      userAgent: STREAM_FALLBACK_USER_AGENTS[0],
      method: activeMethod,
    });
  }

  // Some IPTV panels block browser User-Agents on /movie/ and /series/ with 401/403/405/406 (or 404 for Chrome UA)
  const shouldRetryAlternateUa = (status: number) =>
    status === 401 ||
    status === 403 ||
    status === 405 ||
    status === 406 ||
    (status === 404 && options.mediaType !== 'live');

  if (shouldRetryAlternateUa(lastResult.response.status)) {
    for (let i = 1; i < STREAM_FALLBACK_USER_AGENTS.length; i++) {
      if (options.signal?.aborted) break;
      await lastResult.response.body?.cancel().catch(() => {});
      const ua = STREAM_FALLBACK_USER_AGENTS[i];
      let attempt = await safeFetchWithUrl(targetUrl, {
        timeoutMs: Math.min(options.timeoutMs ?? 15000, 8000),
        headers: activeHeaders,
        signal: options.signal,
        keepAliveStreaming: true,
        userAgent: ua,
        method: activeMethod,
      });
      const altHeadLen = attempt.response.headers.get('content-length');
      const altHeadCt = (attempt.response.headers.get('content-type') || '').toLowerCase();
      if (
        activeMethod === 'HEAD' &&
        (attempt.response.status === 405 ||
          (attempt.response.ok &&
            altHeadLen === '0' &&
            !attempt.response.headers.get('content-range') &&
            (!altHeadCt || altHeadCt === 'application/octet-stream')))
      ) {
        await attempt.response.body?.cancel().catch(() => {});
        activeMethod = 'GET';
        const probeHeaders = activeHeaders?.Range
          ? activeHeaders
          : {...(activeHeaders || {}), Range: 'bytes=0-0'};
        attempt = await safeFetchWithUrl(targetUrl, {
          timeoutMs: Math.min(options.timeoutMs ?? 15000, 8000),
          headers: probeHeaders,
          signal: options.signal,
          keepAliveStreaming: true,
          userAgent: ua,
          method: 'GET',
        });
      }
      lastResult = attempt;
      if (attempt.response.ok) {
        break;
      }
      const attemptCt = (attempt.response.headers.get('content-type') || '').toLowerCase();
      const isCfHtml403 =
        attempt.response.status === 403 &&
        Boolean(attempt.response.headers.get('cf-ray')) &&
        attemptCt.includes('text/html');
      // Only try one alternate UA on 404 (avoid hammering provider rate limits) or Cloudflare HTML blocks
      if (isCfHtml403 || attempt.response.status === 404 || !shouldRetryAlternateUa(attempt.response.status)) {
        break;
      }
    }
  }

  return lastResult;
}

// --- Stream Format, URL Redaction & Image Proxy Helpers ---

function redactUrlForLog(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.username = '';
    parsed.password = '';
    const segments = parsed.pathname.split('/');
    if (
      segments.length >= 5 &&
      (segments[1] === 'live' || segments[1] === 'movie' || segments[1] === 'series')
    ) {
      segments[2] = '***';
      segments[3] = '***';
      parsed.pathname = segments.join('/');
    }
    for (const key of ['username', 'password', 'user', 'pass', 'token', 'st']) {
      if (parsed.searchParams.has(key)) {
        parsed.searchParams.set(key, '***');
      }
    }
    return parsed.toString();
  } catch {
    return '[url-redacted]';
  }
}

function detectStreamFormat(extOrUrl: string, mediaTypeHint?: MediaType): StreamFormatType {
  const raw = extOrUrl.trim();
  const lowerRaw = raw.toLowerCase();
  const clean = lowerRaw.split('?')[0].split('#')[0];
  const extMatch = clean.match(/\.([a-z0-9]+)$/);
  const ext = extMatch
    ? extMatch[1]
    : !raw.includes('/') && !raw.includes(':')
      ? clean.replace(/[^a-z0-9]/g, '')
      : '';

  if (ext === 'm3u8' || clean.includes('.m3u8')) return 'hls';
  if (ext === 'ts' || clean.endsWith('.ts')) return 'ts';
  if (ext === 'mp4' || ext === 'm4v' || ext === 'mov' || ext === 'webm') return 'mp4';
  if (ext === 'mkv') return 'mkv';
  if (
    ext === 'avi' ||
    ext === 'flv' ||
    ext === 'wmv' ||
    ext === 'mpg' ||
    ext === 'mpeg' ||
    ext === 'vob' ||
    ext === 'divx'
  ) {
    return 'unsupported';
  }

  try {
    const parsed = new URL(raw.includes('://') ? raw : `http://placeholder/${raw.replace(/^\/+/, '')}`);
    const output = (
      parsed.searchParams.get('output') ||
      parsed.searchParams.get('format') ||
      parsed.searchParams.get('type') ||
      ''
    ).toLowerCase();
    if (output === 'm3u8' || output === 'hls') return 'hls';
    if (output === 'ts' || output === 'mpegts') return 'ts';
  } catch {
    // Ignore URL parse issues
  }

  if (mediaTypeHint === 'live') {
    return 'ts';
  }
  return 'mp4';
}

function shouldProxyStreamUrl(rawUrl: string, mediaType?: MediaType): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('/api/')) return false;
  if (trimmed.startsWith('http://')) return true;
  if (mediaType === 'live' || mediaType === 'movie' || mediaType === 'series') {
    // Proxy all IPTV provider streams so redirects, UA rules, Range & CORS headers stay uniform
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) return true;
    const segments = parsed.pathname.split('/');
    if (
      segments.length >= 5 &&
      (segments[1] === 'live' || segments[1] === 'movie' || segments[1] === 'series')
    ) {
      return true;
    }
    for (const key of ['username', 'password', 'user', 'pass', 'token']) {
      if (parsed.searchParams.has(key)) return true;
    }
  } catch {
    return true;
  }
  return false;
}

function getProxyExtForFormat(format?: StreamFormatType, rawUrl?: string): string {
  const clean = (rawUrl || '').split('?')[0].split('#')[0].toLowerCase();
  if (format === 'hls') return '.m3u8';
  if (format === 'ts') return '.ts';
  if (clean.endsWith('.m4s')) return '.m4s';
  if (format === 'mp4') {
    if (clean.endsWith('.webm')) return '.webm';
    if (clean.endsWith('.mov')) return '.mov';
    if (clean.endsWith('.m4v')) return '.m4v';
    return '.mp4';
  }
  if (format === 'mkv') return '.mkv';
  return '';
}

function isEbmlMkvHeader(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  );
}

function isMp4FtypHeader(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  );
}

function resolveStreamContentType(
  rawCt: string,
  payloadFormat: StreamFormatType | undefined,
  finalUrl: string,
  firstChunk?: Uint8Array,
): string {
  if (firstChunk && firstChunk.length > 0) {
    if (firstChunk[0] === 0x47) return 'video/mp2t';
    if (isMp4FtypHeader(firstChunk)) return 'video/mp4';
    if (isEbmlMkvHeader(firstChunk)) return 'video/x-matroska';
  }

  const lower = rawCt.trim().toLowerCase();
  const isGenericCt =
    !lower ||
    lower === 'application/octet-stream' ||
    lower === 'binary/octet-stream' ||
    lower.startsWith('text/plain');

  if (!isGenericCt) {
    return rawCt;
  }

  const cleanFinalPath = finalUrl.split('?')[0].split('#')[0].toLowerCase();
  if (cleanFinalPath.endsWith('.m3u8')) return 'application/vnd.apple.mpegurl';
  if (cleanFinalPath.endsWith('.ts')) return 'video/mp2t';
  if (cleanFinalPath.endsWith('.mp4') || cleanFinalPath.endsWith('.m4v') || cleanFinalPath.endsWith('.m4s')) {
    return 'video/mp4';
  }
  if (cleanFinalPath.endsWith('.webm')) return 'video/webm';
  if (cleanFinalPath.endsWith('.mov')) return 'video/quicktime';
  if (cleanFinalPath.endsWith('.mkv')) return 'video/x-matroska';

  if (payloadFormat === 'hls') return 'application/vnd.apple.mpegurl';
  if (payloadFormat === 'ts') return 'video/mp2t';
  if (payloadFormat === 'mp4') return 'video/mp4';
  if (payloadFormat === 'mkv') return 'video/x-matroska';

  return 'application/octet-stream';
}

async function createStreamProxyUrl(
  rawUrl: string,
  env: WorkerEnv,
  format?: StreamFormatType,
  mediaType?: MediaType,
): Promise<string> {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (!shouldProxyStreamUrl(trimmed, mediaType) && trimmed.startsWith('https://')) {
    return trimmed;
  }
  const payload: StreamTokenPayload = {
    url: trimmed,
    format,
    mediaType,
    exp: Math.floor(Date.now() / 1000) + STREAM_TOKEN_TTL_SEC,
  };
  const signed = await encryptToken(payload, env);
  const extSuffix = getProxyExtForFormat(format, trimmed);
  return `/api/iptv/stream${extSuffix}?st=${encodeURIComponent(signed)}`;
}

function isCloudflareBlockHtml(res: Response, bodySnippet: string): boolean {
  if (res.status !== 403) return false;
  const server = (res.headers.get('server') || '').toLowerCase();
  if (!server.includes('cloudflare') && !res.headers.get('cf-ray')) return false;
  return (
    Boolean(res.headers.get('cf-mitigated')) ||
    /attention required!|you have been blocked|sorry, you have been blocked|just a moment/i.test(
      bodySnippet,
    )
  );
}

function isIpLiteralHost(hostname: string): boolean {
  const clean = hostname.replace(/^\[|\]$/g, '');
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(clean) || clean.includes(':');
}

async function buildDirectHttpsCdnFallback(
  finalUrl: string,
  originalCandidateUrl: string,
  session?: SessionTokenPayload,
  signal?: AbortSignal,
): Promise<string | undefined> {
  try {
    const finalParsed = await validateExternalUrl(finalUrl);
    const origParsed = new URL(originalCandidateUrl);
    // Only use direct HTTPS fallback when redirected to an external tokenized CDN host (never expose user's IPTV panel/credentials)
    if (finalParsed.hostname === origParsed.hostname) return undefined;
    if (isIpLiteralHost(finalParsed.hostname)) return undefined;
    if (
      session?.username &&
      (finalUrl.includes(session.username) ||
        finalUrl.includes(encodeURIComponent(session.username)))
    ) {
      return undefined;
    }
    if (
      session?.password &&
      (finalUrl.includes(session.password) ||
        finalUrl.includes(encodeURIComponent(session.password)))
    ) {
      return undefined;
    }
    finalParsed.protocol = 'https:';
    if (finalParsed.port === '80') finalParsed.port = '';
    const httpsUrl = finalParsed.toString();
    // Verify HTTPS endpoint responds (even with Cloudflare 403 from server IP, TLS handshake confirms browser HTTPS will work)
    const probeCtrl = new AbortController();
    const timer = setTimeout(() => probeCtrl.abort(), 3000);
    try {
      const tlsCheck = await fetch(httpsUrl, {
        method: 'HEAD',
        redirect: 'manual',
        signal: signal ? AbortSignal.any([signal, probeCtrl.signal]) : probeCtrl.signal,
      });
      await tlsCheck.body?.cancel().catch(() => {});
      return httpsUrl;
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return undefined;
  }
}

async function probeStreamCandidate(
  candidateUrl: string,
  timeoutMs = 4500,
  signal?: AbortSignal,
  options: {rangeBytes?: number; mediaTypeHint?: MediaType} = {},
): Promise<{
  ok: boolean;
  status?: number;
  format?: StreamFormatType;
  finalUrl: string;
  cloudflareBlocked?: boolean;
}> {
  try {
    const reqHeaders = options.rangeBytes
      ? {Range: `bytes=0-${options.rangeBytes}`}
      : undefined;
    const {response, finalUrl} = await fetchStreamWithFallback(candidateUrl, {
      timeoutMs,
      signal,
      headers: reqHeaders,
      mediaType: options.mediaTypeHint,
    });
    if (!response.ok) {
      let cloudflareBlocked = false;
      if (response.status === 403) {
        const snippet = await response.text().then((t) => t.slice(0, 2048)).catch(() => '');
        cloudflareBlocked = isCloudflareBlockHtml(response, snippet);
      } else {
        await response.body?.cancel().catch(() => {});
      }
      return {ok: false, status: response.status, finalUrl, cloudflareBlocked};
    }

    const ct = (response.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('text/html') || ct.includes('application/json') || ct.includes('application/xml')) {
      await response.body?.cancel().catch(() => {});
      return {ok: false, status: 502, finalUrl};
    }
    if (ct.includes('mpegurl') || ct.includes('x-mpegurl')) {
      await response.body?.cancel().catch(() => {});
      return {ok: true, format: 'hls', finalUrl};
    }
    if (ct.includes('mp2t')) {
      await response.body?.cancel().catch(() => {});
      return {ok: true, format: 'ts', finalUrl};
    }
    if (ct.includes('mp4') || ct.includes('webm') || ct.includes('quicktime')) {
      await response.body?.cancel().catch(() => {});
      return {ok: true, format: 'mp4', finalUrl};
    }
    if (ct.includes('matroska')) {
      await response.body?.cancel().catch(() => {});
      return {ok: true, format: 'mkv', finalUrl};
    }

    const reader = response.body?.getReader();
    if (!reader) {
      return {
        ok: true,
        format: detectStreamFormat(finalUrl, options.mediaTypeHint || 'live'),
        finalUrl,
      };
    }
    try {
      const {value} = await reader.read();
      await reader.cancel().catch(() => {});
      if (value && value.length > 0) {
        const prefixText = textDecoder
          .decode(value.subarray(0, Math.min(96, value.length)))
          .replace(/^\uFEFF/, '')
          .trimStart();
        if (prefixText.startsWith('#EXTM3U')) {
          return {ok: true, format: 'hls', finalUrl};
        }
        if (/^(<!doctype|<html|<\?xml|\{)/i.test(prefixText)) {
          return {ok: false, status: 502, finalUrl};
        }
        if (value[0] === 0x47) {
          return {ok: true, format: 'ts', finalUrl};
        }
        if (isMp4FtypHeader(value)) {
          return {ok: true, format: 'mp4', finalUrl};
        }
        if (isEbmlMkvHeader(value)) {
          return {ok: true, format: 'mkv', finalUrl};
        }
      }
    } catch {
      await reader.cancel().catch(() => {});
    }

    return {
      ok: true,
      format: detectStreamFormat(finalUrl, options.mediaTypeHint || 'live'),
      finalUrl,
    };
  } catch {
    return {ok: false, finalUrl: candidateUrl};
  }
}

async function mintChildProxyUrl(
  rawUri: string,
  baseUrl: string,
  env: WorkerEnv,
  mediaType?: MediaType,
): Promise<string> {
  const resolved = new URL(rawUri, baseUrl).toString();
  await validateExternalUrl(resolved);
  const cleanPath = resolved.split('?')[0].split('#')[0].toLowerCase();
  const childFormat: StreamFormatType | undefined = cleanPath.endsWith('.m3u8')
    ? 'hls'
    : cleanPath.endsWith('.ts')
      ? 'ts'
      : cleanPath.endsWith('.mp4') || cleanPath.endsWith('.m4s')
        ? 'mp4'
        : undefined;
  const payload: StreamTokenPayload = {
    url: resolved,
    format: childFormat,
    mediaType,
    exp: Math.floor(Date.now() / 1000) + STREAM_TOKEN_TTL_SEC,
  };
  const signed = await encryptToken(payload, env);
  const extSuffix = getProxyExtForFormat(childFormat, resolved);
  return `/api/iptv/stream${extSuffix}?st=${encodeURIComponent(signed)}`;
}

async function rewriteM3u8Manifest(
  manifestText: string,
  baseUrl: string,
  env: WorkerEnv,
  mediaType?: MediaType,
): Promise<string> {
  const lines = manifestText.split(/\r?\n/);
  const outLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      outLines.push(line);
      continue;
    }

    if (trimmed.startsWith('#')) {
      const uriMatches = [...line.matchAll(/URI="([^"]+)"/g)];
      if (uriMatches.length === 0) {
        outLines.push(line);
        continue;
      }
      let updatedLine = line;
      for (const match of uriMatches) {
        const originalUri = match[1];
        if (!originalUri) continue;
        try {
          const proxied = await mintChildProxyUrl(originalUri, baseUrl, env, mediaType);
          updatedLine = updatedLine.replace(`URI="${originalUri}"`, `URI="${proxied}"`);
        } catch {
          // Drop unsafe/invalid URI attributes cleanly
          updatedLine = updatedLine.replace(`URI="${originalUri}"`, 'URI=""');
        }
      }
      outLines.push(updatedLine);
      continue;
    }

    try {
      const proxied = await mintChildProxyUrl(trimmed, baseUrl, env, mediaType);
      outLines.push(proxied);
    } catch {
      outLines.push(line);
    }
  }

  return outLines.join('\n');
}

function concatUint8Chunks(chunks: Uint8Array[], totalBytes: number): Uint8Array {
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return merged;
}

async function handleStreamProxyRequest(
  request: Request,
  requestUrl: URL,
  env: WorkerEnv,
): Promise<Response> {
  const st = requestUrl.searchParams.get('st') || '';
  const payload = await decryptToken<StreamTokenPayload>(st, env);
  if (!payload?.url) {
    return jsonResponse(
      {
        error: 'Link de reprodução expirado ou sessão reiniciada no servidor.',
        code: 'TOKEN_EXPIRED',
      },
      401,
    );
  }

  const upstreamHeaders: Record<string, string> = {};
  const rangeHeader = request.headers.get('range');
  if (rangeHeader) upstreamHeaders.Range = rangeHeader;
  const ifRangeHeader = request.headers.get('if-range');
  if (ifRangeHeader) upstreamHeaders['If-Range'] = ifRangeHeader;

  const isHeadRequest = request.method.toUpperCase() === 'HEAD';

  let upstreamRes: Response;
  let finalUrl: string;
  try {
    const fetched = await fetchStreamWithFallback(payload.url, {
      timeoutMs: 15000,
      headers: upstreamHeaders,
      signal: request.signal,
      mediaType: payload.mediaType,
      method: isHeadRequest ? 'HEAD' : 'GET',
    });
    upstreamRes = fetched.response;
    finalUrl = fetched.finalUrl;
  } catch (err) {
    const classified = classifyFetchFailure(err, 'de mídia');
    return jsonResponse(
      {error: classified.message, code: 'UPSTREAM_CONNECT_ERROR'},
      classified.statusCode,
    );
  }

  if (!upstreamRes.ok) {
    const status = upstreamRes.status || 502;
    let cfBlocked = false;
    if (status === 403) {
      const snippet = await upstreamRes.text().then((t) => t.slice(0, 2048)).catch(() => '');
      cfBlocked = isCloudflareBlockHtml(upstreamRes, snippet);
    } else {
      await upstreamRes.body?.cancel().catch(() => {});
    }
    const errMsg =
      status === 404 || status === 410
        ? `Arquivo de vídeo não encontrado no servidor IPTV (HTTP ${status}).`
        : cfBlocked
          ? 'O servidor CDN do provedor bloqueou o proxy via Cloudflare WAF (HTTP 403).'
          : status === 401 || status === 403
            ? `O link expirou ou o servidor IPTV recusou o acesso ao vídeo (HTTP ${status}).`
            : `O servidor IPTV retornou erro ao carregar o vídeo (HTTP ${status}).`;
    return jsonResponse(
      {error: errMsg, code: cfBlocked ? 'UPSTREAM_CLOUDFLARE_BLOCK' : 'UPSTREAM_HTTP_ERROR'},
      status,
    );
  }

  const rawCt = upstreamRes.headers.get('content-type') || '';
  const lowerCt = rawCt.toLowerCase();
  const cleanFinalPath = finalUrl.split('?')[0].split('#')[0].toLowerCase();

  if (
    lowerCt.includes('text/html') ||
    lowerCt.includes('application/json') ||
    lowerCt.includes('application/xml')
  ) {
    await upstreamRes.body?.cancel().catch(() => {});
    return jsonResponse(
      {
        error: 'O servidor IPTV retornou uma resposta inválida (HTML/JSON) em vez do vídeo.',
        code: 'INVALID_UPSTREAM_RESPONSE',
      },
      502,
    );
  }

  const copyMediaHeaders = (targetHeaders: Headers, resolvedCt: string) => {
    targetHeaders.set('Content-Type', resolvedCt);
    targetHeaders.set('Cache-Control', 'no-store, private');
    targetHeaders.set('Content-Disposition', 'inline');
    const rawAcceptRanges = (upstreamRes.headers.get('accept-ranges') || '').trim().toLowerCase();
    if (upstreamRes.status === 206 || (rawAcceptRanges && rawAcceptRanges !== 'none')) {
      // Normalize non-standard upstream Accept-Ranges values (e.g. "0-1668170064") to RFC "bytes"
      targetHeaders.set('Accept-Ranges', 'bytes');
    } else if (rawAcceptRanges === 'none') {
      targetHeaders.set('Accept-Ranges', 'none');
    }
    const hasContentEncoding = Boolean(upstreamRes.headers.get('content-encoding'));
    for (const h of ['content-range', 'etag', 'last-modified']) {
      const val = upstreamRes.headers.get(h);
      if (val) targetHeaders.set(h, val);
    }
    if (!hasContentEncoding) {
      const len = upstreamRes.headers.get('content-length');
      if (len && !(isHeadRequest && len === '0')) {
        targetHeaders.set('Content-Length', len);
      }
    }
  };

  if (isHeadRequest) {
    await upstreamRes.body?.cancel().catch(() => {});
    const headers = new Headers();
    copyMediaHeaders(
      headers,
      resolveStreamContentType(rawCt, payload.format, finalUrl),
    );
    return new Response(null, {
      status: upstreamRes.status,
      headers,
    });
  }

  if (!upstreamRes.body) {
    return jsonResponse(
      {
        error: 'O servidor IPTV respondeu sem fluxo de dados de vídeo.',
        code: 'EMPTY_UPSTREAM_BODY',
      },
      502,
    );
  }

  const looksLikeBinaryMedia =
    upstreamRes.status === 206 ||
    lowerCt.startsWith('video/') ||
    lowerCt.startsWith('audio/') ||
    lowerCt.includes('mp2t') ||
    lowerCt.includes('mp4') ||
    lowerCt.includes('matroska') ||
    lowerCt.includes('webm');

  const mightBeManifest =
    !looksLikeBinaryMedia &&
    (lowerCt.includes('mpegurl') ||
      lowerCt.includes('x-mpegurl') ||
      lowerCt.includes('text/') ||
      lowerCt.includes('octet-stream') ||
      !lowerCt ||
      cleanFinalPath.endsWith('.m3u8') ||
      payload.format === 'hls');

  if (!mightBeManifest) {
    const headers = new Headers();
    copyMediaHeaders(
      headers,
      resolveStreamContentType(rawCt, payload.format, finalUrl),
    );
    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      headers,
    });
  }

  const reader = upstreamRes.body.getReader();
  const firstRead = await reader.read();
  if (firstRead.done || !firstRead.value) {
    await reader.cancel().catch(() => {});
    return jsonResponse(
      {error: 'O servidor IPTV retornou um fluxo vazio.', code: 'EMPTY_UPSTREAM_BODY'},
      502,
    );
  }

  const firstChunk = firstRead.value;
  const headText = textDecoder
    .decode(firstChunk.subarray(0, Math.min(128, firstChunk.length)))
    .replace(/^\uFEFF/, '')
    .trimStart();

  if (headText.startsWith('#EXTM3U')) {
    const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
    const chunks: Uint8Array[] = [firstChunk];
    let totalBytes = firstChunk.byteLength;

    while (true) {
      const next = await reader.read();
      if (next.done) break;
      if (next.value) {
        totalBytes += next.value.byteLength;
        if (totalBytes > MAX_MANIFEST_BYTES) {
          await reader.cancel().catch(() => {});
          return jsonResponse(
            {error: 'Playlist HLS excede o tamanho suportado.', code: 'MANIFEST_TOO_LARGE'},
            502,
          );
        }
        chunks.push(next.value);
      }
    }

    const manifestText = textDecoder.decode(concatUint8Chunks(chunks, totalBytes));
    const rewritten = await rewriteM3u8Manifest(manifestText, finalUrl, env, payload.mediaType);
    return new Response(rewritten, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
      },
    });
  }

  if (/^(<!doctype|<html|<\?xml|\{)/i.test(headText)) {
    await reader.cancel().catch(() => {});
    return jsonResponse(
      {
        error: 'O servidor IPTV retornou uma página HTML ou erro em vez do arquivo de vídeo.',
        code: 'INVALID_UPSTREAM_RESPONSE',
      },
      502,
    );
  }

  // Binary payload (e.g., MP4/MKV/MPEG-TS served with octet-stream or missing Content-Type): prepend peeked chunk and stream continuously
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(firstChunk);
    },
    async pull(controller) {
      try {
        const {done, value} = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        if (value) {
          controller.enqueue(value);
        }
      } catch (err) {
        controller.error(err);
      }
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => {});
    },
  });

  const headers = new Headers();
  copyMediaHeaders(
    headers,
    resolveStreamContentType(rawCt, payload.format, finalUrl, firstChunk),
  );

  return new Response(stream, {
    status: upstreamRes.status,
    headers,
  });
}

async function createImageProxyUrl(imageUrl: string, env: WorkerEnv): Promise<string> {
  if (!imageUrl || !imageUrl.trim()) return '';
  const trimmed = imageUrl.trim();
  if (trimmed.startsWith('https://')) {
    return trimmed;
  }
  if (!trimmed.startsWith('http://')) {
    return '';
  }
  const payload: StreamTokenPayload = {
    url: trimmed,
    exp: Math.floor(Date.now() / 1000) + STREAM_TOKEN_TTL_SEC,
  };
  const signed = await encryptToken(payload, env);
  return `/api/iptv/image?st=${encodeURIComponent(signed)}`;
}

async function materializeMediaItem(
  raw: RawCatalogItem,
  env: WorkerEnv,
  includeDirectStream = false,
): Promise<MediaItem> {
  const poster = await createImageProxyUrl(raw.rawPoster, env);
  const banner = raw.rawBanner
    ? (await createImageProxyUrl(raw.rawBanner, env)) || poster
    : poster;

  const item: MediaItem = {
    id: raw.id,
    type: raw.type,
    title: raw.title,
    description: raw.description,
    poster,
    banner,
    genres: raw.genres.length ? raw.genres : [raw.categoryName || 'Catálogo'],
    categoryId: raw.categoryId,
    categoryName: raw.categoryName,
    year: raw.year,
    rating: raw.rating,
    channelNumber: raw.channelNumber,
  };

  if (includeDirectStream && raw.rawStreamUrl) {
    const detected = detectStreamFormat(raw.rawStreamUrl, raw.type);
    item.streamFormat = detected;
    item.streamUrl = await createStreamProxyUrl(raw.rawStreamUrl, env, detected, raw.type);
  } else if (raw.containerExt) {
    item.streamFormat = detectStreamFormat(raw.containerExt, raw.type);
  }

  return item;
}

async function materializeMediaItems(
  rawItems: RawCatalogItem[],
  env: WorkerEnv,
  includeDirectStream = false,
): Promise<MediaItem[]> {
  return Promise.all(rawItems.map((raw) => materializeMediaItem(raw, env, includeDirectStream)));
}

function deduplicateTask<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = inflightRequests.get(key) as Promise<T> | undefined;
  if (existing) {
    return existing;
  }
  const promise = fn().finally(() => {
    inflightRequests.delete(key);
  });
  inflightRequests.set(key, promise);
  return promise;
}

// --- M3U Parser ---

function extractAttr(line: string, attr: string): string {
  const re = new RegExp(`${attr}="([^"]*)"`, 'i');
  const m = line.match(re);
  return m ? m[1].trim() : '';
}

function inferM3UType(groupTitle: string, url: string, title: string): MediaType {
  const lowerUrl = url.toLowerCase();
  const lowerGroup = groupTitle.toLowerCase();
  const lowerTitle = title.toLowerCase();

  if (
    lowerUrl.includes('/series/') ||
    /s\d{1,2}\s*e\d{1,2}/i.test(lowerTitle) ||
    lowerGroup.includes('série') ||
    lowerGroup.includes('serie')
  ) {
    return 'series';
  }
  if (
    lowerUrl.includes('/movie/') ||
    /\.(mp4|mkv|avi|mov)(\?|$)/i.test(lowerUrl) ||
    lowerGroup.includes('filme') ||
    lowerGroup.includes('movie') ||
    lowerGroup.includes('vod')
  ) {
    return 'movie';
  }
  return 'live';
}

function slugGroupId(type: MediaType, groupName: string): string {
  const encoded = base64UrlEncode(textEncoder.encode(groupName)).slice(0, 24);
  return `m3u-${type}-${encoded}`;
}

function parseM3UPlaylistRaw(content: string): Record<MediaType, RawTypeCatalog> {
  const lines = content.split(/\r?\n/);
  const liveCategoriesMap = new Map<string, CategoryItem>();
  const movieCategoriesMap = new Map<string, CategoryItem>();
  const seriesCategoriesMap = new Map<string, CategoryItem>();

  const liveItems: RawCatalogItem[] = [];
  const movieItems: RawCatalogItem[] = [];
  const seriesItems: RawCatalogItem[] = [];

  let currentMeta: {
    name: string;
    logo: string;
    group: string;
  } | null = null;

  let index = 0;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#EXTINF:')) {
      const commaIdx = line.lastIndexOf(',');
      const displayName = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : '';
      const tvgName = extractAttr(line, 'tvg-name');
      const logo = extractAttr(line, 'tvg-logo');
      const group = extractAttr(line, 'group-title') || 'Geral';
      currentMeta = {
        name: displayName || tvgName || `Canal ${index + 1}`,
        logo,
        group,
      };
      continue;
    }

    if (line.startsWith('#')) continue;

    if (currentMeta && (line.startsWith('http://') || line.startsWith('https://'))) {
      index += 1;
      const type = inferM3UType(currentMeta.group, line, currentMeta.name);
      const catId = slugGroupId(type, currentMeta.group);
      const itemId = `m3u-${index}`;

      const rawItem: RawCatalogItem = {
        id: itemId,
        type,
        title: currentMeta.name,
        description:
          type === 'live'
            ? `Transmissão ao vivo na categoria ${currentMeta.group}.`
            : `Conteúdo da lista conectada na categoria ${currentMeta.group}.`,
        rawPoster: currentMeta.logo,
        rawBanner: currentMeta.logo,
        genres: [currentMeta.group],
        categoryId: catId,
        categoryName: currentMeta.group,
        channelNumber: type === 'live' ? liveItems.length + 1 : undefined,
        rawStreamUrl: line,
      };

      if (type === 'live') {
        if (!liveCategoriesMap.has(catId)) {
          liveCategoriesMap.set(catId, {id: catId, name: currentMeta.group, type: 'live'});
        }
        liveItems.push(rawItem);
      } else if (type === 'movie') {
        if (!movieCategoriesMap.has(catId)) {
          movieCategoriesMap.set(catId, {id: catId, name: currentMeta.group, type: 'movie'});
        }
        movieItems.push(rawItem);
      } else {
        if (!seriesCategoriesMap.has(catId)) {
          seriesCategoriesMap.set(catId, {id: catId, name: currentMeta.group, type: 'series'});
        }
        seriesItems.push(rawItem);
      }
      currentMeta = null;
    }
  }

  const now = Date.now();
  return {
    live: {categories: [...liveCategoriesMap.values()], items: liveItems, fetchedAt: now},
    movie: {categories: [...movieCategoriesMap.values()], items: movieItems, fetchedAt: now},
    series: {categories: [...seriesCategoriesMap.values()], items: seriesItems, fetchedAt: now},
  };
}

// --- Xtream Codes Helpers ---

function formatDurationMinutes(value: unknown): {label?: string; seconds?: number} {
  if (!value) return {};
  const str = String(value).trim();
  if (!str) return {};

  if (/^\d+:\d{2}(:\d{2})?$/.test(str)) {
    const parts = str.split(':').map(Number);
    let totalSec = 0;
    if (parts.length === 3) totalSec = parts[0] * 3600 + parts[1] * 60 + parts[2];
    else if (parts.length === 2) totalSec = parts[0] * 60 + parts[1];
    if (totalSec <= 0) return {};
    const mins = Math.round(totalSec / 60);
    const hrs = Math.floor(mins / 60);
    const rem = mins % 60;
    return {
      seconds: totalSec,
      label: hrs > 0 ? `${hrs}h ${rem}m` : `${mins} min`,
    };
  }

  const num = Number(str);
  if (!Number.isNaN(num) && num > 0) {
    const totalSec = num > 600 ? num : num * 60;
    const mins = Math.round(totalSec / 60);
    const hrs = Math.floor(mins / 60);
    const rem = mins % 60;
    return {
      seconds: totalSec,
      label: hrs > 0 ? `${hrs}h ${rem}m` : `${mins} min`,
    };
  }
  return {};
}

function extractYear(raw: unknown): string | undefined {
  if (!raw) return undefined;
  const match = String(raw).match(/(19\d{2}|20\d{2})/);
  return match ? match[1] : undefined;
}

async function xtreamCall<T>(
  session: SessionTokenPayload,
  action: string,
  extraParams: Record<string, string> = {},
): Promise<T> {
  if (!session.serverUrl || !session.username || !session.password) {
    throw new Error('Sessão Xtream Codes inválida.');
  }
  const startedAt = Date.now();
  const url = new URL(`${session.serverUrl}/player_api.php`);
  url.searchParams.set('username', session.username);
  url.searchParams.set('password', session.password);
  if (action) url.searchParams.set('action', action);
  for (const [k, v] of Object.entries(extraParams)) {
    url.searchParams.set(k, v);
  }

  let res: Response | null = null;
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      res = await safeFetch(url.toString(), {timeoutMs: XTREAM_TIMEOUT_MS});
      if (attempt === 0 && (res.status === 502 || res.status === 503 || res.status === 504)) {
        await res.body?.cancel().catch(() => {});
        res = null;
        await new Promise((r) => setTimeout(r, 250));
        continue;
      }
      break;
    } catch (err) {
      lastErr = err;
      const errMsg = err instanceof Error ? err.message : '';
      const errName = err instanceof Error ? err.name : '';
      const isNonRetryable =
        errName === 'AbortError' ||
        errName === 'TimeoutError' ||
        /inválid|permitidos|muito longa|privada ou local/i.test(errMsg);
      if (attempt === 0 && !isNonRetryable) {
        await new Promise((r) => setTimeout(r, 250));
        continue;
      }
      throw err;
    }
  }

  if (!res) {
    throw lastErr || new Error('Falha ao consultar API do servidor IPTV.');
  }

  const durationMs = Date.now() - startedAt;
  if (!res.ok) {
    console.warn('[Cineva API] xtream error', {
      action,
      categoryId: extraParams.category_id || 'all',
      status: res.status,
      durationMs,
    });
    throw new Error(`O servidor IPTV respondeu com erro (HTTP ${res.status}).`);
  }
  const json = (await res.json()) as T;
  console.info('[Cineva API] xtream', {
    action,
    categoryId: extraParams.category_id || 'all',
    durationMs,
  });
  return json;
}

async function getSessionScopeHash(session: SessionTokenPayload): Promise<string> {
  const identity =
    session.mode === 'm3u'
      ? `m3u:${session.m3uUrl || ''}`
      : `xtream:${session.serverUrl || ''}:${session.username || ''}`;
  return sha256Hex(identity);
}

function mapXtreamRawList(
  rawList: Array<Record<string, unknown>>,
  type: MediaType,
  catNameById: Map<string, string>,
): RawCatalogItem[] {
  return rawList.map((raw, idx) => {
    const id = String(
      type === 'series' ? (raw.series_id ?? raw.id ?? idx) : (raw.stream_id ?? raw.id ?? idx),
    );
    const categoryId = String(raw.category_id ?? '');
    const categoryName = catNameById.get(categoryId) || 'Catálogo';
    const title = String(raw.name || raw.title || `Item ${idx + 1}`).trim();
    const rawPoster = String(raw.stream_icon || raw.cover || '').trim();
    const backdropList = Array.isArray(raw.backdrop_path) ? raw.backdrop_path : [];
    const rawBanner = backdropList[0] ? String(backdropList[0]).trim() : rawPoster;
    const genres = raw.genre
      ? String(raw.genre)
          .split(/[,/|]/)
          .map((g) => g.trim())
          .filter(Boolean)
      : [categoryName];
    const year = extractYear(raw.releaseDate || raw.year || raw.added || title);
    const ratingVal = raw.rating ? String(raw.rating).trim() : undefined;
    const containerExt =
      type === 'live'
        ? 'm3u8'
        : raw.container_extension
          ? String(raw.container_extension).toLowerCase().replace(/[^a-z0-9]/g, '')
          : undefined;

    return {
      id,
      type,
      title,
      description: String(raw.plot || raw.description || '').trim(),
      rawPoster,
      rawBanner,
      genres: genres.length ? genres : [categoryName],
      categoryId,
      categoryName,
      year,
      rating: ratingVal && ratingVal !== '0' ? ratingVal : undefined,
      channelNumber: type === 'live' ? Number(raw.num || idx + 1) : undefined,
      containerExt,
    };
  });
}

async function ensureM3UCatalog(
  session: SessionTokenPayload,
  type: MediaType,
): Promise<RawTypeCatalog> {
  const scopeHash = await getSessionScopeHash(session);
  const cacheKey = `m3u-${scopeHash}-${type}`;
  const cached = await getCachedJson<RawTypeCatalog>(cacheKey);
  if (cached) return cached;

  return deduplicateTask(`task-m3u-${scopeHash}`, async () => {
    const again = await getCachedJson<RawTypeCatalog>(cacheKey);
    if (again) return again;

    if (!session.m3uUrl) {
      return {categories: [], items: [], fetchedAt: Date.now()};
    }
    const startedAt = Date.now();
    const res = await safeFetch(session.m3uUrl, {timeoutMs: 25000});
    if (!res.ok) {
      throw new Error(`Não foi possível acessar a lista M3U (HTTP ${res.status}).`);
    }
    const text = await res.text();
    const parsed = parseM3UPlaylistRaw(text);
    console.info('[Cineva API] m3u', {
      durationMs: Date.now() - startedAt,
      live: parsed.live.items.length,
      movie: parsed.movie.items.length,
      series: parsed.series.items.length,
    });
    await Promise.all([
      setCachedJson(`m3u-${scopeHash}-live`, parsed.live),
      setCachedJson(`m3u-${scopeHash}-movie`, parsed.movie),
      setCachedJson(`m3u-${scopeHash}-series`, parsed.series),
    ]);
    return parsed[type];
  });
}

async function loadCategoriesForType(
  session: SessionTokenPayload,
  type: MediaType,
): Promise<CategoryItem[]> {
  if (session.mode === 'm3u') {
    const m3u = await ensureM3UCatalog(session, type);
    return m3u.categories;
  }

  const scopeHash = await getSessionScopeHash(session);
  const cacheKey = `cats-${scopeHash}-${type}`;
  const cached = await getCachedJson<CategoryItem[]>(cacheKey);
  if (cached) return cached;

  return deduplicateTask(cacheKey, async () => {
    const again = await getCachedJson<CategoryItem[]>(cacheKey);
    if (again) return again;

    const catAction =
      type === 'live'
        ? 'get_live_categories'
        : type === 'movie'
          ? 'get_vod_categories'
          : 'get_series_categories';

    const rawCats = await xtreamCall<Array<{category_id: string | number; category_name: string}>>(
      session,
      catAction,
    );

    const categories: CategoryItem[] = Array.isArray(rawCats)
      ? rawCats.map((c) => ({
          id: String(c.category_id),
          name: String(c.category_name || 'Sem categoria').trim(),
          type,
        }))
      : [];

    await setCachedJson(cacheKey, categories);
    return categories;
  });
}

async function loadCategoryItems(
  session: SessionTokenPayload,
  type: MediaType,
  categoryId: string,
  categories: CategoryItem[],
): Promise<RawCatalogItem[]> {
  if (session.mode === 'm3u') {
    const m3u = await ensureM3UCatalog(session, type);
    return categoryId === 'all'
      ? m3u.items
      : m3u.items.filter((i) => i.categoryId === categoryId);
  }

  const scopeHash = await getSessionScopeHash(session);
  const cacheKey = `catitems-${scopeHash}-${type}-${categoryId}`;
  const cached = await getCachedJson<RawCatalogItem[]>(cacheKey);
  if (cached) return cached;

  return deduplicateTask(cacheKey, async () => {
    const again = await getCachedJson<RawCatalogItem[]>(cacheKey);
    if (again) return again;

    const streamAction =
      type === 'live'
        ? 'get_live_streams'
        : type === 'movie'
          ? 'get_vod_streams'
          : 'get_series';

    const catNameById = new Map(categories.map((c) => [c.id, c.name]));
    const rawItems = await xtreamCall<Array<Record<string, unknown>>>(session, streamAction, {
      category_id: categoryId,
    });
    const rawList = Array.isArray(rawItems) ? rawItems : [];
    const mapped = mapXtreamRawList(rawList, type, catNameById);
    await setCachedJson(cacheKey, mapped);
    return mapped;
  });
}

async function loadAllRawItemsForType(
  session: SessionTokenPayload,
  type: MediaType,
): Promise<RawTypeCatalog> {
  if (session.mode === 'm3u') {
    return ensureM3UCatalog(session, type);
  }

  const scopeHash = await getSessionScopeHash(session);
  const cacheKey = `allitems-${scopeHash}-${type}`;
  const cached = await getCachedJson<RawTypeCatalog>(cacheKey);
  if (cached) return cached;

  return deduplicateTask(cacheKey, async () => {
    const again = await getCachedJson<RawTypeCatalog>(cacheKey);
    if (again) return again;

    const streamAction =
      type === 'live'
        ? 'get_live_streams'
        : type === 'movie'
          ? 'get_vod_streams'
          : 'get_series';

    const [categories, rawItems] = await Promise.all([
      loadCategoriesForType(session, type).catch(() => [] as CategoryItem[]),
      xtreamCall<Array<Record<string, unknown>>>(session, streamAction),
    ]);

    const catNameById = new Map(categories.map((c) => [c.id, c.name]));
    const rawList = Array.isArray(rawItems) ? rawItems : [];
    const items = mapXtreamRawList(rawList, type, catNameById);

    const result: RawTypeCatalog = {categories, items, fetchedAt: Date.now()};
    await setCachedJson(cacheKey, result);
    return result;
  });
}

async function buildHomeSectionData(
  session: SessionTokenPayload,
  type: MediaType,
  env: WorkerEnv,
): Promise<HomeSectionResponse> {
  const startedAt = Date.now();
  if (session.mode === 'm3u') {
    const m3u = await ensureM3UCatalog(session, type);
    const items = await materializeMediaItems(m3u.items.slice(0, 18), env);
    const recentlyAdded =
      type === 'live'
        ? []
        : await materializeMediaItems(m3u.items.slice(-8).reverse(), env);
    return {
      type,
      categories: m3u.categories.slice(0, 24),
      items,
      recentlyAdded,
    };
  }

  const scopeHash = await getSessionScopeHash(session);
  const fullCached = await getCachedJson<RawTypeCatalog>(`allitems-${scopeHash}-${type}`);
  if (fullCached) {
    const items = await materializeMediaItems(fullCached.items.slice(0, 18), env);
    const recentlyAdded =
      type === 'live'
        ? []
        : await materializeMediaItems(fullCached.items.slice(-8).reverse(), env);
    return {
      type,
      categories: fullCached.categories.slice(0, 24),
      items,
      recentlyAdded,
    };
  }

  const categories = await loadCategoriesForType(session, type);
  let collected: RawCatalogItem[] = [];

  if (categories.length > 0) {
    // Load only the first 1-3 categories so the home feed opens fast without pulling 30k items
    const candidateCats = categories.slice(0, 3);
    for (const cat of candidateCats) {
      try {
        const catItems = await loadCategoryItems(session, type, cat.id, categories);
        if (catItems.length > 0) {
          collected = collected.concat(catItems);
        }
        if (collected.length >= 24) break;
      } catch {
        // If one category fails, continue with remaining categories
      }
    }
  } else {
    const full = await loadAllRawItemsForType(session, type);
    collected = full.items;
  }

  const [items, recentlyAdded] = await Promise.all([
    materializeMediaItems(collected.slice(0, 18), env),
    type === 'live'
      ? Promise.resolve([] as MediaItem[])
      : materializeMediaItems(collected.slice(-8).reverse(), env),
  ]);

  console.info('[Cineva API] home-section', {
    type,
    categories: categories.length,
    returned: items.length,
    durationMs: Date.now() - startedAt,
  });

  return {
    type,
    categories: categories.slice(0, 24),
    items,
    recentlyAdded,
  };
}

function buildDirectXtreamUrl(
  session: SessionTokenPayload,
  type: MediaType,
  id: string,
  ext?: string,
): {streamUrl: string; streamFormat: StreamFormatType} {
  const cleanUser = encodeURIComponent(session.username || '');
  const cleanPass = encodeURIComponent(session.password || '');
  const cleanId = encodeURIComponent(id);

  if (type === 'live') {
    const normalizedLiveExt = ext === 'ts' ? 'ts' : 'm3u8';
    const streamUrl = `${session.serverUrl}/live/${cleanUser}/${cleanPass}/${cleanId}.${normalizedLiveExt}`;
    return {streamUrl, streamFormat: normalizedLiveExt === 'ts' ? 'ts' : 'hls'};
  }

  const normalizedExt =
    (ext || 'mp4').toLowerCase().replace(/[^a-z0-9]/g, '') || 'mp4';
  const segment = type === 'series' ? 'series' : 'movie';
  const streamUrl = `${session.serverUrl}/${segment}/${cleanUser}/${cleanPass}/${cleanId}.${normalizedExt}`;
  return {
    streamUrl,
    streamFormat: detectStreamFormat(normalizedExt, type),
  };
}

async function resolveVodProviderCandidates(
  session: SessionTokenPayload,
  type: 'movie' | 'series',
  id: string,
  candidates: Array<{url: string; format: StreamFormatType}>,
  env: WorkerEnv,
  signal?: AbortSignal,
): Promise<PlaybackSourceResponse> {
  const seen = new Set<string>();
  const unique = candidates.filter((c) => {
    if (!c.url || seen.has(c.url)) return false;
    seen.add(c.url);
    return true;
  });

  let lastStatus: number | undefined;
  let lastCloudflareBlocked = false;
  let directHttpsFallback: {url: string; format: StreamFormatType} | undefined;
  let hadProbeTimeoutOrConnErr = false;

  for (let i = 0; i < unique.length; i++) {
    if (signal?.aborted) break;
    const candidate = unique[i];
    const probed = await probeStreamCandidate(candidate.url, 7500, signal, {
      rangeBytes: 65535,
      mediaTypeHint: type,
    });

    if (!probed.ok) {
      if (probed.status) {
        lastStatus = probed.status;
      } else {
        hadProbeTimeoutOrConnErr = true;
      }
      if (probed.cloudflareBlocked) {
        lastCloudflareBlocked = true;
        if (!directHttpsFallback) {
          const httpsUrl = await buildDirectHttpsCdnFallback(
            probed.finalUrl,
            candidate.url,
            session,
            signal,
          );
          if (httpsUrl) {
            directHttpsFallback = {
              url: httpsUrl,
              format: detectStreamFormat(httpsUrl, type) || candidate.format,
            };
          }
        }
      }
      continue;
    }

    // Use the actual format detected at the provider's exact URL (without fabricating another URL)
    const effectiveFormat = probed.format || candidate.format;
    const proxiedPrimary = await createStreamProxyUrl(
      candidate.url,
      env,
      effectiveFormat,
      type,
    );
    console.info('[Cineva Playback]', {
      mode: session.mode,
      type,
      id,
      format: effectiveFormat,
      candidateIndex: i + 1,
      url: redactUrlForLog(candidate.url),
    });
    return {
      streamUrl: proxiedPrimary,
      streamFormat: effectiveFormat,
    };
  }

  if (directHttpsFallback) {
    console.info('[Cineva Playback]', {
      mode: session.mode,
      type,
      id,
      format: directHttpsFallback.format,
      fallback: 'direct-https-cdn',
      url: redactUrlForLog(directHttpsFallback.url),
    });
    return {
      streamUrl: directHttpsFallback.url,
      streamFormat: directHttpsFallback.format,
    };
  }

  if (lastStatus === 401 || lastStatus === 403) {
    throw new UpstreamFetchError(
      lastCloudflareBlocked
        ? 'O servidor CDN do provedor bloqueou o acesso via Cloudflare WAF (HTTP 403).'
        : `O link expirou ou o servidor IPTV recusou o acesso ao vídeo (HTTP ${lastStatus}).`,
      lastStatus,
    );
  }
  if (lastStatus === 404 || lastStatus === 410) {
    throw new UpstreamFetchError(
      `Filme ou episódio não encontrado no servidor IPTV (HTTP ${lastStatus}).`,
      404,
    );
  }
  if (lastStatus === 502) {
    throw new UpstreamFetchError(
      'O servidor IPTV retornou uma resposta inválida (HTML/JSON) em vez do vídeo.',
      502,
    );
  }
  if (lastStatus && lastStatus >= 500) {
    throw new UpstreamFetchError(
      `O servidor IPTV retornou erro ao carregar o vídeo (HTTP ${lastStatus}).`,
      502,
    );
  }

  // Only allow primary URL pass-through if probing timed out transiently (not when server returned 4xx/5xx)
  const fallback = unique[0];
  if (fallback && hadProbeTimeoutOrConnErr) {
    const proxiedFallback = await createStreamProxyUrl(
      fallback.url,
      env,
      fallback.format,
      type,
    );
    return {
      streamUrl: proxiedFallback,
      streamFormat: fallback.format,
    };
  }
  throw new Error('Fonte de reprodução não encontrada no provedor IPTV.');
}

async function resolvePlaybackSource(
  session: SessionTokenPayload,
  type: MediaType,
  id: string,
  env: WorkerEnv,
  signal?: AbortSignal,
  seriesIdHint?: string,
): Promise<PlaybackSourceResponse> {
  if (session.mode === 'm3u') {
    const catalog = await ensureM3UCatalog(session, type);
    const normalizedM3uId = type === 'series' ? id.replace(/-ep\d+$/, '') : id;
    const found = catalog.items.find((item) => item.id === id || item.id === normalizedM3uId);
    if (!found?.rawStreamUrl) {
      throw new Error('Fonte de reprodução não encontrada na lista M3U.');
    }

    const cleanPath = found.rawStreamUrl.split('?')[0].split('#')[0].toLowerCase();
    let streamFormat = detectStreamFormat(found.rawStreamUrl, type);
    const hasExplicitExt = /\.(m3u8|ts|mp4|m4v|mov|webm|mkv)(\?|$)/i.test(cleanPath);

    if (type === 'live' && !hasExplicitExt) {
      const probed = await probeStreamCandidate(found.rawStreamUrl, 4000, signal);
      if (probed.ok && probed.format) {
        streamFormat = probed.format;
      }
    } else if (type !== 'live') {
      const probed = await probeStreamCandidate(found.rawStreamUrl, 5000, signal, {
        rangeBytes: 65535,
        mediaTypeHint: type,
      });
      if (!probed.ok && probed.status) {
        if (probed.status === 404 || probed.status === 410) {
          throw new UpstreamFetchError(
            `O arquivo de vídeo não foi encontrado no servidor IPTV (HTTP ${probed.status}).`,
            404,
          );
        }
        if (probed.status === 401 || probed.status === 403) {
          throw new UpstreamFetchError(
            `O link expirou ou o servidor IPTV recusou o acesso ao conteúdo (HTTP ${probed.status}).`,
            probed.status,
          );
        }
        if (probed.status === 502) {
          throw new UpstreamFetchError(
            'O servidor IPTV retornou uma resposta inválida em vez do vídeo.',
            502,
          );
        }
      }
      if (probed.ok && probed.format) {
        streamFormat = probed.format;
      }
    }

    const proxiedUrl = await createStreamProxyUrl(found.rawStreamUrl, env, streamFormat, type);
    console.info('[Cineva Playback]', {
      mode: 'm3u',
      type,
      id,
      format: streamFormat,
      proxied: proxiedUrl.startsWith('/api/'),
      url: redactUrlForLog(found.rawStreamUrl),
    });
    return {streamUrl: proxiedUrl, streamFormat};
  }

  if (!session.serverUrl || !session.username || !session.password) {
    throw new Error('Sessão Xtream Codes inválida.');
  }

  if (type === 'live') {
    const hlsDirect = buildDirectXtreamUrl(session, 'live', id, 'm3u8');
    const tsDirect = buildDirectXtreamUrl(session, 'live', id, 'ts');

    const probedHls = await probeStreamCandidate(hlsDirect.streamUrl, 4500, signal);

    if (probedHls.ok && probedHls.format === 'hls') {
      const [proxiedHls, proxiedTs] = await Promise.all([
        createStreamProxyUrl(hlsDirect.streamUrl, env, 'hls', 'live'),
        createStreamProxyUrl(tsDirect.streamUrl, env, 'ts', 'live'),
      ]);
      console.info('[Cineva Playback]', {
        mode: 'xtream',
        type,
        id,
        format: 'hls',
        hasTsBackup: true,
        url: redactUrlForLog(hlsDirect.streamUrl),
      });
      return {
        streamUrl: proxiedHls,
        streamFormat: 'hls',
        backupStreamUrl: proxiedTs,
        backupStreamFormat: 'ts',
      };
    }

    if (probedHls.ok && probedHls.format === 'ts') {
      const [proxiedUrl, proxiedTs] = await Promise.all([
        createStreamProxyUrl(hlsDirect.streamUrl, env, 'ts', 'live'),
        createStreamProxyUrl(tsDirect.streamUrl, env, 'ts', 'live'),
      ]);
      console.info('[Cineva Playback]', {
        mode: 'xtream',
        type,
        id,
        format: 'ts',
        url: redactUrlForLog(hlsDirect.streamUrl),
      });
      return {
        streamUrl: proxiedUrl,
        streamFormat: 'ts',
        backupStreamUrl: proxiedTs,
        backupStreamFormat: 'ts',
      };
    }

    // Fallback directly to MPEG-TS when .m3u8 is unavailable or returns 404/406
    const proxiedTs = await createStreamProxyUrl(tsDirect.streamUrl, env, 'ts', 'live');
    console.info('[Cineva Playback]', {
      mode: 'xtream',
      type,
      id,
      format: 'ts',
      fallbackFromHlsStatus: probedHls.status ?? 'timeout',
      url: redactUrlForLog(tsDirect.streamUrl),
    });
    return {
      streamUrl: proxiedTs,
      streamFormat: 'ts',
    };
  }

  const scopeHash = await getSessionScopeHash(session);

  if (type === 'movie') {
    const cachedMeta = await getCachedJson<{
      streamId: string;
      ext: string;
      directSource?: string;
    }>(`mov-meta-${scopeHash}-${id}`);

    let streamId = cachedMeta?.streamId || id;
    let ext = cachedMeta?.ext || '';
    let directSource = cachedMeta?.directSource || '';

    if (!cachedMeta) {
      try {
        const vodInfo = await xtreamCall<{movie_data?: Record<string, unknown>}>(
          session,
          'get_vod_info',
          {vod_id: id},
        );
        if (vodInfo?.movie_data) {
          if (vodInfo.movie_data.stream_id) {
            streamId = String(vodInfo.movie_data.stream_id);
          }
          if (vodInfo.movie_data.container_extension) {
            ext = String(vodInfo.movie_data.container_extension);
          }
          if (typeof vodInfo.movie_data.direct_source === 'string') {
            directSource = vodInfo.movie_data.direct_source.trim();
          }
          await setCachedJson(`mov-meta-${scopeHash}-${id}`, {
            streamId,
            ext: ext || 'mp4',
            ...(directSource ? {directSource} : {}),
          });
        }
      } catch {
        // Fallback to cached catalog metadata or default mp4 if get_vod_info fails temporarily
      }
    }

    const effectiveExt = ext || 'mp4';
    const primary = buildDirectXtreamUrl(session, 'movie', streamId, effectiveExt);
    const candidates: Array<{url: string; format: StreamFormatType}> = [
      {url: primary.streamUrl, format: primary.streamFormat},
    ];
    if (directSource && /^https?:\/\//i.test(directSource)) {
      candidates.push({url: directSource, format: detectStreamFormat(directSource, 'movie')});
    }

    return resolveVodProviderCandidates(session, 'movie', streamId, candidates, env, signal);
  }

  let epMeta = await getCachedJson<{
    seriesId?: string;
    ext?: string;
    directSource?: string;
  }>(`ep-meta-${scopeHash}-${id}`);

  if (!epMeta && seriesIdHint) {
    try {
      const seriesData = await xtreamCall<{
        episodes?: Record<string, Array<Record<string, unknown>>>;
      }>(session, 'get_series_info', {series_id: seriesIdHint});
      const rawEpisodesBySeason = seriesData?.episodes || {};
      for (const eps of Object.values(rawEpisodesBySeason)) {
        if (!Array.isArray(eps)) continue;
        for (const ep of eps) {
          const epId = ep.id ? String(ep.id) : '';
          if (!epId) continue;
          const metaEntry = {
            seriesId: seriesIdHint,
            ext: String(ep.container_extension || 'mp4'),
            ...(typeof ep.direct_source === 'string' && ep.direct_source.trim()
              ? {directSource: ep.direct_source.trim()}
              : {}),
          };
          await setCachedJson(`ep-meta-${scopeHash}-${epId}`, metaEntry);
          if (epId === id) {
            epMeta = metaEntry;
          }
        }
      }
    } catch {
      // Fall through if get_series_info fails temporarily
    }
  }

  const epExt = epMeta?.ext || 'mp4';
  const epPrimary = buildDirectXtreamUrl(session, 'series', id, epExt);
  const epCandidates: Array<{url: string; format: StreamFormatType}> = [
    {url: epPrimary.streamUrl, format: epPrimary.streamFormat},
  ];
  if (epMeta?.directSource && /^https?:\/\//i.test(epMeta.directSource)) {
    epCandidates.push({
      url: epMeta.directSource,
      format: detectStreamFormat(epMeta.directSource, 'series'),
    });
  }

  return resolveVodProviderCandidates(session, 'series', id, epCandidates, env, signal);
}

// --- Response, Cookie, Expiration & Security Helpers ---

function jsonResponse(
  data: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

function parseProviderTimestamp(raw: unknown): number | undefined {
  if (raw === null || raw === undefined) return undefined;
  const str = String(raw).trim();
  if (!str || str === '0' || /^null$/i.test(str) || /^unlimited$/i.test(str)) {
    return undefined;
  }
  if (/^\d+$/.test(str)) {
    const num = Number(str);
    if (!Number.isFinite(num) || num <= 0) return undefined;
    // Xtream Codes uses Unix seconds (10 digits), normalize ms if >= 1e12
    return num >= 1e12 ? num : num * 1000;
  }
  const parsed = Date.parse(str);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return parsed;
}

function formatExpirationPtBr(timestampMs: number): string {
  return new Date(timestampMs).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function computeSessionTtlSeconds(expiresAtTimestamp?: number): number {
  if (!expiresAtTimestamp) return SESSION_TTL_SEC;
  const remainingSec = Math.floor((expiresAtTimestamp - Date.now()) / 1000);
  return Math.max(1, Math.min(SESSION_TTL_SEC, remainingSec));
}

function parseCookies(request: Request): Map<string, string> {
  const map = new Map<string, string>();
  const cookieHeader = request.headers.get('cookie');
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (!name) continue;
    try {
      map.set(name, decodeURIComponent(val));
    } catch {
      map.set(name, val);
    }
  }
  return map;
}

function isSecureRequest(request: Request, url: URL): boolean {
  if (url.protocol === 'https:') return true;
  const proto = request.headers.get('x-forwarded-proto');
  return Boolean(proto && proto.split(',')[0].trim().toLowerCase() === 'https');
}

function buildSessionCookieHeader(token: string, maxAgeSec: number, isSecure: boolean): string {
  const encoded = encodeURIComponent(token);
  if (isSecure) {
    return `${SESSION_COOKIE_NAME}=${encoded}; HttpOnly; Secure; SameSite=None; Partitioned; Path=/; Max-Age=${maxAgeSec}`;
  }
  return `${SESSION_COOKIE_NAME}=${encoded}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}`;
}

function buildClearSessionCookieHeader(isSecure: boolean): string {
  if (isSecure) {
    return `${SESSION_COOKIE_NAME}=; HttpOnly; Secure; SameSite=None; Partitioned; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
  }
  return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
}

function verifyStateChangingRequest(request: Request): boolean {
  if (request.headers.get('X-Requested-With')) {
    return true;
  }
  const origin = request.headers.get('Origin');
  const expectedHost =
    request.headers.get('X-Forwarded-Host')?.split(',')[0].trim() ||
    request.headers.get('Host');
  if (origin && expectedHost) {
    try {
      const originHost = new URL(origin).host;
      return originHost.toLowerCase() === expectedHost.toLowerCase();
    } catch {
      return false;
    }
  }
  // Allow same-origin requests without Origin header (e.g. non-browser CLI checks)
  return !origin;
}

async function resolveSession(
  request: Request,
  env: WorkerEnv,
): Promise<{payload: SessionTokenPayload | null; expired: boolean}> {
  const auth = request.headers.get('Authorization');
  let token: string | undefined;
  if (auth && auth.startsWith('Bearer ')) {
    token = auth.slice(7).trim();
  } else {
    token = parseCookies(request).get(SESSION_COOKIE_NAME);
  }
  if (!token) return {payload: null, expired: false};

  const payload = await decryptToken<SessionTokenPayload>(token, env);
  if (!payload) return {payload: null, expired: false};

  if (
    payload.info.expiresAtTimestamp &&
    Date.now() >= payload.info.expiresAtTimestamp
  ) {
    return {payload: null, expired: true};
  }
  return {payload, expired: false};
}

// --- Main Fetch Router ---

export async function handleApiRequest(request: Request, env: WorkerEnv): Promise<Response> {
  const url = new URL(request.url);
  const pathname = url.pathname;
  const method = request.method.toUpperCase();
  const secureCookie = isSecureRequest(request, url);

  try {
    // Health check
    if (pathname === '/api/health' && method === 'GET') {
      return jsonResponse({status: 'ok'});
    }

    // CSRF protection for state-changing requests
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      if (!verifyStateChangingRequest(request)) {
        return jsonResponse({error: 'Origem da requisição não autorizada.'}, 403);
      }
    }

    // Xtream Codes Auth
    if (pathname === '/api/auth/xtream' && method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as {
        serverUrl?: string;
        username?: string;
        password?: string;
      };
      if (!body.serverUrl || !body.username || !body.password) {
        return jsonResponse({error: 'Informe a URL do servidor, usuário e senha.'}, 400);
      }

      const normalizedInput = normalizeServerInput(body.serverUrl);
      const parsedUrl = await validateExternalUrl(normalizedInput);
      const baseOrigin = buildXtreamBaseOrigin(parsedUrl);

      const authUrl = new URL(`${baseOrigin}/player_api.php`);
      authUrl.searchParams.set('username', body.username.trim());
      authUrl.searchParams.set('password', body.password);

      let upstreamRes: Response;
      try {
        upstreamRes = await safeFetch(authUrl.toString(), {timeoutMs: 12000});
      } catch (err) {
        const classified = classifyFetchFailure(err, 'IPTV');
        return jsonResponse({error: classified.message}, classified.statusCode);
      }

      if (upstreamRes.status === 404 || upstreamRes.status === 405 || upstreamRes.status === 410) {
        return jsonResponse(
          {
            error: `Servidor ou rota da API Xtream (/player_api.php) não encontrada (HTTP ${upstreamRes.status}). Verifique o DNS, o protocolo (http/https) e a porta, ou tente conectar pela aba "URL M3U Completa".`,
          },
          404,
        );
      }

      if (upstreamRes.status >= 500 || upstreamRes.status === 429) {
        return jsonResponse(
          {
            error: `Servidor IPTV indisponível no momento (HTTP ${upstreamRes.status}). Tente novamente em alguns instantes.`,
          },
          503,
        );
      }

      const rawBody = await upstreamRes.text().catch(() => '');

      type XtreamAuthPayload = {
        user_info?: {
          auth?: number | string;
          status?: string;
          exp_date?: string | number | null;
          created_at?: string | number | null;
          is_trial?: string | number | null;
          max_connections?: string | number;
          active_cons?: string | number;
          username?: string;
        };
      };

      let data: XtreamAuthPayload | null = null;
      try {
        data = JSON.parse(rawBody) as XtreamAuthPayload;
      } catch {
        data = null;
      }

      if (upstreamRes.status === 401) {
        return jsonResponse(
          {error: 'Credenciais inválidas. Usuário ou senha IPTV incorretos (HTTP 401).'},
          401,
        );
      }

      if (upstreamRes.status === 403) {
        if (data?.user_info && String(data.user_info.auth) !== '1') {
          return jsonResponse(
            {error: 'Credenciais inválidas. Usuário ou senha IPTV incorretos.'},
            401,
          );
        }
        return jsonResponse(
          {
            error:
              'Acesso bloqueado pelo servidor IPTV (HTTP 403). Verifique suas credenciais ou se o provedor permite conexões externas.',
          },
          403,
        );
      }

      if (!upstreamRes.ok) {
        return jsonResponse(
          {error: `Falha ao validar no servidor IPTV (HTTP ${upstreamRes.status}).`},
          upstreamRes.status >= 400 && upstreamRes.status < 500 ? upstreamRes.status : 502,
        );
      }

      if (!data || typeof data !== 'object') {
        return jsonResponse(
          {
            error:
              'Servidor encontrado, mas não retornou uma resposta Xtream Codes válida na rota /player_api.php.',
          },
          422,
        );
      }

      const userInfo = data?.user_info;
      if (!userInfo || Array.isArray(userInfo) || String(userInfo.auth) !== '1') {
        return jsonResponse(
          {error: 'Credenciais inválidas. Usuário ou senha IPTV incorretos.'},
          401,
        );
      }

      const status = String(userInfo.status || 'Active');
      if (status.toLowerCase() !== 'active') {
        return jsonResponse(
          {error: `Conta IPTV com status "${status}". Verifique a validade com seu provedor.`},
          403,
        );
      }

      const expiresAtTimestamp = parseProviderTimestamp(userInfo.exp_date);
      const createdAtTimestamp = parseProviderTimestamp(userInfo.created_at);
      const isTrial = String(userInfo.is_trial ?? '').trim() === '1';

      if (expiresAtTimestamp && Date.now() >= expiresAtTimestamp) {
        return jsonResponse(
          {
            error: `Lista IPTV expirada em ${formatExpirationPtBr(expiresAtTimestamp)}. Conecte uma nova lista ou renove com seu provedor.`,
          },
          403,
          {'Set-Cookie': buildClearSessionCookieHeader(secureCookie)},
        );
      }

      const expiresAt = expiresAtTimestamp
        ? formatExpirationPtBr(expiresAtTimestamp)
        : undefined;

      const info: AuthSessionInfo = {
        authenticated: true,
        mode: 'xtream',
        accountLabel: String(userInfo.username || body.username.trim()),
        serverHost: parsedUrl.host,
        status: 'Ativa',
        expiresAt,
        expiresAtTimestamp,
        createdAtTimestamp,
        isTrial: isTrial || undefined,
        maxConnections: userInfo.max_connections ? String(userInfo.max_connections) : undefined,
        activeConnections: userInfo.active_cons ? String(userInfo.active_cons) : undefined,
        capabilities: {live: true, movies: true, series: true},
      };

      const ttlSec = computeSessionTtlSeconds(expiresAtTimestamp);
      const tokenPayload: SessionTokenPayload = {
        mode: 'xtream',
        serverUrl: baseOrigin,
        username: body.username.trim(),
        password: body.password,
        info,
        exp: Math.floor(Date.now() / 1000) + ttlSec,
      };
      const token = await encryptToken(tokenPayload, env);
      return jsonResponse(
        {token, session: info},
        200,
        {'Set-Cookie': buildSessionCookieHeader(token, ttlSec, secureCookie)},
      );
    }

    // M3U URL Auth
    if (pathname === '/api/auth/m3u' && method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as {m3uUrl?: string};
      if (!body.m3uUrl || !body.m3uUrl.trim()) {
        return jsonResponse({error: 'Informe a URL completa da lista M3U.'}, 400);
      }

      const parsed = await validateExternalUrl(normalizeServerInput(body.m3uUrl));
      let upstreamRes: Response;
      try {
        upstreamRes = await safeFetch(parsed.toString(), {timeoutMs: 20000});
      } catch (err) {
        const classified = classifyFetchFailure(err, 'da lista M3U');
        return jsonResponse({error: classified.message}, classified.statusCode);
      }

      if (upstreamRes.status === 404 || upstreamRes.status === 410) {
        return jsonResponse(
          {
            error: `Lista M3U não encontrada no endereço informado (HTTP ${upstreamRes.status}). Verifique a URL e os parâmetros.`,
          },
          404,
        );
      }
      if (upstreamRes.status === 401 || upstreamRes.status === 403) {
        return jsonResponse(
          {
            error: `Credenciais inválidas ou acesso não autorizado à lista M3U (HTTP ${upstreamRes.status}).`,
          },
          upstreamRes.status,
        );
      }
      if (upstreamRes.status >= 500 || upstreamRes.status === 429) {
        return jsonResponse(
          {
            error: `Servidor da lista M3U indisponível no momento (HTTP ${upstreamRes.status}). Tente novamente em instantes.`,
          },
          503,
        );
      }
      if (!upstreamRes.ok) {
        return jsonResponse(
          {error: `Não foi possível acessar a lista M3U (HTTP ${upstreamRes.status}).`},
          502,
        );
      }

      const contentLength = Number(upstreamRes.headers.get('content-length') || 0);
      if (contentLength > MAX_M3U_BYTES) {
        return jsonResponse({error: 'A lista M3U excede o limite de tamanho suportado.'}, 413);
      }

      const text = await upstreamRes.text();
      if (textEncoder.encode(text).length > MAX_M3U_BYTES) {
        return jsonResponse({error: 'A lista M3U excede o limite de tamanho suportado.'}, 413);
      }
      if (!text.includes('#EXTM3U') && !text.includes('#EXTINF')) {
        return jsonResponse(
          {error: 'O link informado não contém uma playlist M3U válida.'},
          400,
        );
      }

      const parsedCatalog = parseM3UPlaylistRaw(text);
      const totalCount =
        parsedCatalog.live.items.length +
        parsedCatalog.movie.items.length +
        parsedCatalog.series.items.length;

      if (totalCount === 0) {
        return jsonResponse(
          {error: 'Nenhum canal ou conteúdo válido encontrado na lista M3U.'},
          400,
        );
      }

      const info: AuthSessionInfo = {
        authenticated: true,
        mode: 'm3u',
        accountLabel: `Lista M3U (${parsed.hostname})`,
        serverHost: parsed.host,
        status: 'Conectada',
        capabilities: {
          live: parsedCatalog.live.items.length > 0,
          movies: parsedCatalog.movie.items.length > 0,
          series: parsedCatalog.series.items.length > 0,
        },
      };

      const tokenPayload: SessionTokenPayload = {
        mode: 'm3u',
        m3uUrl: parsed.toString(),
        info,
        exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SEC,
      };
      const scopeHash = await getSessionScopeHash(tokenPayload);
      await Promise.all([
        setCachedJson(`m3u-${scopeHash}-live`, parsedCatalog.live),
        setCachedJson(`m3u-${scopeHash}-movie`, parsedCatalog.movie),
        setCachedJson(`m3u-${scopeHash}-series`, parsedCatalog.series),
      ]);

      const token = await encryptToken(tokenPayload, env);
      return jsonResponse(
        {token, session: info},
        200,
        {'Set-Cookie': buildSessionCookieHeader(token, SESSION_TTL_SEC, secureCookie)},
      );
    }

    if (pathname === '/api/auth/session' && method === 'GET') {
      const resolved = await resolveSession(request, env);
      if (resolved.expired) {
        return jsonResponse(
          {
            authenticated: false,
            expired: true,
            message: 'A validade da sua lista IPTV expirou. Conecte uma nova lista.',
          },
          200,
          {'Set-Cookie': buildClearSessionCookieHeader(secureCookie)},
        );
      }
      if (!resolved.payload) {
        return jsonResponse({authenticated: false});
      }

      const payload = resolved.payload;
      const ttlSec = computeSessionTtlSeconds(payload.info.expiresAtTimestamp);
      const nowSec = Math.floor(Date.now() / 1000);

      // Renew rolling cookie window when approaching expiry while preserving exact original expiresAtTimestamp
      if (payload.exp - nowSec < Math.floor(ttlSec / 2)) {
        const refreshedPayload: SessionTokenPayload = {
          ...payload,
          exp: nowSec + ttlSec,
        };
        const refreshedToken = await encryptToken(refreshedPayload, env);
        return jsonResponse(
          {authenticated: true, session: payload.info},
          200,
          {'Set-Cookie': buildSessionCookieHeader(refreshedToken, ttlSec, secureCookie)},
        );
      }

      return jsonResponse({authenticated: true, session: payload.info});
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      return jsonResponse(
        {ok: true},
        200,
        {'Set-Cookie': buildClearSessionCookieHeader(secureCookie)},
      );
    }

    // Owner-configured optional Live TV playlist
    if (pathname === '/api/iptv/owner-live' && method === 'GET') {
      const ownerUrl = env.DEFAULT_LIVE_PLAYLIST_URL?.trim();
      if (!ownerUrl) {
        return jsonResponse({configured: false, categories: [], channels: []});
      }
      try {
        const validated = await validateExternalUrl(ownerUrl);
        const upstreamRes = await safeFetch(validated.toString(), {timeoutMs: 15000});
        if (!upstreamRes.ok) {
          return jsonResponse({configured: true, error: 'Falha ao carregar playlist configurada.'}, 502);
        }
        const text = await upstreamRes.text();
        const parsed = parseM3UPlaylistRaw(text);
        const channels = await materializeMediaItems(parsed.live.items, env, true);
        return jsonResponse({
          configured: true,
          categories: parsed.live.categories,
          channels,
        });
      } catch {
        return jsonResponse({configured: true, error: 'Erro ao conectar à playlist ao vivo.'}, 502);
      }
    }

    // Encrypted stream proxy (resolves HTTP streams over HTTPS, rewrites HLS manifests, hides IPTV credentials)
    if (
      (pathname === '/api/iptv/stream' || pathname.startsWith('/api/iptv/stream.')) &&
      (method === 'GET' || method === 'HEAD')
    ) {
      return handleStreamProxyRequest(request, url, env);
    }

    // Image proxy for HTTP provider covers (small static thumbnails cached for 24h)
    if (pathname === '/api/iptv/image' && method === 'GET') {
      const st = url.searchParams.get('st') || '';
      const payload = await decryptToken<StreamTokenPayload>(st, env);
      if (!payload?.url) {
        return new Response(null, {status: 404});
      }
      try {
        const upstreamRes = await safeFetch(payload.url, {timeoutMs: 8000});
        if (!upstreamRes.ok || !upstreamRes.body) {
          return new Response(null, {status: 404});
        }
        const contentType = upstreamRes.headers.get('content-type') || 'image/jpeg';
        if (!contentType.startsWith('image/')) {
          return new Response(null, {status: 400});
        }
        return new Response(upstreamRes.body, {
          status: 200,
          headers: {
            'Content-Type': contentType,
            'Cache-Control': 'public, max-age=86400',
          },
        });
      } catch {
        return new Response(null, {status: 404});
      }
    }

    // Authenticated Catalog Routes
    const sessionCheck = await resolveSession(request, env);
    if (!sessionCheck.payload) {
      if (sessionCheck.expired) {
        return jsonResponse(
          {
            error: 'A validade desta lista IPTV expirou. Conecte uma nova lista.',
            expired: true,
          },
          401,
          {'Set-Cookie': buildClearSessionCookieHeader(secureCookie)},
        );
      }
      return jsonResponse(
        {error: 'Sessão não autenticada ou expirada. Conecte sua lista IPTV.'},
        401,
      );
    }
    const session = sessionCheck.payload;

    // Progressive single-type Home section (renders movies/series/live as soon as ready)
    if (pathname === '/api/iptv/home-section' && method === 'GET') {
      const rawType = url.searchParams.get('type') || 'movie';
      if (rawType !== 'movie' && rawType !== 'series' && rawType !== 'live') {
        return jsonResponse({error: 'Tipo de seção inválido.'}, 400);
      }
      const section = await buildHomeSectionData(session, rawType, env);
      return jsonResponse(section);
    }

    // Combined Home feed (uses fast per-category loading under the hood)
    if (pathname === '/api/iptv/home' && method === 'GET') {
      const [moviesRes, seriesRes, liveRes] = await Promise.allSettled([
        buildHomeSectionData(session, 'movie', env),
        buildHomeSectionData(session, 'series', env),
        buildHomeSectionData(session, 'live', env),
      ]);

      const moviesCat =
        moviesRes.status === 'fulfilled'
          ? moviesRes.value
          : {type: 'movie' as const, categories: [], items: [], recentlyAdded: []};
      const seriesCat =
        seriesRes.status === 'fulfilled'
          ? seriesRes.value
          : {type: 'series' as const, categories: [], items: [], recentlyAdded: []};
      const liveCat =
        liveRes.status === 'fulfilled'
          ? liveRes.value
          : {type: 'live' as const, categories: [], items: [], recentlyAdded: []};

      const featured = moviesCat.items[0] || seriesCat.items[0] || liveCat.items[0] || null;
      const recentlyAdded = [
        ...moviesCat.recentlyAdded.slice(0, 8),
        ...seriesCat.recentlyAdded.slice(0, 8),
      ].slice(0, 16);

      const response: HomeCatalogResponse = {
        featured,
        liveChannels: liveCat.items,
        popularMovies: moviesCat.items,
        popularSeries: seriesCat.items,
        recentlyAdded,
        categories: {
          movies: moviesCat.categories,
          series: seriesCat.categories,
          live: liveCat.categories,
        },
      };
      return jsonResponse(response);
    }

    // On-demand Playback Resolver (probes stream format & wraps HTTP/credentialed streams securely)
    if (pathname === '/api/iptv/play' && method === 'GET') {
      const rawType = url.searchParams.get('type') || 'movie';
      const id = (url.searchParams.get('id') || '').trim();
      const seriesId = (url.searchParams.get('seriesId') || '').trim() || undefined;
      if ((rawType !== 'movie' && rawType !== 'series' && rawType !== 'live') || !id) {
        return jsonResponse({error: 'Parâmetros de reprodução inválidos.'}, 400);
      }
      const resolved = await resolvePlaybackSource(session, rawType, id, env, request.signal, seriesId);
      return jsonResponse(resolved);
    }

    // Paginated & Category-scoped Catalog
    if (pathname === '/api/iptv/catalog' && method === 'GET') {
      const startedAt = Date.now();
      const rawType = url.searchParams.get('type') || 'movie';
      if (rawType !== 'movie' && rawType !== 'series' && rawType !== 'live') {
        return jsonResponse({error: 'Tipo de catálogo inválido.'}, 400);
      }

      const categoryId = url.searchParams.get('categoryId') || 'all';
      const q = (url.searchParams.get('q') || '').trim().toLowerCase();
      const genre = (url.searchParams.get('genre') || 'all').trim().toLowerCase();
      const year = (url.searchParams.get('year') || 'all').trim();
      const sort = url.searchParams.get('sort') || 'default';
      const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
      const limit = Math.min(80, Math.max(12, Number(url.searchParams.get('limit')) || 36));

      const categories = await loadCategoriesForType(session, rawType);
      const scopeHash = await getSessionScopeHash(session);

      let sourceItems: RawCatalogItem[] = [];
      let hasMoreCategories = false;

      if (session.mode === 'm3u') {
        const full = await ensureM3UCatalog(session, rawType);
        sourceItems =
          categoryId === 'all'
            ? full.items
            : full.items.filter((i) => i.categoryId === categoryId);
      } else if (categoryId !== 'all') {
        // Fast single-category fetch via Xtream category_id
        sourceItems = await loadCategoryItems(session, rawType, categoryId, categories);
      } else {
        const cachedFull = await getCachedJson<RawTypeCatalog>(`allitems-${scopeHash}-${rawType}`);
        if (cachedFull) {
          sourceItems = cachedFull.items;
        } else if (!q && genre === 'all' && year === 'all' && sort === 'default' && categories.length > 0) {
          // Progressive category-by-category loading: never fetch thousands of items on page 1
          // Also cap uncached upstream category calls per Worker invocation to stay well below Cloudflare's subrequest limit
          const targetNeeded = page * limit + 1;
          const progCacheKey = `prog-${scopeHash}-${rawType}`;
          const cachedProg = await getCachedJson<{nextCatIdx: number; items: RawCatalogItem[]}>(progCacheKey);
          let catIdx = cachedProg ? cachedProg.nextCatIdx : 0;
          sourceItems = cachedProg ? [...cachedProg.items] : [];
          let uncachedFetches = 0;
          const MAX_UNCACHED_FETCHES = 6;

          while (
            catIdx < categories.length &&
            sourceItems.length < targetNeeded &&
            uncachedFetches < MAX_UNCACHED_FETCHES
          ) {
            const batch = categories.slice(catIdx, catIdx + 2);
            const results = await Promise.allSettled(
              batch.map(async (c) => {
                const catCacheKey = `catitems-${scopeHash}-${rawType}-${c.id}`;
                const alreadyCached = await getCachedJson<RawCatalogItem[]>(catCacheKey);
                if (!alreadyCached) {
                  uncachedFetches += 1;
                }
                return loadCategoryItems(session, rawType, c.id, categories);
              }),
            );
            for (const r of results) {
              if (r.status === 'fulfilled' && r.value.length > 0) {
                sourceItems = sourceItems.concat(r.value);
              }
            }
            catIdx += batch.length;
          }

          if (catIdx > (cachedProg?.nextCatIdx || 0)) {
            await setCachedJson(progCacheKey, {nextCatIdx: catIdx, items: sourceItems});
          }

          if (sourceItems.length < targetNeeded && catIdx < categories.length) {
            // If many tiny categories still weren't enough, fall back to a single-subrequest full fetch
            const full = await loadAllRawItemsForType(session, rawType);
            sourceItems = full.items;
            hasMoreCategories = false;
          } else {
            hasMoreCategories = catIdx < categories.length;
          }
        } else {
          const full = await loadAllRawItemsForType(session, rawType);
          sourceItems = full.items;
        }
      }

      const yearsSet = new Set<string>();
      const genresSet = new Set<string>();
      for (const item of sourceItems) {
        if (item.year) yearsSet.add(item.year);
        for (const g of item.genres) genresSet.add(g);
      }

      let filtered = sourceItems;
      if (genre !== 'all') {
        filtered = filtered.filter((item) =>
          item.genres.some((g) => g.toLowerCase() === genre),
        );
      }
      if (year !== 'all') {
        filtered = filtered.filter((item) => item.year === year);
      }
      if (q) {
        filtered = filtered.filter(
          (item) =>
            item.title.toLowerCase().includes(q) ||
            item.description.toLowerCase().includes(q) ||
            item.genres.some((g) => g.toLowerCase().includes(q)),
        );
      }

      if (sort === 'title_asc') {
        filtered = [...filtered].sort((a, b) => a.title.localeCompare(b.title, 'pt-BR'));
      } else if (sort === 'title_desc') {
        filtered = [...filtered].sort((a, b) => b.title.localeCompare(a.title, 'pt-BR'));
      } else if (sort === 'year_desc') {
        filtered = [...filtered].sort((a, b) => Number(b.year || 0) - Number(a.year || 0));
      } else if (sort === 'recent') {
        filtered = [...filtered].reverse();
      }

      const total = filtered.length;
      const computedPages = Math.max(1, Math.ceil(total / limit));
      const totalPages = hasMoreCategories ? Math.max(page + 1, computedPages) : computedPages;
      const safePage = Math.min(page, totalPages);
      const start = (safePage - 1) * limit;
      const rawPaged = filtered.slice(start, start + limit);
      const paged = await materializeMediaItems(rawPaged, env);

      console.info('[Cineva API] catalog', {
        type: rawType,
        categoryId,
        page: safePage,
        returned: paged.length,
        durationMs: Date.now() - startedAt,
      });

      const response: PaginatedCatalogResponse = {
        items: paged,
        total,
        page: safePage,
        totalPages,
        hasMore: hasMoreCategories || safePage < totalPages,
        categories,
        years: [...yearsSet].sort((a, b) => Number(b) - Number(a)),
        genres: [...genresSet].slice(0, 40),
      };
      return jsonResponse(response);
    }

    // Item Detail (/api/iptv/item/:type/:id)
    const itemMatch = pathname.match(/^\/api\/iptv\/item\/([^/]+)\/([^/]+)$/);
    if (itemMatch && method === 'GET') {
      const startedAt = Date.now();
      const type = decodeURIComponent(itemMatch[1]);
      const id = decodeURIComponent(itemMatch[2]);
      if (type !== 'movie' && type !== 'series' && type !== 'live') {
        return jsonResponse({error: 'Tipo inválido.'}, 400);
      }

      const scopeHash = await getSessionScopeHash(session);

      // Try locating item in already-cached categories or full cache before downloading entire catalog
      let baseRaw: RawCatalogItem | undefined;
      let poolForRelated: RawCatalogItem[] = [];

      if (session.mode === 'm3u') {
        const m3u = await ensureM3UCatalog(session, type);
        baseRaw = m3u.items.find((i) => i.id === id);
        poolForRelated = m3u.items;
      } else {
        const cachedFull = await getCachedJson<RawTypeCatalog>(`allitems-${scopeHash}-${type}`);
        if (cachedFull) {
          baseRaw = cachedFull.items.find((i) => i.id === id);
          poolForRelated = cachedFull.items;
        } else {
          // Search cached per-category entries for this user first
          const prefix = `catitems-${scopeHash}-${type}-`;
          for (const [k, v] of memoryCatalogCache.entries()) {
            if (k.startsWith(prefix) && v.expiresAt > Date.now()) {
              const catArr = v.data as RawCatalogItem[];
              const hit = catArr.find((i) => i.id === id);
              if (hit) {
                baseRaw = hit;
                poolForRelated = catArr;
                break;
              }
            }
          }
        }
      }

      const relatedRaw = baseRaw
        ? poolForRelated
            .filter((i) => i.id !== id && i.categoryId === baseRaw!.categoryId)
            .slice(0, 12)
        : [];
      const related = await materializeMediaItems(relatedRaw, env);

      if (type === 'movie') {
        if (session.mode === 'xtream') {
          const detailKey = `mov-${scopeHash}-${id}`;
          const cached = await getCachedJson<MediaItem>(detailKey);
          if (cached) {
            return jsonResponse({item: cached, related});
          }
          try {
            const vodInfo = await xtreamCall<{
              info?: Record<string, unknown>;
              movie_data?: Record<string, unknown>;
            }>(session, 'get_vod_info', {vod_id: id});

            const info = vodInfo?.info || {};
            const movieData = vodInfo?.movie_data || {};
            const dur = formatDurationMinutes(info.duration || info.duration_secs);
            const backdropList = Array.isArray(info.backdrop_path) ? info.backdrop_path : [];
            const bannerRaw = backdropList[0]
              ? String(backdropList[0])
              : String(info.movie_image || baseRaw?.rawBanner || '');
            const posterRaw = String(info.movie_image || baseRaw?.rawPoster || '');
            const poster = await createImageProxyUrl(posterRaw, env);
            const banner = (await createImageProxyUrl(bannerRaw, env)) || poster;

            const streamId = String(movieData.stream_id || id);
            const ext = String(
              movieData.container_extension || baseRaw?.containerExt || 'mp4',
            );
            const directSource =
              typeof movieData.direct_source === 'string'
                ? movieData.direct_source.trim()
                : '';
            const direct =
              session.serverUrl && session.username && session.password
                ? buildDirectXtreamUrl(session, 'movie', streamId, ext)
                : undefined;
            const proxiedMovieUrl = direct
              ? await createStreamProxyUrl(direct.streamUrl, env, direct.streamFormat, 'movie')
              : undefined;

            await setCachedJson(`mov-meta-${scopeHash}-${id}`, {
              streamId,
              ext,
              ...(directSource ? {directSource} : {}),
            });

            const enriched: MediaItem = {
              id,
              type: 'movie',
              title: String(movieData.name || info.name || baseRaw?.title || `Filme ${id}`).trim(),
              description: String(
                info.plot || info.description || baseRaw?.description || '',
              ).trim(),
              poster,
              banner,
              year: extractYear(info.releasedate || info.releaseDate) || baseRaw?.year,
              duration: dur.label,
              durationSeconds: dur.seconds,
              genres: info.genre
                ? String(info.genre)
                    .split(/[,/|]/)
                    .map((g) => g.trim())
                    .filter(Boolean)
                : baseRaw?.genres || ['Filme'],
              categoryId: String(movieData.category_id || baseRaw?.categoryId || ''),
              categoryName: baseRaw?.categoryName,
              rating: info.rating ? String(info.rating) : baseRaw?.rating,
              streamUrl: proxiedMovieUrl,
              streamFormat: direct?.streamFormat,
            };

            if (direct) {
              console.info('[Cineva Playback]', {
                type: 'movie',
                id: streamId,
                format: direct.streamFormat,
                url: redactUrlForLog(direct.streamUrl),
                durationMs: Date.now() - startedAt,
              });
            }

            await setCachedJson(detailKey, enriched);
            return jsonResponse({item: enriched, related});
          } catch {
            // Fall back to baseRaw + direct stream URL if available
          }
        }

        if (!baseRaw) {
          return jsonResponse({error: 'Conteúdo não encontrado na sua lista.'}, 404);
        }
        const materialized = await materializeMediaItem(baseRaw, env, session.mode === 'm3u');
        if (session.mode === 'xtream' && !materialized.streamUrl) {
          const direct = buildDirectXtreamUrl(
            session,
            'movie',
            baseRaw.id,
            baseRaw.containerExt || 'mp4',
          );
          materialized.streamUrl = await createStreamProxyUrl(
            direct.streamUrl,
            env,
            direct.streamFormat,
            'movie',
          );
          materialized.streamFormat = direct.streamFormat;
        }
        return jsonResponse({item: materialized, related});
      }

      if (type === 'series') {
        if (session.mode === 'xtream') {
          const detailKey = `ser-${scopeHash}-${id}`;
          const cached = await getCachedJson<SeriesDetail>(detailKey);
          if (cached) {
            return jsonResponse({item: cached, related});
          }
          try {
            const seriesData = await xtreamCall<{
              info?: Record<string, unknown>;
              episodes?: Record<string, Array<Record<string, unknown>>>;
              seasons?: Array<Record<string, unknown>>;
            }>(session, 'get_series_info', {series_id: id});

            const info = seriesData?.info || {};
            const rawEpisodesBySeason = seriesData?.episodes || {};
            const seasonMetaList = Array.isArray(seriesData?.seasons) ? seriesData.seasons : [];

            const seasons: SeasonGroup[] = await Promise.all(
              Object.entries(rawEpisodesBySeason).map(async ([seasonKey, eps]) => {
                const seasonNum = Number(seasonKey) || 1;
                const sMeta = seasonMetaList.find((s) => Number(s.season_number) === seasonNum);
                const episodes: EpisodeItem[] = await Promise.all(
                  (Array.isArray(eps) ? eps : []).map(async (ep, epIdx) => {
                    const epId = ep.id ? String(ep.id) : '';
                    const epNum = Number(ep.episode_num || epIdx + 1);
                    const ext = String(ep.container_extension || 'mp4');
                    const directSource =
                      typeof ep.direct_source === 'string' ? ep.direct_source.trim() : '';
                    const epInfo = (ep.info as Record<string, unknown>) || {};
                    const dur = formatDurationMinutes(epInfo.duration || epInfo.duration_secs);

                    let streamUrl: string | undefined;
                    let streamFormat: StreamFormatType = detectStreamFormat(ext, 'series');
                    if (epId && session.serverUrl && session.username && session.password) {
                      const direct = buildDirectXtreamUrl(session, 'series', epId, ext);
                      streamFormat = direct.streamFormat;
                      streamUrl = await createStreamProxyUrl(
                        direct.streamUrl,
                        env,
                        direct.streamFormat,
                        'series',
                      );
                      await setCachedJson(`ep-meta-${scopeHash}-${epId}`, {
                        seriesId: id,
                        ext,
                        ...(directSource ? {directSource} : {}),
                      });
                    }

                    return {
                      id: epId || `${id}-${seasonNum}-${epIdx + 1}`,
                      seriesId: id,
                      seasonNumber: seasonNum,
                      episodeNumber: epNum,
                      title: String(ep.title || `Episódio ${epNum}`).trim(),
                      description: String(epInfo.plot || '').trim(),
                      duration: dur.label,
                      durationSeconds: dur.seconds,
                      thumbnail: await createImageProxyUrl(
                        String(epInfo.movie_image || info.cover || ''),
                        env,
                      ),
                      streamUrl,
                      streamFormat,
                    };
                  }),
                );

                episodes.sort((a, b) => a.episodeNumber - b.episodeNumber);
                return {
                  seasonNumber: seasonNum,
                  name: String(sMeta?.name || `Temporada ${seasonNum}`),
                  episodes,
                };
              }),
            );
            seasons.sort((a, b) => a.seasonNumber - b.seasonNumber);

            const backdropList = Array.isArray(info.backdrop_path) ? info.backdrop_path : [];
            const bannerRaw = backdropList[0]
              ? String(backdropList[0])
              : String(info.cover || baseRaw?.rawBanner || '');
            const poster = await createImageProxyUrl(
              String(info.cover || baseRaw?.rawPoster || ''),
              env,
            );
            const banner = (await createImageProxyUrl(bannerRaw, env)) || poster;

            const detail: SeriesDetail = {
              id,
              type: 'series',
              title: String(info.name || baseRaw?.title || `Série ${id}`).trim(),
              description: String(info.plot || baseRaw?.description || '').trim(),
              poster,
              banner,
              year: extractYear(info.releaseDate) || baseRaw?.year,
              genres: info.genre
                ? String(info.genre)
                    .split(/[,/|]/)
                    .map((g) => g.trim())
                    .filter(Boolean)
                : baseRaw?.genres || ['Série'],
              categoryId: String(info.category_id || baseRaw?.categoryId || ''),
              categoryName: baseRaw?.categoryName,
              rating: info.rating ? String(info.rating) : baseRaw?.rating,
              seasons,
            };

            console.info('[Cineva API] series-detail', {
              seriesId: id,
              seasons: seasons.length,
              durationMs: Date.now() - startedAt,
            });

            await setCachedJson(detailKey, detail);
            return jsonResponse({item: detail, related});
          } catch {
            // Fall through
          }
        }

        if (!baseRaw) {
          return jsonResponse({error: 'Série não encontrada na sua lista.'}, 404);
        }
        const materialized = await materializeMediaItem(baseRaw, env, session.mode === 'm3u');
        const fallbackDetail: SeriesDetail = {
          ...materialized,
          seasons: materialized.streamUrl
            ? [
                {
                  seasonNumber: 1,
                  name: 'Temporada 1',
                  episodes: [
                    {
                      id: `${materialized.id}-ep1`,
                      seriesId: materialized.id,
                      seasonNumber: 1,
                      episodeNumber: 1,
                      title: materialized.title,
                      description: materialized.description,
                      streamUrl: materialized.streamUrl,
                      streamFormat: materialized.streamFormat,
                    },
                  ],
                },
              ]
            : [],
        };
        return jsonResponse({item: fallbackDetail, related});
      }

      if (!baseRaw) {
        return jsonResponse({error: 'Conteúdo não encontrado na sua lista.'}, 404);
      }
      const materialized = await materializeMediaItem(baseRaw, env, true);
      return jsonResponse({item: materialized, related});
    }

    // Global Search
    if (pathname === '/api/iptv/search' && method === 'GET') {
      const q = (url.searchParams.get('q') || '').trim().toLowerCase();
      if (q.length < 2) {
        return jsonResponse({movies: [], series: [], live: [], episodes: []} satisfies GlobalSearchResponse);
      }

      const scopeHash = await getSessionScopeHash(session);
      const [moviesRes, seriesRes, liveRes] = await Promise.allSettled([
        loadAllRawItemsForType(session, 'movie'),
        loadAllRawItemsForType(session, 'series'),
        loadAllRawItemsForType(session, 'live'),
      ]);

      const rawMovies =
        moviesRes.status === 'fulfilled'
          ? moviesRes.value.items.filter((i) => i.title.toLowerCase().includes(q)).slice(0, 18)
          : [];
      const rawSeries =
        seriesRes.status === 'fulfilled'
          ? seriesRes.value.items.filter((i) => i.title.toLowerCase().includes(q)).slice(0, 18)
          : [];
      const rawLive =
        liveRes.status === 'fulfilled'
          ? liveRes.value.items.filter((i) => i.title.toLowerCase().includes(q)).slice(0, 18)
          : [];

      const [movies, series, live] = await Promise.all([
        materializeMediaItems(rawMovies, env),
        materializeMediaItems(rawSeries, env),
        materializeMediaItems(rawLive, env),
      ]);

      // Search cached series details scoped strictly to the current user's scopeHash
      const episodes: GlobalSearchResponse['episodes'] = [];
      const serPrefix = `ser-${scopeHash}-`;
      for (const [cacheKey, entry] of memoryCatalogCache.entries()) {
        if (!cacheKey.startsWith(serPrefix) || entry.expiresAt <= Date.now()) continue;
        const candidate = entry.data as Partial<SeriesDetail> | undefined;
        if (candidate && Array.isArray(candidate.seasons) && candidate.title) {
          for (const season of candidate.seasons) {
            for (const ep of season.episodes) {
              if (ep.title.toLowerCase().includes(q)) {
                episodes.push({
                  ...ep,
                  seriesTitle: candidate.title,
                  seriesPoster: candidate.poster || '',
                });
              }
            }
          }
        }
      }

      return jsonResponse({
        movies,
        series,
        live,
        episodes: episodes.slice(0, 18),
      } satisfies GlobalSearchResponse);
    }

    return jsonResponse({error: 'Rota interna da API não encontrada.'}, 404);
  } catch (err) {
    const classified = classifyFetchFailure(err, 'IPTV');
    return jsonResponse({error: classified.message}, classified.statusCode);
  }
}
