import type {
  AuthSessionInfo,
  CategoryItem,
  DetectedMediaCodecs,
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
import {
  handleSubtitlesSearchRequest,
  handleSubtitleVttRequest,
} from './subtitlesHandler';

export interface WorkerEnv {
  SESSION_SECRET?: string;
  DEFAULT_LIVE_PLAYLIST_URL?: string;
  SUBDL_API_KEY?: string;
  WYZIE_API_KEY?: string;
  TMDB_API_KEY?: string;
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
  rangeSupported?: boolean;
  exp: number;
}

type StreamFormatType = 'hls' | 'mp4' | 'mkv' | 'ts' | 'unsupported';

interface RawCatalogItem {
  id: string;
  type: MediaType;
  title: string;
  originalTitle?: string;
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
  imdbId?: string;
  tmdbId?: string;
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

const DEFAULT_CHROME_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const ALTERNATE_STREAM_UA = 'VLC/3.0.20 LibVLC/3.0.20';

function mergeRedirectCookies(
  cookieJar: Map<string, string>,
  res: Response,
): void {
  const getSetCookie = (res.headers as unknown as {getSetCookie?: () => string[]}).getSetCookie;
  const setCookieList: string[] =
    typeof getSetCookie === 'function'
      ? getSetCookie.call(res.headers)
      : res.headers.get('set-cookie')
        ? [res.headers.get('set-cookie')!]
        : [];

  for (const raw of setCookieList) {
    const firstPart = raw.split(';')[0]?.trim();
    if (!firstPart) continue;
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = firstPart.slice(0, eqIdx).trim();
    const value = firstPart.slice(eqIdx + 1).trim();
    if (name) {
      cookieJar.set(name, value);
    }
  }
}

async function safeFetchWithUrl(
  targetUrl: string,
  options: {
    method?: 'GET' | 'HEAD';
    timeoutMs?: number;
    headers?: Record<string, string>;
    maxRedirects?: number;
    signal?: AbortSignal;
    keepAliveStreaming?: boolean;
    userAgent?: string;
  } = {},
): Promise<{response: Response; finalUrl: string}> {
  const maxRedirects = options.maxRedirects ?? 6;
  let currentUrl = targetUrl;
  let currentMethod: 'GET' | 'HEAD' = options.method || 'GET';
  const connectTimeoutMs = options.timeoutMs ?? 15000;
  const cookieJar = new Map<string, string>();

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

    const headers: Record<string, string> = {
      'User-Agent': options.userAgent || DEFAULT_CHROME_UA,
      Accept: options.keepAliveStreaming ? '*/*' : 'application/json, text/plain, */*',
      ...(options.headers || {}),
    };
    if (cookieJar.size > 0 && !headers.Cookie) {
      headers.Cookie = [...cookieJar.entries()]
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    }

    let res: Response;
    try {
      res = await fetch(validated.toString(), {
        method: currentMethod,
        redirect: 'manual',
        headers,
        signal: controller.signal,
      });
      clearTimeout(timer);
    } catch (err) {
      clearTimeout(timer);
      if (options.signal) {
        options.signal.removeEventListener('abort', onExternalAbort);
      }
      throw err;
    }

    if (options.signal) {
      options.signal.removeEventListener('abort', onExternalAbort);
    }

    mergeRedirectCookies(cookieJar, res);

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        return {response: res, finalUrl: validated.toString()};
      }
      await res.body?.cancel().catch(() => {});
      if (res.status === 303) {
        currentMethod = 'GET';
      }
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
  if (!trimmed) return false;
  if (trimmed.startsWith('http://')) return true;
  if (mediaType === 'live') return true;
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

async function createStreamProxyUrl(
  rawUrl: string,
  env: WorkerEnv,
  format?: StreamFormatType,
  mediaType?: MediaType,
  rangeSupported?: boolean,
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
    rangeSupported,
    exp: Math.floor(Date.now() / 1000) + STREAM_TOKEN_TTL_SEC,
  };
  const signed = await encryptToken(payload, env);
  return `/api/iptv/stream?st=${encodeURIComponent(signed)}`;
}

function isCloudflareChallengeResponse(res: Response, bodySnippet: string): boolean {
  const server = (res.headers.get('server') || '').toLowerCase();
  const hasCfRay = Boolean(res.headers.get('cf-ray'));
  if (!server.includes('cloudflare') && !hasCfRay) {
    return false;
  }
  return (
    /Attention Required!\s*\|\s*Cloudflare/i.test(bodySnippet) ||
    /cf-error-details|cf_chl_|__cf_chl|\/cdn-cgi\/challenge-platform|Sorry, you have been blocked/i.test(
      bodySnippet,
    ) ||
    /Just a moment\.\.\./i.test(bodySnippet)
  );
}

function isIpLiteralHost(hostname: string): boolean {
  const clean = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(clean)) return true;
  if (clean.includes(':')) return true;
  return false;
}

function urlContainsSensitiveValues(urlStr: string, secrets: string[]): boolean {
  const lowerUrl = urlStr.toLowerCase();
  for (const s of secrets) {
    const trimmed = s.trim();
    if (trimmed.length >= 2 && lowerUrl.includes(trimmed.toLowerCase())) {
      return true;
    }
  }
  return false;
}

async function buildDirectHttpsCdnFallback(
  finalUrl: string,
  originServerUrl: string | undefined,
  sensitiveSecrets: string[],
  mediaType: MediaType | undefined,
  signal?: AbortSignal,
): Promise<{url: string; format: StreamFormatType} | null> {
  try {
    const parsed = new URL(finalUrl);
    if (isIpLiteralHost(parsed.hostname) || isRestrictedHost(parsed.hostname)) {
      return null;
    }
    if (originServerUrl) {
      const originHost = new URL(originServerUrl).hostname.toLowerCase();
      if (parsed.hostname.toLowerCase() === originHost) {
        return null;
      }
    }
    if (parsed.username || parsed.password || urlContainsSensitiveValues(finalUrl, sensitiveSecrets)) {
      return null;
    }

    const format = detectStreamFormat(finalUrl, mediaType);
    // HLS.js requires Fetch/XHR (CORS) and manifest rewriting; direct fallback is only safe for progressive <video> files
    if (format !== 'mp4' && format !== 'mkv') {
      return null;
    }

    parsed.protocol = 'https:';
    if (parsed.port === '80') parsed.port = '';
    const httpsUrl = parsed.toString();
    await validateExternalUrl(httpsUrl);

    // Universal TLS check (works in both Cloudflare Workers and Node.js without node:tls)
    const probeRes = await fetch(httpsUrl, {
      method: 'HEAD',
      redirect: 'manual',
      headers: {'User-Agent': DEFAULT_CHROME_UA},
      signal,
    });
    await probeRes.body?.cancel().catch(() => {});

    // As long as TLS succeeds (even if datacenter IP gets Cloudflare 403), the residential browser can load HTTPS directly
    if (probeRes.status >= 200 && probeRes.status < 500) {
      return {url: httpsUrl, format};
    }
    return null;
  } catch {
    return null;
  }
}

function isStubHeadResponse(res: Response): boolean {
  const cl = res.headers.get('content-length');
  const cr = res.headers.get('content-range');
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  const ar = (res.headers.get('accept-ranges') || '').toLowerCase();
  const isGenericCt = !ct || ct.includes('octet-stream') || ct.includes('text/plain');
  return res.status === 200 && cl === '0' && !cr && (!ar || ar === 'none') && isGenericCt;
}

async function fetchStreamWithFallback(
  targetUrl: string,
  options: {
    method?: 'GET' | 'HEAD';
    timeoutMs?: number;
    headers?: Record<string, string>;
    signal?: AbortSignal;
    keepAliveStreaming?: boolean;
  } = {},
): Promise<{response: Response; finalUrl: string; usedHeadFallbackGet?: boolean}> {
  const requestedMethod = options.method || 'GET';
  let usedHeadFallbackGet = false;

  const tryOnce = async (method: 'GET' | 'HEAD', userAgent: string, extraHeaders?: Record<string, string>) =>
    safeFetchWithUrl(targetUrl, {
      method,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      keepAliveStreaming: options.keepAliveStreaming ?? true,
      userAgent,
      headers: {...(options.headers || {}), ...(extraHeaders || {})},
    });

  let attempt = await tryOnce(requestedMethod, DEFAULT_CHROME_UA);

  // Handle HEAD rejection or empty stub HEAD responses (e.g. CDNs returning Content-Length: 0 on HEAD)
  if (
    requestedMethod === 'HEAD' &&
    (attempt.response.status === 405 ||
      attempt.response.status === 501 ||
      isStubHeadResponse(attempt.response))
  ) {
    await attempt.response.body?.cancel().catch(() => {});
    usedHeadFallbackGet = true;
    attempt = await tryOnce('GET', DEFAULT_CHROME_UA, {Range: 'bytes=0-0'});
  }

  // Only retry with alternate UA when upstream explicitly rejects UA (non-Cloudflare 403, 405, 406, 415, 501)
  if (
    attempt.response.status === 403 ||
    attempt.response.status === 405 ||
    attempt.response.status === 406 ||
    attempt.response.status === 415 ||
    attempt.response.status === 501
  ) {
    let shouldTryAltUa = attempt.response.status !== 403;
    if (attempt.response.status === 403) {
      const server = (attempt.response.headers.get('server') || '').toLowerCase();
      const hasCfRay = Boolean(attempt.response.headers.get('cf-ray'));
      // Don't retry if Cloudflare WAF blocked datacenter IP — alternate UA won't bypass Cloudflare IP blocks
      shouldTryAltUa = !server.includes('cloudflare') && !hasCfRay;
    }

    if (shouldTryAltUa) {
      await attempt.response.body?.cancel().catch(() => {});
      const retryMethod = requestedMethod === 'HEAD' && usedHeadFallbackGet ? 'GET' : requestedMethod;
      const retryExtra = retryMethod === 'GET' && usedHeadFallbackGet ? {Range: 'bytes=0-0'} : undefined;
      attempt = await tryOnce(retryMethod, ALTERNATE_STREAM_UA, retryExtra);
      if (
        requestedMethod === 'HEAD' &&
        (attempt.response.status === 405 ||
          attempt.response.status === 501 ||
          isStubHeadResponse(attempt.response))
      ) {
        await attempt.response.body?.cancel().catch(() => {});
        usedHeadFallbackGet = true;
        attempt = await tryOnce('GET', ALTERNATE_STREAM_UA, {Range: 'bytes=0-0'});
      }
    }
  }

  return {...attempt, usedHeadFallbackGet};
}

function detectContainerAndCodecsFromBytes(
  bytes: Uint8Array,
): {format?: StreamFormatType; codecs?: DetectedMediaCodecs; isTextError?: boolean} {
  if (bytes.length === 0) return {};

  const prefixText = textDecoder
    .decode(bytes.subarray(0, Math.min(256, bytes.length)))
    .replace(/^\uFEFF/, '')
    .trimStart();

  if (prefixText.startsWith('#EXTM3U')) {
    return {format: 'hls'};
  }

  if (/^(<!doctype|<html|<head|<body|<title|<script|<\?xml|\{)/i.test(prefixText)) {
    return {isTextError: true};
  }

  // MPEG-TS sync byte 0x47 (confirm +188 offset if buffer is large enough)
  if (bytes[0] === 0x47 && (bytes.length <= 188 || bytes[188] === 0x47)) {
    return {format: 'ts'};
  }

  // EBML (Matroska .mkv or WebM .webm): 0x1A 0x45 0xDF 0xA3
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  ) {
    const ebmlHeaderText = textDecoder.decode(bytes.subarray(0, Math.min(128, bytes.length))).toLowerCase();
    return {format: ebmlHeaderText.includes('webm') ? 'mp4' : 'mkv'};
  }

  // Legacy unsupported containers (AVI, FLV, ASF/WMV, MPEG-PS)
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x41 &&
    bytes[9] === 0x56 &&
    bytes[10] === 0x49
  ) {
    return {format: 'unsupported'};
  }
  if (bytes.length >= 3 && bytes[0] === 0x46 && bytes[1] === 0x4c && bytes[2] === 0x56) {
    return {format: 'unsupported'};
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x30 &&
    bytes[1] === 0x26 &&
    bytes[2] === 0xb2 &&
    bytes[3] === 0x75
  ) {
    return {format: 'unsupported'};
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x00 &&
    bytes[2] === 0x01 &&
    bytes[3] === 0xba
  ) {
    return {format: 'unsupported'};
  }

  // MP4 / ISO-BMFF ('ftyp' at offset 4, or 'moov'/'wide'/'free' top-level atom)
  if (bytes.length >= 8) {
    const atom = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
    if (atom === 'ftyp' || atom === 'moov' || atom === 'wide' || atom === 'free' || atom === 'skip') {
      const scanLimit = Math.min(bytes.length, 65536);
      let latin = '';
      for (let i = 0; i < scanLimit; i++) {
        latin += String.fromCharCode(bytes[i]);
      }
      const codecs: DetectedMediaCodecs = {};
      if (latin.includes('hev1') || latin.includes('hvc1')) codecs.video = 'hevc';
      else if (latin.includes('avc1') || latin.includes('avc3')) codecs.video = 'h264';
      else if (latin.includes('vp09')) codecs.video = 'vp9';
      else if (latin.includes('av01')) codecs.video = 'av1';
      else if (latin.includes('mp4v')) codecs.video = 'mpeg4';

      if (latin.includes('ec-3')) codecs.audio = 'eac3';
      else if (latin.includes('ac-3')) codecs.audio = 'ac3';
      else if (latin.includes('mp4a')) codecs.audio = 'aac';
      else if (latin.includes('Opus')) codecs.audio = 'opus';
      else if (latin.includes('fLaC')) codecs.audio = 'flac';

      return {
        format: 'mp4',
        codecs: codecs.video || codecs.audio ? codecs : undefined,
      };
    }
  }

  return {};
}

async function readProbePrefixBytes(
  body: ReadableStream<Uint8Array>,
  maxBytes = 65536,
): Promise<Uint8Array> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const {done, value} = await reader.read();
      if (done || !value) break;
      const needed = maxBytes - total;
      const slice = value.byteLength > needed ? value.subarray(0, needed) : value;
      chunks.push(slice);
      total += slice.byteLength;
      if (total >= 16384) {
        // Check if we already have clear format/HTML markers without needing full 64KB
        const preview = concatUint8Chunks(chunks, total);
        const quick = detectContainerAndCodecsFromBytes(preview);
        if (quick.isTextError || quick.format === 'hls' || quick.format === 'ts' || quick.format === 'unsupported' || quick.format === 'mkv') {
          break;
        }
        if (quick.format === 'mp4' && (quick.codecs || !textDecoder.decode(preview.subarray(0, 128)).includes('moov'))) {
          break;
        }
      }
    }
  } catch {
    // Return whatever was read so far
  } finally {
    await reader.cancel().catch(() => {});
  }
  return concatUint8Chunks(chunks, total);
}

interface ProbeCandidateResult {
  ok: boolean;
  status?: number;
  format?: StreamFormatType;
  detectedCodecs?: DetectedMediaCodecs;
  rangeSupported?: boolean;
  finalUrl: string;
  directHttpsFallbackUrl?: string;
  message?: string;
}

async function probeStreamCandidate(
  candidateUrl: string,
  timeoutMs = 7000,
  signal?: AbortSignal,
  mediaTypeHint: MediaType = 'live',
  originServerUrl?: string,
  sensitiveSecrets: string[] = [],
): Promise<ProbeCandidateResult> {
  try {
    const headers: Record<string, string> =
      mediaTypeHint === 'live' ? {} : {Range: 'bytes=0-65535'};
    const {response, finalUrl} = await fetchStreamWithFallback(candidateUrl, {
      method: 'GET',
      timeoutMs,
      headers,
      signal,
      keepAliveStreaming: true,
    });

    if (!response.ok) {
      let snippet = '';
      if (response.status === 403 && response.body) {
        try {
          const bytes = await readProbePrefixBytes(response.body, 8192);
          snippet = textDecoder.decode(bytes);
        } catch {
          snippet = '';
        }
      } else {
        await response.body?.cancel().catch(() => {});
      }

      if (response.status === 403 && isCloudflareChallengeResponse(response, snippet)) {
        const directFallback = await buildDirectHttpsCdnFallback(
          finalUrl,
          originServerUrl,
          sensitiveSecrets,
          mediaTypeHint,
          signal,
        );
        if (directFallback) {
          return {
            ok: true,
            status: 200,
            format: directFallback.format,
            finalUrl: directFallback.url,
            directHttpsFallbackUrl: directFallback.url,
          };
        }
      }

      const message =
        response.status === 404 || response.status === 410
          ? `Este conteúdo não foi encontrado ou foi removido do servidor IPTV (HTTP ${response.status}).`
          : response.status === 401
            ? 'Credenciais recusadas ou sessão expirada no servidor IPTV (HTTP 401).'
            : response.status === 403
              ? 'Acesso bloqueado pelo servidor IPTV ou CDN (HTTP 403). Verifique se a lista está ativa ou atingiu o limite de conexões.'
              : response.status === 429
                ? 'Servidor IPTV temporariamente sobrecarregado (HTTP 429). Aguarde alguns segundos para tentar novamente.'
                : `O servidor IPTV respondeu com erro (HTTP ${response.status}).`;

      return {ok: false, status: response.status, finalUrl, message};
    }

    const ar = (response.headers.get('accept-ranges') || '').trim().toLowerCase();
    const rangeSupported =
      response.status === 206 ||
      Boolean(response.headers.get('content-range')) ||
      (Boolean(ar) && ar !== 'none');

    const ct = (response.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('mpegurl') || ct.includes('x-mpegurl')) {
      await response.body?.cancel().catch(() => {});
      return {ok: true, status: response.status, format: 'hls', rangeSupported, finalUrl};
    }
    if (ct.includes('mp2t')) {
      await response.body?.cancel().catch(() => {});
      return {ok: true, status: response.status, format: 'ts', rangeSupported, finalUrl};
    }

    let ctHintFormat: StreamFormatType | undefined;
    if (ct.includes('matroska')) ctHintFormat = 'mkv';
    else if (ct.includes('mp4') || ct.includes('webm') || ct.includes('quicktime')) ctHintFormat = 'mp4';

    if (!response.body) {
      return {
        ok: true,
        status: response.status,
        format: ctHintFormat || detectStreamFormat(finalUrl, mediaTypeHint),
        rangeSupported,
        finalUrl,
      };
    }

    const bytes = await readProbePrefixBytes(response.body, 65536);
    if (bytes.length === 0) {
      return {
        ok: false,
        status: 502,
        finalUrl,
        message: 'O servidor IPTV retornou uma resposta vazia em vez do fluxo de vídeo.',
      };
    }

    const sniffed = detectContainerAndCodecsFromBytes(bytes);
    if (sniffed.isTextError) {
      const errSnippet = textDecoder.decode(bytes.subarray(0, 2048));
      if (isCloudflareChallengeResponse(response, errSnippet)) {
        const directFallback = await buildDirectHttpsCdnFallback(
          finalUrl,
          originServerUrl,
          sensitiveSecrets,
          mediaTypeHint,
          signal,
        );
        if (directFallback) {
          return {
            ok: true,
            status: 200,
            format: directFallback.format,
            finalUrl: directFallback.url,
            directHttpsFallbackUrl: directFallback.url,
          };
        }
      }
      return {
        ok: false,
        status: 502,
        finalUrl,
        message: 'O servidor IPTV retornou uma página HTML ou resposta JSON inválida em vez do vídeo.',
      };
    }

    const resolvedFormat =
      sniffed.format || ctHintFormat || detectStreamFormat(finalUrl, mediaTypeHint);

    return {
      ok: true,
      status: response.status,
      format: resolvedFormat,
      detectedCodecs: sniffed.codecs,
      rangeSupported,
      finalUrl,
    };
  } catch (err) {
    const classified = classifyFetchFailure(err, 'IPTV');
    return {
      ok: false,
      status: classified.statusCode,
      finalUrl: candidateUrl,
      message: classified.message,
    };
  }
}

async function mintChildProxyUrl(
  rawUri: string,
  baseUrl: string,
  env: WorkerEnv,
): Promise<string> {
  const resolved = new URL(rawUri, baseUrl).toString();
  await validateExternalUrl(resolved);
  const cleanPath = resolved.split('?')[0].split('#')[0].toLowerCase();
  const childFormat: StreamFormatType | undefined = cleanPath.endsWith('.m3u8')
    ? 'hls'
    : cleanPath.endsWith('.ts')
      ? 'ts'
      : undefined;
  const payload: StreamTokenPayload = {
    url: resolved,
    format: childFormat,
    exp: Math.floor(Date.now() / 1000) + STREAM_TOKEN_TTL_SEC,
  };
  const signed = await encryptToken(payload, env);
  return `/api/iptv/stream?st=${encodeURIComponent(signed)}`;
}

async function rewriteM3u8Manifest(
  manifestText: string,
  baseUrl: string,
  env: WorkerEnv,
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
          const proxied = await mintChildProxyUrl(originalUri, baseUrl, env);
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
      const proxied = await mintChildProxyUrl(trimmed, baseUrl, env);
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

function resolveMimeTypeFromFormat(
  format: StreamFormatType | undefined,
  rawCt: string,
): string {
  const lower = rawCt.toLowerCase();
  if (lower && !lower.includes('octet-stream') && !lower.includes('text/plain') && !lower.includes('text/html') && !lower.includes('application/json')) {
    return rawCt;
  }
  if (format === 'ts') return 'video/mp2t';
  if (format === 'mkv') return 'video/x-matroska';
  if (format === 'mp4') return 'video/mp4';
  if (format === 'hls') return 'application/vnd.apple.mpegurl; charset=utf-8';
  return 'application/octet-stream';
}

function copyMediaHeaders(
  upstreamRes: Response,
  contentType: string,
  options: {isHead?: boolean; usedHeadFallbackGet?: boolean; rangeSupported?: boolean} = {},
): Headers {
  const headers = new Headers();
  headers.set('Content-Type', contentType);
  headers.set('Cache-Control', 'no-store, private');

  const contentRange = upstreamRes.headers.get('content-range');
  const upstreamAr = (upstreamRes.headers.get('accept-ranges') || '').trim();
  if (
    upstreamRes.status === 206 ||
    Boolean(contentRange) ||
    (upstreamAr && upstreamAr.toLowerCase() !== 'none') ||
    (options.rangeSupported && upstreamAr.toLowerCase() !== 'none')
  ) {
    headers.set('Accept-Ranges', 'bytes');
  } else if (upstreamAr.toLowerCase() === 'none') {
    headers.set('Accept-Ranges', 'none');
  }

  if (options.isHead && options.usedHeadFallbackGet && contentRange) {
    // Extract total resource length from Content-Range: bytes 0-0/<total> for HEAD responses
    const totalMatch = contentRange.match(/\/(\d+)\s*$/);
    if (totalMatch?.[1]) {
      headers.set('Content-Length', totalMatch[1]);
    }
  } else {
    if (contentRange) headers.set('Content-Range', contentRange);
    const contentLength = upstreamRes.headers.get('content-length');
    if (contentLength && !(options.isHead && contentLength === '0')) {
      headers.set('Content-Length', contentLength);
    }
  }

  for (const h of ['etag', 'last-modified']) {
    const val = upstreamRes.headers.get(h);
    if (val) headers.set(h, val);
  }
  return headers;
}

async function handleStreamProxyRequest(
  request: Request,
  requestUrl: URL,
  env: WorkerEnv,
): Promise<Response> {
  const st = requestUrl.searchParams.get('st') || '';
  const payload = await decryptToken<StreamTokenPayload>(st, env);
  if (!payload?.url) {
    return jsonResponse({error: 'Token de reprodução inválido ou expirado.'}, 401);
  }

  const isHead = request.method.toUpperCase() === 'HEAD';
  const upstreamHeaders: Record<string, string> = {};
  const rangeHeader = request.headers.get('range');
  if (rangeHeader) upstreamHeaders.Range = rangeHeader;
  const ifRangeHeader = request.headers.get('if-range');
  if (ifRangeHeader) upstreamHeaders['If-Range'] = ifRangeHeader;

  let upstreamRes: Response;
  let finalUrl: string;
  let usedHeadFallbackGet = false;
  try {
    const fetched = await fetchStreamWithFallback(payload.url, {
      method: isHead ? 'HEAD' : 'GET',
      timeoutMs: 15000,
      headers: upstreamHeaders,
      signal: request.signal,
      keepAliveStreaming: true,
    });
    upstreamRes = fetched.response;
    finalUrl = fetched.finalUrl;
    usedHeadFallbackGet = Boolean(fetched.usedHeadFallbackGet);
  } catch (err) {
    const classified = classifyFetchFailure(err, 'de mídia');
    return isHead
      ? new Response(null, {status: classified.statusCode, headers: {'Cache-Control': 'no-store, private'}})
      : jsonResponse({error: classified.message}, classified.statusCode);
  }

  if (!upstreamRes.ok) {
    await upstreamRes.body?.cancel().catch(() => {});
    const status = upstreamRes.status || 502;
    if (isHead) {
      return new Response(null, {status, headers: {'Cache-Control': 'no-store, private'}});
    }
    const errMsg =
      status === 404 || status === 410
        ? `Conteúdo não encontrado ou removido no servidor IPTV (HTTP ${status}).`
        : status === 401 || status === 403
          ? `Acesso recusado pelo servidor IPTV ou CDN (HTTP ${status}).`
          : status === 429
            ? 'Servidor IPTV sobrecarregado (HTTP 429).'
            : `Falha ao obter mídia do servidor IPTV (HTTP ${status}).`;
    return jsonResponse({error: errMsg}, status);
  }

  const rawCt = upstreamRes.headers.get('content-type') || '';
  const lowerCt = rawCt.toLowerCase();
  const cleanFinalPath = finalUrl.split('?')[0].split('#')[0].toLowerCase();

  if (isHead) {
    await upstreamRes.body?.cancel().catch(() => {});
    const headFormat = payload.format || detectStreamFormat(finalUrl, payload.mediaType);
    const resolvedCt = resolveMimeTypeFromFormat(headFormat, rawCt);
    const headers = copyMediaHeaders(upstreamRes, resolvedCt, {
      isHead: true,
      usedHeadFallbackGet,
      rangeSupported: payload.rangeSupported,
    });
    return new Response(null, {
      status: usedHeadFallbackGet && upstreamRes.status === 206 ? 200 : upstreamRes.status,
      headers,
    });
  }

  if (!upstreamRes.body) {
    return jsonResponse({error: 'Resposta de vídeo vazia do servidor IPTV.'}, 502);
  }

  const looksLikeConfirmedBinaryMedia =
    (upstreamRes.status === 206 && lowerCt.startsWith('video/')) ||
    lowerCt.startsWith('video/') ||
    lowerCt.startsWith('audio/');

  const needsInspection =
    !looksLikeConfirmedBinaryMedia ||
    lowerCt.includes('mpegurl') ||
    lowerCt.includes('x-mpegurl') ||
    lowerCt.includes('html') ||
    lowerCt.includes('json') ||
    lowerCt.includes('xml') ||
    cleanFinalPath.endsWith('.m3u8') ||
    payload.format === 'hls';

  if (!needsInspection) {
    const resolvedCt = resolveMimeTypeFromFormat(
      payload.format || detectStreamFormat(finalUrl, payload.mediaType),
      rawCt,
    );
    const headers = copyMediaHeaders(upstreamRes, resolvedCt);
    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      headers,
    });
  }

  const reader = upstreamRes.body.getReader();
  const firstRead = await reader.read();
  if (firstRead.done || !firstRead.value) {
    await reader.cancel().catch(() => {});
    return jsonResponse({error: 'Fluxo de vídeo encerrado sem dados pelo servidor IPTV.'}, 502);
  }

  const firstChunk = firstRead.value;
  const sniffed = detectContainerAndCodecsFromBytes(firstChunk);

  if (sniffed.format === 'hls') {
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
          return jsonResponse({error: 'Playlist HLS excedeu o limite permitido.'}, 502);
        }
        chunks.push(next.value);
      }
    }

    const manifestText = textDecoder.decode(concatUint8Chunks(chunks, totalBytes));
    const rewritten = await rewriteM3u8Manifest(manifestText, finalUrl, env);
    return new Response(rewritten, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
        'Cache-Control': 'no-store, private',
      },
    });
  }

  if (sniffed.isTextError) {
    const snippetText = textDecoder.decode(firstChunk.subarray(0, 4096));
    await reader.cancel().catch(() => {});
    const isCf = isCloudflareChallengeResponse(upstreamRes, snippetText);
    return jsonResponse(
      {
        error: isCf
          ? 'Acesso bloqueado por proteção Cloudflare no servidor de vídeo (HTTP 403).'
          : 'O servidor IPTV retornou uma resposta HTML/JSON inválida em vez do fluxo de vídeo.',
      },
      isCf ? 403 : 502,
    );
  }

  // Binary payload (MP4/MKV/WebM/TS served with generic Content-Type): prepend peeked chunk and stream continuously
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

  const inferredFormat =
    sniffed.format || payload.format || detectStreamFormat(finalUrl, payload.mediaType);
  const resolvedCt =
    sniffed.format === 'mp4' &&
    firstChunk[0] === 0x1a &&
    firstChunk[1] === 0x45
      ? 'video/webm'
      : resolveMimeTypeFromFormat(inferredFormat, rawCt);
  const headers = copyMediaHeaders(upstreamRes, resolvedCt);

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
    originalTitle: raw.originalTitle,
    description: raw.description,
    poster,
    banner,
    genres: raw.genres.length ? raw.genres : [raw.categoryName || 'Catálogo'],
    categoryId: raw.categoryId,
    categoryName: raw.categoryName,
    year: raw.year,
    rating: raw.rating,
    channelNumber: raw.channelNumber,
    imdbId: raw.imdbId,
    tmdbId: raw.tmdbId,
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
      if (res.status === 502 || res.status === 503 || res.status === 504) {
        await res.body?.cancel().catch(() => {});
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 300));
          continue;
        }
      }
      break;
    } catch (err) {
      lastErr = err;
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      throw err;
    }
  }

  if (!res) {
    throw lastErr instanceof Error ? lastErr : new Error('Falha ao conectar ao servidor IPTV.');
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

    const originalTitleRaw = String(
      raw.o_name || raw.original_name || raw.original_title || '',
    ).trim();

    return {
      id,
      type,
      title,
      originalTitle: originalTitleRaw || undefined,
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
      imdbId: extractOptionalImdbId(raw.imdb_id, raw.imdb),
      tmdbId: extractOptionalTmdbId(raw.tmdb_id, raw.tmdb),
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

async function findCachedMovieExt(
  scopeHash: string,
  id: string,
): Promise<string | undefined> {
  const cachedFull = await getCachedJson<RawTypeCatalog>(`allitems-${scopeHash}-movie`);
  const fullHit = cachedFull?.items.find((i) => i.id === id);
  if (fullHit?.containerExt) return fullHit.containerExt;
  const prefix = `catitems-${scopeHash}-movie-`;
  for (const [k, v] of memoryCatalogCache.entries()) {
    if (k.startsWith(prefix) && v.expiresAt > Date.now()) {
      const hit = (v.data as RawCatalogItem[]).find((i) => i.id === id);
      if (hit?.containerExt) return hit.containerExt;
    }
  }
  return undefined;
}

async function resolveSeriesEpisodeSourceHint(
  session: SessionTokenPayload,
  scopeHash: string,
  episodeId: string,
  seriesId?: string,
): Promise<{ext?: string; directSource?: string}> {
  if (seriesId) {
    const cachedDetail = await getCachedJson<SeriesDetail>(`ser-${scopeHash}-${seriesId}`);
    if (cachedDetail) {
      for (const season of cachedDetail.seasons) {
        const ep = season.episodes.find((e) => e.id === episodeId);
        if (ep?.streamFormat) {
          return {ext: ep.streamFormat === 'hls' ? 'm3u8' : ep.streamFormat};
        }
      }
    }
  } else {
    const serPrefix = `ser-${scopeHash}-`;
    for (const [k, v] of memoryCatalogCache.entries()) {
      if (!k.startsWith(serPrefix) || v.expiresAt <= Date.now()) continue;
      const detail = v.data as Partial<SeriesDetail>;
      if (!Array.isArray(detail.seasons)) continue;
      for (const season of detail.seasons) {
        const ep = season.episodes.find((e) => e.id === episodeId);
        if (ep?.streamFormat) {
          return {ext: ep.streamFormat === 'hls' ? 'm3u8' : ep.streamFormat};
        }
      }
    }
  }

  if (seriesId) {
    try {
      const seriesData = await xtreamCall<{
        episodes?: Record<string, Array<Record<string, unknown>>>;
      }>(session, 'get_series_info', {series_id: seriesId});
      for (const eps of Object.values(seriesData?.episodes || {})) {
        if (!Array.isArray(eps)) continue;
        const found = eps.find((e) => String(e.id ?? '') === episodeId);
        if (found) {
          const directSource =
            typeof found.direct_source === 'string' && /^https?:\/\//i.test(found.direct_source.trim())
              ? found.direct_source.trim()
              : undefined;
          const ext = found.container_extension
            ? String(found.container_extension).toLowerCase().replace(/[^a-z0-9]/g, '')
            : undefined;
          return {ext, directSource};
        }
      }
    } catch {
      // Fallback to default mp4 extension if get_series_info fails transiently
    }
  }
  return {};
}

async function resolvePlaybackSource(
  session: SessionTokenPayload,
  type: MediaType,
  id: string,
  env: WorkerEnv,
  signal?: AbortSignal,
  seriesId?: string,
): Promise<PlaybackSourceResponse> {
  if (session.mode === 'm3u') {
    const catalog = await ensureM3UCatalog(session, type);
    const found = catalog.items.find((item) => item.id === id);
    if (!found?.rawStreamUrl) {
      throw new UpstreamFetchError('Fonte de reprodução não encontrada na lista M3U.', 404);
    }

    const probed = await probeStreamCandidate(found.rawStreamUrl, 6000, signal, type);
    if (!probed.ok) {
      throw new UpstreamFetchError(
        probed.message || 'Falha ao acessar o fluxo de vídeo da lista M3U.',
        probed.status || 502,
      );
    }

    const streamFormat = probed.format || detectStreamFormat(found.rawStreamUrl, type);
    const proxiedUrl = probed.directHttpsFallbackUrl
      ? probed.directHttpsFallbackUrl
      : await createStreamProxyUrl(found.rawStreamUrl, env, streamFormat, type);
    console.info('[Cineva Playback]', {
      mode: 'm3u',
      type,
      id,
      format: streamFormat,
      proxied: proxiedUrl.startsWith('/api/'),
      url: redactUrlForLog(found.rawStreamUrl),
    });
    return {
      streamUrl: proxiedUrl,
      streamFormat,
      detectedCodecs: probed.detectedCodecs,
    };
  }

  if (!session.serverUrl || !session.username || !session.password) {
    throw new UpstreamFetchError('Sessão Xtream Codes inválida.', 401);
  }

  const sensitiveSecrets = [session.username, session.password];

  if (type === 'live') {
    const hlsDirect = buildDirectXtreamUrl(session, 'live', id, 'm3u8');
    const tsDirect = buildDirectXtreamUrl(session, 'live', id, 'ts');

    const probedHls = await probeStreamCandidate(
      hlsDirect.streamUrl,
      4500,
      signal,
      'live',
      session.serverUrl,
      sensitiveSecrets,
    );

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
    let streamId = id;
    let ext = (await findCachedMovieExt(scopeHash, id)) || 'mp4';
    let directSourceUrl: string | undefined;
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
        if (
          typeof vodInfo.movie_data.direct_source === 'string' &&
          /^https?:\/\//i.test(vodInfo.movie_data.direct_source.trim())
        ) {
          directSourceUrl = vodInfo.movie_data.direct_source.trim();
        }
      }
    } catch {
      // Fallback to cached extension / default mp4 with requested id
    }

    const built = directSourceUrl
      ? {
          streamUrl: (await validateExternalUrl(directSourceUrl)).toString(),
          streamFormat: detectStreamFormat(directSourceUrl, 'movie'),
        }
      : buildDirectXtreamUrl(session, 'movie', streamId, ext);

    const probed = await probeStreamCandidate(
      built.streamUrl,
      7500,
      signal,
      'movie',
      session.serverUrl,
      sensitiveSecrets,
    );

    if (!probed.ok) {
      throw new UpstreamFetchError(
        probed.message || 'Falha ao carregar este filme do servidor IPTV.',
        probed.status || 502,
      );
    }

    const effectiveFormat = probed.format || built.streamFormat;
    const finalStreamUrl = probed.directHttpsFallbackUrl
      ? probed.directHttpsFallbackUrl
      : await createStreamProxyUrl(
          built.streamUrl,
          env,
          effectiveFormat,
          'movie',
          probed.rangeSupported,
        );

    console.info('[Cineva Playback]', {
      mode: 'xtream',
      type,
      id: streamId,
      format: effectiveFormat,
      directCdnFallback: Boolean(probed.directHttpsFallbackUrl),
      codecs: probed.detectedCodecs,
      url: redactUrlForLog(built.streamUrl),
    });

    return {
      streamUrl: finalStreamUrl,
      streamFormat: effectiveFormat,
      detectedCodecs: probed.detectedCodecs,
    };
  }

  // Series episode resolution (uses real container_extension / direct_source from episode metadata)
  const epHint = await resolveSeriesEpisodeSourceHint(session, scopeHash, id, seriesId);
  const built = epHint.directSource
    ? {
        streamUrl: (await validateExternalUrl(epHint.directSource)).toString(),
        streamFormat: detectStreamFormat(epHint.directSource, 'series'),
      }
    : buildDirectXtreamUrl(session, 'series', id, epHint.ext || 'mp4');

  const probed = await probeStreamCandidate(
    built.streamUrl,
    7500,
    signal,
    'series',
    session.serverUrl,
    sensitiveSecrets,
  );

  if (!probed.ok) {
    throw new UpstreamFetchError(
      probed.message || 'Falha ao carregar este episódio do servidor IPTV.',
      probed.status || 502,
    );
  }

  const effectiveFormat = probed.format || built.streamFormat;
  const finalStreamUrl = probed.directHttpsFallbackUrl
    ? probed.directHttpsFallbackUrl
    : await createStreamProxyUrl(
        built.streamUrl,
        env,
        effectiveFormat,
        'series',
        probed.rangeSupported,
      );

  console.info('[Cineva Playback]', {
    mode: 'xtream',
    type,
    id,
    seriesId: seriesId || undefined,
    format: effectiveFormat,
    directCdnFallback: Boolean(probed.directHttpsFallbackUrl),
    codecs: probed.detectedCodecs,
    url: redactUrlForLog(built.streamUrl),
  });

  return {
    streamUrl: finalStreamUrl,
    streamFormat: effectiveFormat,
    detectedCodecs: probed.detectedCodecs,
  };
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

function extractOptionalImdbId(...candidates: unknown[]): string | undefined {
  for (const raw of candidates) {
    if (raw === null || raw === undefined) continue;
    const str = String(raw).trim();
    if (/^tt\d{5,12}$/i.test(str)) {
      return str.toLowerCase();
    }
  }
  return undefined;
}

function extractOptionalTmdbId(...candidates: unknown[]): string | undefined {
  for (const raw of candidates) {
    if (raw === null || raw === undefined) continue;
    const str = String(raw).trim();
    if (/^\d{1,12}$/.test(str) && str !== '0') {
      return str;
    }
  }
  return undefined;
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
    if (pathname === '/api/iptv/stream' && (method === 'GET' || method === 'HEAD')) {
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

    // Signed WebVTT subtitle proxy (keeps WYZIE_API_KEY on server, avoids video crossOrigin issues)
    if (pathname === '/api/legendas/vtt' && method === 'GET') {
      return handleSubtitleVttRequest(url, env, {
        encryptToken: (payload) => encryptToken(payload, env),
        decryptToken: (token) => decryptToken(token, env),
      });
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

    // Automatic Portuguese subtitles via Wyzie Subs (authenticated so quota stays protected)
    if (pathname === '/api/legendas' && method === 'GET') {
      const scopeHash = await getSessionScopeHash(session);
      return handleSubtitlesSearchRequest(url, env, {
        encryptToken: (payload) => encryptToken(payload, env),
        decryptToken: (token) => decryptToken(token, env),
        resolveExternalIds: async (itemId, mediaType) => {
          if (session.mode !== 'xtream' || !itemId || !/^[a-zA-Z0-9_-]{1,64}$/.test(itemId)) {
            return null;
          }
          const idCacheKey = `extids-v2-${scopeHash}-${mediaType}-${itemId}`;
          const cachedIds = await getCachedJson<{
            imdbId?: string;
            tmdbId?: string;
            title?: string;
            originalTitle?: string;
            year?: string;
          }>(idCacheKey);
          if (cachedIds) return cachedIds;

          try {
            if (mediaType === 'series') {
              const serRes = await xtreamCall<{info?: Record<string, unknown>}>(
                session,
                'get_series_info',
                {series_id: itemId},
              );
              const info = serRes?.info || {};
              const result = {
                imdbId: extractOptionalImdbId(info.imdb_id, info.imdb),
                tmdbId: extractOptionalTmdbId(info.tmdb_id, info.tmdb),
                title: typeof info.name === 'string' ? info.name.trim() : undefined,
                originalTitle:
                  String(info.o_name || info.original_name || info.original_title || '').trim() ||
                  undefined,
                year: extractYear(info.releaseDate || info.releasedate),
              };
              await setCachedJson(idCacheKey, result);
              return result;
            }
            const vodRes = await xtreamCall<{
              info?: Record<string, unknown>;
              movie_data?: Record<string, unknown>;
            }>(session, 'get_vod_info', {vod_id: itemId});
            const info = vodRes?.info || {};
            const movieData = vodRes?.movie_data || {};
            const result = {
              imdbId: extractOptionalImdbId(
                info.imdb_id,
                info.imdb,
                movieData.imdb_id,
                movieData.imdb,
              ),
              tmdbId: extractOptionalTmdbId(
                info.tmdb_id,
                info.tmdb,
                movieData.tmdb_id,
                movieData.tmdb,
              ),
              title: String(movieData.name || info.name || '').trim() || undefined,
              originalTitle:
                String(
                  info.o_name ||
                    info.original_name ||
                    info.original_title ||
                    movieData.o_name ||
                    movieData.original_name ||
                    movieData.original_title ||
                    '',
                ).trim() || undefined,
              year: extractYear(info.releasedate || info.releaseDate),
            };
            await setCachedJson(idCacheKey, result);
            return result;
          } catch {
            return null;
          }
        },
      });
    }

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
              typeof movieData.direct_source === 'string' &&
              /^https?:\/\//i.test(movieData.direct_source.trim())
                ? movieData.direct_source.trim()
                : undefined;
            const direct = directSource
              ? {
                  streamUrl: (await validateExternalUrl(directSource)).toString(),
                  streamFormat: detectStreamFormat(directSource, 'movie'),
                }
              : session.serverUrl && session.username && session.password
                ? buildDirectXtreamUrl(session, 'movie', streamId, ext)
                : undefined;
            const proxiedMovieUrl = direct
              ? await createStreamProxyUrl(direct.streamUrl, env, direct.streamFormat, 'movie')
              : undefined;

            const enriched: MediaItem = {
              id,
              type: 'movie',
              title: String(movieData.name || info.name || baseRaw?.title || `Filme ${id}`).trim(),
              originalTitle:
                String(
                  info.o_name ||
                    info.original_name ||
                    info.original_title ||
                    movieData.o_name ||
                    movieData.original_name ||
                    movieData.original_title ||
                    baseRaw?.originalTitle ||
                    '',
                ).trim() || undefined,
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
              imdbId: extractOptionalImdbId(info.imdb_id, info.imdb, movieData.imdb_id, movieData.imdb, baseRaw?.imdbId),
              tmdbId: extractOptionalTmdbId(info.tmdb_id, info.tmdb, movieData.tmdb_id, movieData.tmdb, baseRaw?.tmdbId),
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
                    const epInfo = (ep.info as Record<string, unknown>) || {};
                    const dur = formatDurationMinutes(epInfo.duration || epInfo.duration_secs);

                    const epDirectSource =
                      typeof ep.direct_source === 'string' &&
                      /^https?:\/\//i.test(ep.direct_source.trim())
                        ? ep.direct_source.trim()
                        : undefined;
                    let streamUrl: string | undefined;
                    let streamFormat: StreamFormatType = epDirectSource
                      ? detectStreamFormat(epDirectSource, 'series')
                      : detectStreamFormat(ext, 'series');
                    if (epDirectSource) {
                      const validDirect = (await validateExternalUrl(epDirectSource)).toString();
                      streamUrl = await createStreamProxyUrl(validDirect, env, streamFormat, 'series');
                    } else if (epId && session.serverUrl && session.username && session.password) {
                      const direct = buildDirectXtreamUrl(session, 'series', epId, ext);
                      streamFormat = direct.streamFormat;
                      streamUrl = await createStreamProxyUrl(
                        direct.streamUrl,
                        env,
                        direct.streamFormat,
                        'series',
                      );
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
              originalTitle:
                String(
                  info.o_name ||
                    info.original_name ||
                    info.original_title ||
                    baseRaw?.originalTitle ||
                    '',
                ).trim() || undefined,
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
              imdbId: extractOptionalImdbId(info.imdb_id, info.imdb, baseRaw?.imdbId),
              tmdbId: extractOptionalTmdbId(info.tmdb_id, info.tmdb, baseRaw?.tmdbId),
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
