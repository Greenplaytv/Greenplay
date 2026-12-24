import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import Hls from 'hls.js';
import mpegts from 'mpegts.js';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  ChevronRight,
  FastForward,
  ListVideo,
  Maximize,
  Minimize,
  Pause,
  Play,
  Plug,
  Radio,
  RotateCcw,
  RotateCw,
  Scan,
  SkipForward,
  Subtitles,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  EpisodeItem,
  MediaItem,
  MediaType,
  PlaybackSourceResponse,
  PlayerTarget,
  SeasonSubtitlesResponse,
  SubtitleTrack,
  SubtitlesSearchResponse,
} from '../types/catalog';
import {
  buildCleanWebVtt,
  formatSubtitleReasonMessage,
  parseWebVttCues,
  resolveEffectiveSeasonEpisode,
  type ParsedWebVttCue,
} from '../utils/subtitleParsing';
import {
  DEFAULT_SUBTITLE_APPEARANCE,
  findActiveSubtitleCues,
  loadSubtitleAppearance,
  loadSubtitlePreference,
  saveSubtitleAppearance,
  saveSubtitlePreference,
  type SubtitleAppearance,
  type SubtitlePreference,
} from '../utils/subtitleAppearance';
import {
  SubtitleAppearanceSection,
  SubtitleOverlay,
} from './SubtitleAppearanceSection';

// Keep mpegts.js internal console noise suppressed and never log raw stream URLs
mpegts.LoggingControl.applyConfig({
  enableDebug: false,
  enableVerbose: false,
  enableInfo: false,
  enableWarn: false,
  enableError: true,
});

type VideoFitMode = 'contain' | 'cover' | 'fill';
type StreamFormat = 'hls' | 'mp4' | 'mkv' | 'ts' | 'unsupported';
type PlayerErrorCategory =
  | 'network'
  | 'timeout'
  | 'format'
  | 'invalid_url'
  | 'mixed_content'
  | 'provider_http';

interface PlayerErrorState {
  category: PlayerErrorCategory;
  message: string;
}

const FIT_MODE_STORAGE_KEY = 'greenplay_player_fit_mode';
const SUBTITLE_OFFSET_STORAGE_PREFIX = 'cineva_subtitle_offset_';
const MAX_LIVE_AUTO_RETRIES = 4;
const MAX_VOD_AUTO_RETRIES = 2;
const RETRY_DELAYS_MS = [1200, 2500, 4000, 6000];
const STARTUP_TIMEOUT_MS = 22000;
const HEALTHY_RESET_MS = 10000;
const STALL_WATCHDOG_MS = 15000;

const FIT_MODE_OPTIONS: {value: VideoFitMode; label: string; shortLabel: string}[] = [
  {value: 'contain', label: 'Ajustar (Original)', shortLabel: 'Ajustar'},
  {value: 'cover', label: 'Preencher tela', shortLabel: 'Preencher'},
  {value: 'fill', label: 'Esticar bordas', shortLabel: 'Esticar'},
];

const INTRO_SKIP_SECONDS = 85;
const INTRO_WINDOW_MAX_SECONDS = 300;
const SEEK_STEP_SECONDS = 10;

interface VideoPlayerModalProps {
  target: PlayerTarget;
  resolvePlaybackSource?: (
    type: MediaType,
    id: string,
    signal?: AbortSignal,
    seriesId?: string,
  ) => Promise<PlaybackSourceResponse>;
  resolveSubtitles?: (
    params: {
      type: 'movie' | 'series';
      itemId?: string;
      id?: string;
      imdbId?: string;
      tmdbId?: string;
      season?: number;
      episode?: number;
      title?: string;
      originalTitle?: string;
      episodeTitle?: string;
      year?: string;
      language?: string;
    },
    signal?: AbortSignal,
  ) => Promise<SubtitlesSearchResponse>;
  resolveSeasonSubtitles?: (
    params: {
      itemId?: string;
      id?: string;
      imdbId?: string;
      tmdbId?: string;
      season: number;
      title?: string;
      originalTitle?: string;
      year?: string;
      language?: string;
    },
    signal?: AbortSignal,
  ) => Promise<SeasonSubtitlesResponse>;
  onClose: () => void;
  onProgress: (positionSeconds: number, durationSeconds: number, currentTarget: PlayerTarget) => void;
  onSelectEpisode?: (episode: EpisodeItem) => void;
  onSelectChannel?: (channel: MediaItem) => void;
  onConnectIptv?: () => void;
}

function formatTime(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '00:00';
  const secs = Math.floor(totalSeconds);
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function getSubtitleOffsetStorageKey(target: PlayerTarget): string {
  const rawKey =
    target.imdbId ||
    target.tmdbId ||
    (target.mediaType === 'series' ? target.seriesId || target.id : target.id) ||
    target.title;
  return `${SUBTITLE_OFFSET_STORAGE_PREFIX}${String(rawKey || 'default').trim().toLowerCase()}`;
}

function formatSyncOffsetLabel(offsetSec: number): string {
  const rounded = Math.round(offsetSec * 10) / 10;
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  const sign = normalized > 0 ? '+' : '';
  return `${sign}${normalized.toFixed(1).replace('.', ',')}s`;
}

function redactStreamUrlForLog(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl, window.location.origin);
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

function detectEffectiveFormat(
  src: string,
  hintedFormat: PlayerTarget['streamFormat'],
  mediaType: MediaType,
): StreamFormat {
  const cleanPath = src.split('?')[0].split('#')[0].trim().toLowerCase();

  // Signed same-origin proxy URLs don't carry file extensions in pathname; trust backend probed format
  if (cleanPath.endsWith('/api/iptv/stream') && hintedFormat) {
    return hintedFormat;
  }

  if (cleanPath.endsWith('.m3u8') || cleanPath.includes('.m3u8')) return 'hls';
  if (cleanPath.endsWith('.ts')) return 'ts';
  if (/\.(mp4|m4v|mov|webm)$/.test(cleanPath)) return 'mp4';
  if (cleanPath.endsWith('.mkv')) return 'mkv';
  if (/\.(avi|flv|wmv|mpg|mpeg|vob|divx)$/.test(cleanPath)) return 'unsupported';

  try {
    const parsed = new URL(src, window.location.origin);
    const out = (
      parsed.searchParams.get('output') ||
      parsed.searchParams.get('format') ||
      parsed.searchParams.get('type') ||
      ''
    ).toLowerCase();
    if (out === 'm3u8' || out === 'hls') return 'hls';
    if (out === 'ts' || out === 'mpegts') return 'ts';
  } catch {
    // Ignore URL parse error
  }

  if (hintedFormat) return hintedFormat;
  if (mediaType === 'live') return 'ts';
  return 'mp4';
}

function checkBrowserCanPlayFormat(
  video: HTMLVideoElement,
  format: StreamFormat,
  hasHlsBackup = false,
): {supported: boolean; reason?: string} {
  if (format === 'unsupported') {
    return {
      supported: false,
      reason:
        'Formato de vídeo incompatível com navegadores (AVI/FLV/WMV/MPEG). Utilize conteúdos em MP4, MKV (H.264/AAC) ou HLS (.m3u8).',
    };
  }
  if (format === 'ts') {
    if (mpegts.isSupported() || Boolean(video.canPlayType('video/mp2t')) || hasHlsBackup) {
      return {supported: true};
    }
    return {
      supported: false,
      reason:
        'Transmissão em fluxo MPEG-TS (.ts) não é suportada diretamente neste dispositivo. Utilize um navegador compatível ou canal em HLS (.m3u8).',
    };
  }
  if (format === 'mkv') {
    // Chrome/Android often returns "" for canPlayType('video/x-matroska') while playing H.264/AAC MKV natively
    return {supported: true};
  }
  if (format === 'hls') {
    if (Hls.isSupported() || video.canPlayType('application/vnd.apple.mpegurl')) {
      return {supported: true};
    }
    return {
      supported: false,
      reason: 'Reprodução HLS (.m3u8) não suportada neste navegador.',
    };
  }
  const canMp4 = video.canPlayType('video/mp4') || video.canPlayType('video/webm');
  if (!canMp4) {
    return {
      supported: false,
      reason: 'Reprodução MP4/WebM não suportada neste navegador.',
    };
  }
  return {supported: true};
}

async function diagnoseProxyError(
  src: string,
): Promise<{status?: number; message?: string; recoverable: boolean} | null> {
  if (!src.startsWith('/api/')) return null;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(src, {
      method: 'GET',
      credentials: 'same-origin',
      headers: {Range: 'bytes=0-0'},
      signal: controller.signal,
    });
    if (res.ok || res.status === 206) {
      await res.body?.cancel().catch(() => {});
      return {status: res.status, recoverable: false};
    }
    const json = (await res.json().catch(() => null)) as {error?: string} | null;
    const status = res.status;
    if (status === 401) {
      return {
        status,
        message: json?.error || 'Token de reprodução expirado (HTTP 401).',
        recoverable: true,
      };
    }
    if (status === 404 || status === 410) {
      return {
        status,
        message: json?.error || `Conteúdo não encontrado ou removido no servidor IPTV (HTTP ${status}).`,
        recoverable: false,
      };
    }
    if (status === 403) {
      return {
        status,
        message: json?.error || 'Acesso recusado pelo servidor IPTV ou proteção Cloudflare (HTTP 403).',
        recoverable: false,
      };
    }
    if (status === 429) {
      return {
        status,
        message: json?.error || 'Servidor IPTV temporariamente sobrecarregado (HTTP 429).',
        recoverable: true,
      };
    }
    return {
      status,
      message: json?.error || `O servidor IPTV respondeu com erro (HTTP ${status}).`,
      recoverable: status >= 500,
    };
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

function classifyResolveError(msg: string): {
  category: PlayerErrorCategory;
  recoverable: boolean;
} {
  const lower = msg.toLowerCase();
  if (/404|410|não encontrad|removid/.test(lower)) {
    return {category: 'provider_http', recoverable: false};
  }
  if (/401|403|credenciais|bloqueado|recusad|expirad/.test(lower)) {
    return {category: 'provider_http', recoverable: false};
  }
  if (/429|sobrecarregado/.test(lower)) {
    return {category: 'provider_http', recoverable: true};
  }
  if (/html|json inválid|vazia/.test(lower)) {
    return {category: 'provider_http', recoverable: false};
  }
  if (/tempo esgotado|timeout/.test(lower)) {
    return {category: 'timeout', recoverable: true};
  }
  return {category: 'network', recoverable: true};
}

export const VideoPlayerModal: React.FC<VideoPlayerModalProps> = ({
  target,
  resolvePlaybackSource,
  resolveSubtitles,
  resolveSeasonSubtitles,
  onClose,
  onProgress,
  onSelectEpisode,
  onSelectChannel,
  onConnectIptv,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const mpegtsRef = useRef<ReturnType<typeof mpegts.createPlayer> | null>(null);
  const resolveAbortRef = useRef<AbortController | null>(null);
  const lastSavedAtRef = useRef<number>(0);

  // Concurrency, retry & watchdog guards
  const playbackSessionIdRef = useRef<number>(0);
  const retryTimerRef = useRef<number | null>(null);
  const startupTimerRef = useRef<number | null>(null);
  const watchdogTimerRef = useRef<number | null>(null);
  const healthyTimerRef = useRef<number | null>(null);
  const autoRetryCountRef = useRef<number>(0);
  const inPlaceHlsRetriesRef = useRef<number>(0);
  const useBackupStreamRef = useRef<boolean>(false);
  const resolvedBackupRef = useRef<{url: string; format: StreamFormat} | null>(null);
  const initialResumeRef = useRef<number | undefined>(target.resumeAtSeconds);
  const resolvePlaybackRef = useRef(resolvePlaybackSource);
  resolvePlaybackRef.current = resolvePlaybackSource;
  const resolveSubtitlesRef = useRef(resolveSubtitles);
  resolveSubtitlesRef.current = resolveSubtitles;
  const resolveSeasonSubtitlesRef = useRef(resolveSeasonSubtitles);
  resolveSeasonSubtitlesRef.current = resolveSeasonSubtitles;
  const seasonSubsCacheRef = useRef<
    Map<
      string,
      {
        episodes: Record<string, SubtitleTrack[]>;
        mode: 'pack' | 'individual' | 'cached';
        prepared: Set<number>;
        skipped: Set<number>;
        total: number;
      }
    >
  >(new Map());
  const subtitleSearchCacheRef = useRef<
    Map<string, {tracks: SubtitleTrack[]; message: string | null; expiresAt: number}>
  >(new Map());
  const subtitleCuesCacheRef = useRef<
    Map<string, {track: SubtitleTrack; cues: ParsedWebVttCue[]}>
  >(new Map());
  const subtitleAttemptedDownloadErrorsRef = useRef<Map<string, string>>(new Map());
  const subtitleRateLimitUntilRef = useRef<number>(0);
  const subtitleSearchAbortRef = useRef<AbortController | null>(null);
  const subtitlePrefRef = useRef<SubtitlePreference>(loadSubtitlePreference());
  const bgPrepTimerRef = useRef<number | null>(null);
  const bgPrepAbortRef = useRef<AbortController | null>(null);
  const bgPrepActiveKeyRef = useRef<string | null>(null);
  const currentSeasonKeyRef = useRef<string | null>(null);
  const [seasonPreparedText, setSeasonPreparedText] = useState<string | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(!target.isDemo);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<PlayerErrorState | null>(null);
  const [sourceUnavailable, setSourceUnavailable] = useState(false);
  const [hasActiveSource, setHasActiveSource] = useState(Boolean(target.streamUrl));

  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [drawerMode, setDrawerMode] = useState<'none' | 'episodes' | 'channels'>('none');
  const [fitMode, setFitMode] = useState<VideoFitMode>(() => {
    try {
      const saved = window.localStorage.getItem(FIT_MODE_STORAGE_KEY);
      if (saved === 'contain' || saved === 'cover' || saved === 'fill') {
        return saved;
      }
    } catch {
      // Ignore storage failures
    }
    return 'contain';
  });
  const [showFitMenu, setShowFitMenu] = useState(false);
  const [showSubtitleMenu, setShowSubtitleMenu] = useState(false);
  const [subtitleTracks, setSubtitleTracks] = useState<SubtitleTrack[]>([]);
  const [activeSubtitleId, setActiveSubtitleId] = useState<string | null>(null);
  const [subtitleStatus, setSubtitleStatus] = useState<'idle' | 'loading' | 'ready' | 'empty'>('idle');
  const [subtitleMessage, setSubtitleMessage] = useState<string | null>(null);
  const [subtitleOffsetSec, setSubtitleOffsetSec] = useState<number>(0);
  const [loadedSubtitleCues, setLoadedSubtitleCues] = useState<ParsedWebVttCue[]>([]);
  const [loadedSubtitleTrackId, setLoadedSubtitleTrackId] = useState<string | null>(null);
  const [subtitleBlobUrl, setSubtitleBlobUrl] = useState<string | null>(null);
  const [subtitleCueCount, setSubtitleCueCount] = useState<number | null>(null);
  const [subtitleTrackLoading, setSubtitleTrackLoading] = useState(false);
  const [subtitleTrackError, setSubtitleTrackError] = useState<string | null>(null);
  const [subtitleAppearance, setSubtitleAppearance] = useState<SubtitleAppearance>(() =>
    loadSubtitleAppearance(),
  );
  const [activeCueTexts, setActiveCueTexts] = useState<string[]>([]);
  const lastCueKeyRef = useRef<string>('');
  const subtitleBlobUrlRef = useRef<string | null>(null);
  const subtitleTrackRef = useRef<HTMLTrackElement | null>(null);
  const [introSkipped, setIntroSkipped] = useState(false);
  const [attemptSeed, setAttemptSeed] = useState(0);

  const controlsTimerRef = useRef<number | null>(null);
  const targetIdentityKey = `${target.mediaType}:${target.id}:${target.episodeId || ''}:${target.streamUrl || ''}`;
  const subtitleIdentityKey = `${target.mediaType}:${target.id}:${target.seriesId || ''}:${target.imdbId || ''}:${target.tmdbId || ''}:${target.seasonNumber ?? ''}:${target.episodeNumber ?? ''}:${target.title}:${target.originalTitle || ''}:${target.subtitle || ''}:${target.year || ''}`;
  const subtitleOffsetStorageKey = useMemo(() => getSubtitleOffsetStorageKey(target), [target]);

  // Reset retry and resume tracking only when switching to a different movie/episode/channel
  useEffect(() => {
    initialResumeRef.current = target.resumeAtSeconds;
    autoRetryCountRef.current = 0;
    inPlaceHlsRetriesRef.current = 0;
    useBackupStreamRef.current = false;
    resolvedBackupRef.current =
      target.backupStreamUrl && target.backupStreamFormat
        ? {url: target.backupStreamUrl, format: target.backupStreamFormat}
        : null;
  }, [targetIdentityKey, target.resumeAtSeconds, target.backupStreamUrl, target.backupStreamFormat]);

  const nextEpisode = useMemo(() => {
    if (!target.episodesQueue || !target.episodeId) return null;
    const idx = target.episodesQueue.findIndex((e) => e.id === target.episodeId);
    if (idx >= 0 && idx + 1 < target.episodesQueue.length) {
      return target.episodesQueue[idx + 1];
    }
    return null;
  }, [target.episodesQueue, target.episodeId]);

  const scheduleHideControls = useCallback(() => {
    if (controlsTimerRef.current) {
      window.clearTimeout(controlsTimerRef.current);
    }
    setShowControls(true);
    controlsTimerRef.current = window.setTimeout(() => {
      if (drawerMode === 'none' && !showFitMenu && !showSubtitleMenu) {
        setShowControls(false);
      }
    }, 3500);
  }, [drawerMode, showFitMenu, showSubtitleMenu]);

  const flushProgress = useCallback(
    (force = false) => {
      const video = videoRef.current;
      if (!video || target.mediaType === 'live') return;
      const now = Date.now();
      if (!force && now - lastSavedAtRef.current < 8000) return;
      const pos = Math.floor(video.currentTime || 0);
      const dur = Math.floor(video.duration || 0);
      if (pos > 0) {
        lastSavedAtRef.current = now;
        onProgress(pos, dur, target);
      }
    },
    [onProgress, target],
  );

  // Full media, network & timer teardown helper so switching channels releases sockets immediately
  const teardownPlayback = useCallback(() => {
    if (resolveAbortRef.current) {
      resolveAbortRef.current.abort();
      resolveAbortRef.current = null;
    }
    if (retryTimerRef.current) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (startupTimerRef.current) {
      window.clearTimeout(startupTimerRef.current);
      startupTimerRef.current = null;
    }
    if (watchdogTimerRef.current) {
      window.clearInterval(watchdogTimerRef.current);
      watchdogTimerRef.current = null;
    }
    if (healthyTimerRef.current) {
      window.clearTimeout(healthyTimerRef.current);
      healthyTimerRef.current = null;
    }
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    if (mpegtsRef.current) {
      try {
        mpegtsRef.current.pause();
        mpegtsRef.current.unload();
        mpegtsRef.current.detachMediaElement();
        mpegtsRef.current.destroy();
      } catch {
        // Ignore teardown errors on already-disposed MSE instance
      }
      mpegtsRef.current = null;
    }
    const video = videoRef.current;
    if (video) {
      video.pause();
      video.removeAttribute('src');
      video.load();
    }
  }, []);

  // Initialize playback when item or attemptSeed changes
  useEffect(() => {
    const sessionId = ++playbackSessionIdRef.current;
    teardownPlayback();

    setErrorState(null);
    setStatusNotice(null);
    setSourceUnavailable(false);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setIntroSkipped(false);
    setShowFitMenu(false);
    setShowSubtitleMenu(false);

    if (target.isDemo && !target.streamUrl) {
      setHasActiveSource(false);
      setSourceUnavailable(true);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setHasActiveSource(true);

    let localCleanup: (() => void) | null = null;

    const scheduleHealthyCounterReset = () => {
      if (healthyTimerRef.current) {
        window.clearTimeout(healthyTimerRef.current);
      }
      healthyTimerRef.current = window.setTimeout(() => {
        if (playbackSessionIdRef.current !== sessionId) return;
        autoRetryCountRef.current = 0;
        inPlaceHlsRetriesRef.current = 0;
      }, HEALTHY_RESET_MS);
    };

    const handleFailure = (
      category: PlayerErrorCategory,
      message: string,
      recoverable: boolean,
      formatLabel: string,
      redactedUrl: string,
    ) => {
      if (playbackSessionIdRef.current !== sessionId) return;

      // Capture VOD playback position before reconnecting so user doesn't lose progress
      const activeVideo = videoRef.current;
      if (
        target.mediaType !== 'live' &&
        activeVideo &&
        Number.isFinite(activeVideo.currentTime) &&
        activeVideo.currentTime > 2
      ) {
        initialResumeRef.current = activeVideo.currentTime;
      }

      const maxRetries =
        target.mediaType === 'live' ? MAX_LIVE_AUTO_RETRIES : MAX_VOD_AUTO_RETRIES;
      const currentRetries = autoRetryCountRef.current;
      console.warn('[Cineva Player] Playback error', {
        errorType: category,
        format: formatLabel,
        attempt: currentRetries + 1,
        recoverable,
        url: redactedUrl,
      });

      const hasBackupAvailable =
        Boolean(resolvedBackupRef.current) && !useBackupStreamRef.current;

      if ((recoverable || hasBackupAvailable) && currentRetries < maxRetries) {
        const nextRetryNum = currentRetries + 1;
        autoRetryCountRef.current = nextRetryNum;
        if (hasBackupAvailable && (nextRetryNum >= 2 || !recoverable)) {
          useBackupStreamRef.current = true;
        }
        const delayMs = RETRY_DELAYS_MS[nextRetryNum - 1] || 4000;
        teardownPlayback();
        setIsLoading(true);
        setStatusNotice(
          `Reconectando transmissão (${nextRetryNum}/${maxRetries})...`,
        );

        retryTimerRef.current = window.setTimeout(() => {
          if (playbackSessionIdRef.current !== sessionId) return;
          setAttemptSeed((s) => s + 1);
        }, delayMs);
        return;
      }

      teardownPlayback();
      setIsLoading(false);
      setStatusNotice(null);
      setErrorState({category, message});
    };

    const startPlayback = async () => {
      let src = target.streamUrl?.trim() || '';
      let hintedFormat = target.streamFormat;
      let detectedCodecs = target.detectedCodecs;

      // Always resolve fresh & verified source from backend when resolver is available (probes format, HTTP errors & redirects)
      if (
        resolvePlaybackRef.current &&
        !target.isDemo &&
        !useBackupStreamRef.current
      ) {
        try {
          const controller = new AbortController();
          resolveAbortRef.current = controller;
          const resolvedId =
            target.mediaType === 'series' && target.episodeId ? target.episodeId : target.id;
          const seriesHint =
            target.mediaType === 'series' ? target.seriesId || target.id : undefined;
          const resolved = await resolvePlaybackRef.current(
            target.mediaType,
            resolvedId,
            controller.signal,
            seriesHint,
          );
          if (playbackSessionIdRef.current !== sessionId) return;
          src = resolved.streamUrl?.trim() || '';
          hintedFormat = resolved.streamFormat || hintedFormat;
          detectedCodecs = resolved.detectedCodecs || detectedCodecs;
          if (resolved.backupStreamUrl && resolved.backupStreamFormat) {
            resolvedBackupRef.current = {
              url: resolved.backupStreamUrl,
              format: resolved.backupStreamFormat,
            };
          }
        } catch (err) {
          if (playbackSessionIdRef.current !== sessionId) return;
          if (err instanceof DOMException && err.name === 'AbortError') return;
          const msg =
            err instanceof Error
              ? err.message
              : 'Falha ao obter endereço de reprodução do provedor.';
          const classified = classifyResolveError(msg);
          handleFailure(
            classified.category,
            msg,
            classified.recoverable,
            hintedFormat || 'unknown',
            '[unresolved]',
          );
          return;
        }
      }

      // Switch to backup stream (e.g., MPEG-TS backup for Xtream Live) if flagged
      if (useBackupStreamRef.current && resolvedBackupRef.current) {
        src = resolvedBackupRef.current.url;
        hintedFormat = resolvedBackupRef.current.format;
      }

      if (playbackSessionIdRef.current !== sessionId) return;

      if (!src) {
        setHasActiveSource(false);
        setSourceUnavailable(true);
        setIsLoading(false);
        return;
      }

      setHasActiveSource(true);

      let parsedUrl: URL;
      try {
        parsedUrl = new URL(src, window.location.origin);
        if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
          throw new Error('Protocolo não suportado.');
        }
        if (parsedUrl.pathname === '/' && !parsedUrl.search) {
          throw new Error('Endereço sem caminho de mídia.');
        }
      } catch {
        handleFailure(
          'invalid_url',
          'O provedor retornou uma URL de reprodução inválida ou incompleta.',
          false,
          hintedFormat || 'unknown',
          '[invalid-url]',
        );
        return;
      }

      const video = videoRef.current;
      if (!video) return;

      let format = detectEffectiveFormat(src, hintedFormat, target.mediaType);
      const redactedUrl = redactStreamUrlForLog(src);
      const attemptNumber = autoRetryCountRef.current + 1;

      console.info('[Cineva Player] Initializing', {
        mediaType: target.mediaType,
        id: target.episodeId || target.id,
        format,
        attempt: attemptNumber,
        url: redactedUrl,
      });

      const hasHlsBackup = resolvedBackupRef.current?.format === 'hls';
      const compat = checkBrowserCanPlayFormat(video, format, hasHlsBackup);
      if (!compat.supported) {
        handleFailure(
          'format',
          compat.reason || 'Formato de vídeo não suportado pelo navegador.',
          false,
          format,
          redactedUrl,
        );
        return;
      }

      // If browser doesn't support MSE for TS but HLS backup exists, switch cleanly to HLS
      if (format === 'ts' && !mpegts.isSupported() && !video.canPlayType('video/mp2t') && hasHlsBackup && resolvedBackupRef.current) {
        src = resolvedBackupRef.current.url;
        format = 'hls';
      }

      const isMixedContent =
        window.location.protocol === 'https:' && parsedUrl.protocol === 'http:';

      const applyResume = () => {
        const resumePos = initialResumeRef.current;
        if (
          target.mediaType !== 'live' &&
          resumePos &&
          resumePos > 2 &&
          Number.isFinite(video.duration) &&
          video.duration > resumePos + 2
        ) {
          video.currentTime = resumePos;
        }
      };

      const clearStartupTimer = () => {
        if (startupTimerRef.current) {
          window.clearTimeout(startupTimerRef.current);
          startupTimerRef.current = null;
        }
      };

      // Guard against indefinite hung connections during initialization
      startupTimerRef.current = window.setTimeout(() => {
        if (playbackSessionIdRef.current !== sessionId) return;
        handleFailure(
          'timeout',
          'Tempo esgotado ao carregar o vídeo do provedor IPTV. O servidor demorou para responder.',
          true,
          format,
          redactedUrl,
        );
      }, STARTUP_TIMEOUT_MS);

      // Freeze / stall watchdog during active playback
      let lastObservedTime = -1;
      let lastAdvancedAt = Date.now();
      watchdogTimerRef.current = window.setInterval(() => {
        if (playbackSessionIdRef.current !== sessionId) return;
        if (video.paused || video.ended) {
          lastAdvancedAt = Date.now();
          return;
        }
        const nowTime = video.currentTime;
        if (Math.abs(nowTime - lastObservedTime) > 0.05) {
          lastObservedTime = nowTime;
          lastAdvancedAt = Date.now();
          return;
        }
        const stalledMs = Date.now() - lastAdvancedAt;
        if (stalledMs > STALL_WATCHDOG_MS && nowTime > 0) {
          lastAdvancedAt = Date.now();
          if (hlsRef.current && inPlaceHlsRetriesRef.current < 2) {
            inPlaceHlsRetriesRef.current += 1;
            setStatusNotice('Estabilizando transmissão...');
            hlsRef.current.startLoad();
            video.play().catch(() => {});
            return;
          }
          handleFailure(
            'network',
            'Transmissão interrompida por instabilidade na rede.',
            true,
            format,
            redactedUrl,
          );
        }
      }, 2500);

      // --- Engine 1: HLS.js (.m3u8) ---
      const useHlsJs = format === 'hls' && Hls.isSupported() && !isMixedContent;
      if (useHlsJs) {
        let mediaRecoveryStage = 0;
        const hls = new Hls({
          enableWorker: true,
          // Standard IPTV segments stall under LL-HLS tight targets; standard buffer keeps streams smooth
          lowLatencyMode: false,
          startLevel: -1,
          maxBufferLength: target.mediaType === 'live' ? 30 : 45,
          maxMaxBufferLength: target.mediaType === 'live' ? 60 : 90,
          maxBufferSize: 60 * 1000 * 1000,
          maxBufferHole: 1.5,
          nudgeOffset: 0.2,
          nudgeMaxRetry: 8,
          liveSyncDurationCount: 3,
          liveMaxLatencyDurationCount: 12,
          backBufferLength: 30,
          manifestLoadingTimeOut: 15000,
          manifestLoadingMaxRetry: 4,
          manifestLoadingRetryDelay: 1000,
          levelLoadingTimeOut: 15000,
          levelLoadingMaxRetry: 4,
          levelLoadingRetryDelay: 1000,
          fragLoadingTimeOut: 20000,
          fragLoadingMaxRetry: 6,
          fragLoadingRetryDelay: 1000,
        });
        hlsRef.current = hls;

        const onPlayingHealthy = () => {
          if (playbackSessionIdRef.current !== sessionId) return;
          clearStartupTimer();
          setIsLoading(false);
          setStatusNotice(null);
          scheduleHealthyCounterReset();
        };

        const onVideoError = () => {
          if (playbackSessionIdRef.current !== sessionId) return;
          clearStartupTimer();
          const mediaErr = video.error;
          if (
            mediaErr?.code === MediaError.MEDIA_ERR_DECODE ||
            mediaErr?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED
          ) {
            handleFailure(
              'format',
              'O navegador não conseguiu decodificar este stream HLS (codec de vídeo/áudio incompatível).',
              false,
              format,
              redactedUrl,
            );
          } else {
            handleFailure(
              'network',
              'Falha de rede durante a reprodução do fluxo HLS.',
              true,
              format,
              redactedUrl,
            );
          }
        };

        video.addEventListener('playing', onPlayingHealthy);
        video.addEventListener('error', onVideoError);
        localCleanup = () => {
          video.removeEventListener('playing', onPlayingHealthy);
          video.removeEventListener('error', onVideoError);
        };

        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (playbackSessionIdRef.current !== sessionId) return;
          clearStartupTimer();
          setIsLoading(false);
          setStatusNotice(null);
          applyResume();
          video.play().catch((playErr) => {
            if (playbackSessionIdRef.current !== sessionId) return;
            if (playErr instanceof Error && playErr.name === 'NotAllowedError') {
              setIsPlaying(false);
            }
          });
        });

        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (playbackSessionIdRef.current !== sessionId || !data.fatal) return;
          clearStartupTimer();
          const httpCode = data.response?.code;

          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            if (httpCode === 404 || httpCode === 410) {
              handleFailure(
                'provider_http',
                `O servidor IPTV não encontrou o fluxo de vídeo (HTTP ${httpCode}).`,
                false,
                format,
                redactedUrl,
              );
              return;
            }
            if (httpCode === 401 || httpCode === 403) {
              handleFailure(
                'network',
                `Sessão de reprodução expirada ou acesso recusado (HTTP ${httpCode}).`,
                true,
                format,
                redactedUrl,
              );
              return;
            }
            // Attempt in-place HLS reload before full player teardown
            if (inPlaceHlsRetriesRef.current < 2) {
              inPlaceHlsRetriesRef.current += 1;
              setStatusNotice('Reconectando transmissão...');
              window.setTimeout(() => {
                if (playbackSessionIdRef.current === sessionId && hlsRef.current === hls) {
                  hls.startLoad();
                }
              }, 800 * inPlaceHlsRetriesRef.current);
              return;
            }
            handleFailure(
              'network',
              `Erro de rede ao carregar o stream HLS${httpCode ? ` (HTTP ${httpCode})` : ''}.`,
              true,
              format,
              redactedUrl,
            );
            return;
          }

          if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            if (mediaRecoveryStage === 0) {
              mediaRecoveryStage = 1;
              hls.recoverMediaError();
              return;
            }
            if (mediaRecoveryStage === 1) {
              mediaRecoveryStage = 2;
              hls.swapAudioCodec();
              hls.recoverMediaError();
              return;
            }
            handleFailure(
              'format',
              'Erro de decodificação de mídia no stream HLS. O codec pode ser incompatível com o navegador.',
              false,
              format,
              redactedUrl,
            );
            return;
          }

          handleFailure(
            'network',
            'Falha ao manter o fluxo HLS em execução.',
            true,
            format,
            redactedUrl,
          );
        });

        hls.loadSource(src);
        hls.attachMedia(video);
        return;
      }

      // --- Engine 2: mpegts.js (Raw MPEG-TS / Live IPTV HTTP-TS) ---
      const useMpegTs = format === 'ts' && mpegts.isSupported() && !isMixedContent;
      if (useMpegTs) {
        const tsPlayer = mpegts.createPlayer(
          {
            type: 'mpegts',
            isLive: target.mediaType === 'live',
            cors: false,
            url: src,
          },
          {
            enableWorker: true,
            enableStashBuffer: true,
            stashInitialSize: 384,
            isLive: target.mediaType === 'live',
            liveBufferLatencyChasing: target.mediaType === 'live',
            liveBufferLatencyMaxLatency: 5.0,
            liveBufferLatencyMinRemain: 1.2,
            autoCleanupSourceBuffer: true,
            autoCleanupMaxBackwardDuration: 30,
            autoCleanupMinBackwardDuration: 15,
            lazyLoad: false,
            deferLoadAfterSourceOpen: false,
            fixAudioTimestampGap: true,
          },
        );
        mpegtsRef.current = tsPlayer;

        const onPlayingHealthy = () => {
          if (playbackSessionIdRef.current !== sessionId) return;
          clearStartupTimer();
          setIsLoading(false);
          setStatusNotice(null);
          scheduleHealthyCounterReset();
        };

        const onCanPlay = () => {
          if (playbackSessionIdRef.current !== sessionId) return;
          clearStartupTimer();
          setIsLoading(false);
          setStatusNotice(null);
          video.play().catch((playErr) => {
            if (playbackSessionIdRef.current !== sessionId) return;
            if (playErr instanceof Error && playErr.name === 'NotAllowedError') {
              setIsPlaying(false);
            }
          });
        };

        const onVideoError = () => {
          if (playbackSessionIdRef.current !== sessionId) return;
          clearStartupTimer();
          const code = video.error?.code;
          if (
            code === MediaError.MEDIA_ERR_DECODE ||
            code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED
          ) {
            handleFailure(
              'format',
              'Codec MPEG-TS incompatível com o navegador (ex.: HEVC/AC3 sem suporte no dispositivo).',
              false,
              format,
              redactedUrl,
            );
            return;
          }
          handleFailure(
            'network',
            'Queda na transmissão MPEG-TS. Reconectando...',
            true,
            format,
            redactedUrl,
          );
        };

        video.addEventListener('playing', onPlayingHealthy);
        video.addEventListener('canplay', onCanPlay);
        video.addEventListener('error', onVideoError);
        localCleanup = () => {
          video.removeEventListener('playing', onPlayingHealthy);
          video.removeEventListener('canplay', onCanPlay);
          video.removeEventListener('error', onVideoError);
        };

        tsPlayer.on(mpegts.Events.ERROR, (errorType, errorDetail) => {
          if (playbackSessionIdRef.current !== sessionId) return;
          clearStartupTimer();
          if (
            errorType === mpegts.ErrorTypes.MEDIA_ERROR &&
            errorDetail === mpegts.ErrorDetails.MEDIA_CODEC_UNSUPPORTED
          ) {
            handleFailure(
              'format',
              'O codec de vídeo/áudio deste canal MPEG-TS não é suportado pelo navegador.',
              false,
              format,
              redactedUrl,
            );
            return;
          }
          handleFailure(
            'network',
            'Instabilidade na transmissão ao vivo MPEG-TS.',
            true,
            format,
            redactedUrl,
          );
        });

        // A live MPEG-TS stream shouldn't normally reach EOF; treat EOF as an upstream drop and reconnect
        tsPlayer.on(mpegts.Events.LOADING_COMPLETE, () => {
          if (playbackSessionIdRef.current !== sessionId) return;
          if (target.mediaType === 'live') {
            handleFailure(
              'network',
              'O provedor encerrou a conexão do canal. Reconectando...',
              true,
              format,
              redactedUrl,
            );
          }
        });

        tsPlayer.attachMediaElement(video);
        tsPlayer.load();
        const maybePlay = tsPlayer.play();
        if (maybePlay && typeof maybePlay.catch === 'function') {
          maybePlay.catch(() => {});
        }
        return;
      }

      // --- Engine 3: Native HTML5 playback (MP4, Safari native HLS, or browser-supported MKV) ---
      if (isMixedContent) {
        clearStartupTimer();
        handleFailure(
          'mixed_content',
          'Este fluxo usa HTTP direto sem proteção HTTPS.',
          true,
          format,
          redactedUrl,
        );
        return;
      }

      const onLoadedMetadata = () => {
        if (playbackSessionIdRef.current !== sessionId) return;
        clearStartupTimer();
        setDuration(Number.isFinite(video.duration) ? video.duration : 0);
        setIsLoading(false);
        setStatusNotice(null);
        applyResume();
        video.play().catch((playErr) => {
          if (playbackSessionIdRef.current !== sessionId) return;
          if (playErr instanceof Error && playErr.name === 'NotAllowedError') {
            setIsPlaying(false);
          }
        });
      };

      const onCanPlay = () => {
        if (playbackSessionIdRef.current !== sessionId) return;
        clearStartupTimer();
        setIsLoading(false);
        setStatusNotice(null);
      };

      const onPlayingHealthy = () => {
        if (playbackSessionIdRef.current !== sessionId) return;
        clearStartupTimer();
        setIsLoading(false);
        setStatusNotice(null);
        scheduleHealthyCounterReset();
      };

      const onNativeError = async () => {
        if (playbackSessionIdRef.current !== sessionId) return;
        clearStartupTimer();
        const code = video.error?.code;

        if (code === MediaError.MEDIA_ERR_NETWORK) {
          handleFailure(
            'network',
            'Falha de rede ao carregar o vídeo do provedor IPTV.',
            true,
            format,
            redactedUrl,
          );
          return;
        }

        if (
          code === MediaError.MEDIA_ERR_DECODE ||
          code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED
        ) {
          // Inspect proxy HTTP status first so HTTP 404/403/401/429/502 isn't misreported as codec incompatibility
          const diag = await diagnoseProxyError(src);
          if (playbackSessionIdRef.current !== sessionId) return;

          if (diag && diag.status && diag.status >= 400) {
            handleFailure(
              diag.status === 401 ? 'network' : 'provider_http',
              diag.message || `O servidor IPTV retornou HTTP ${diag.status}.`,
              diag.recoverable,
              format,
              redactedUrl,
            );
            return;
          }

          if (!src.startsWith('/api/')) {
            // Direct HTTPS CDN fallback (Cloudflare WAF bypass) failed in browser
            handleFailure(
              'provider_http',
              'Não foi possível carregar o vídeo pela CDN do provedor (bloqueio HTTP 403/Cloudflare, link expirado ou codec incompatível no navegador).',
              autoRetryCountRef.current === 0 && Boolean(resolvePlaybackRef.current),
              format,
              redactedUrl,
            );
            return;
          }

          let formatHint: string;
          if (detectedCodecs?.video === 'hevc') {
            formatHint =
              'Este vídeo utiliza codec HEVC (H.265), que não é suportado pelo decodificador deste navegador.';
          } else if (detectedCodecs?.audio === 'ac3' || detectedCodecs?.audio === 'eac3') {
            formatHint =
              'Este vídeo utiliza áudio Dolby AC3/E-AC3, incompatível com reprodução nativa em navegadores.';
          } else if (format === 'mkv') {
            formatHint =
              'Arquivo MKV com codec de vídeo ou áudio (como HEVC/H.265 ou AC3) incompatível com este navegador.';
          } else {
            formatHint =
              'Codec de vídeo ou áudio incompatível com este navegador (ex.: HEVC/H.265 ou AC3).';
          }
          handleFailure('format', formatHint, target.mediaType === 'live', format, redactedUrl);
          return;
        }

        handleFailure(
          'network',
          'Erro inesperado ao manter a reprodução do vídeo.',
          true,
          format,
          redactedUrl,
        );
      };

      video.addEventListener('loadedmetadata', onLoadedMetadata);
      video.addEventListener('canplay', onCanPlay);
      video.addEventListener('playing', onPlayingHealthy);
      video.addEventListener('error', onNativeError);
      localCleanup = () => {
        video.removeEventListener('loadedmetadata', onLoadedMetadata);
        video.removeEventListener('canplay', onCanPlay);
        video.removeEventListener('playing', onPlayingHealthy);
        video.removeEventListener('error', onNativeError);
      };

      video.src = src;
      video.load();
    };

    void startPlayback();

    return () => {
      playbackSessionIdRef.current += 1;
      localCleanup?.();
      teardownPlayback();
    };
  }, [targetIdentityKey, target.isDemo, target.mediaType, target.id, target.episodeId, target.streamFormat, target.streamUrl, attemptSeed, teardownPlayback]);

  // Save final position on unmount or target switch
  useEffect(() => {
    return () => {
      flushProgress(true);
      if (controlsTimerRef.current) {
        window.clearTimeout(controlsTimerRef.current);
      }
    };
  }, [flushProgress]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Keyboard shortcuts (Escape, Space, F, M)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showFitMenu) setShowFitMenu(false);
        else if (drawerMode !== 'none') setDrawerMode('none');
        else onClose();
      } else if (e.key === ' ' && hasActiveSource) {
        e.preventDefault();
        togglePlay();
      } else if ((e.key === 'f' || e.key === 'F') && hasActiveSource) {
        toggleFullscreen();
      } else if ((e.key === 'm' || e.key === 'M') && hasActiveSource) {
        toggleMute();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      video.play().catch(() => {});
    } else {
      video.pause();
      flushProgress(true);
    }
    scheduleHideControls();
  };

  const toggleMute = () => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setIsMuted(video.muted);
    scheduleHideControls();
  };

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = Number(e.target.value);
    const video = videoRef.current;
    if (!video) return;
    video.volume = val;
    video.muted = val === 0;
    setVolume(val);
    setIsMuted(val === 0);
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = Number(e.target.value);
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = val;
    setCurrentTime(val);
    scheduleHideControls();
  };

  const toggleFullscreen = async () => {
    const container = containerRef.current;
    const video = videoRef.current as (HTMLVideoElement & {webkitEnterFullscreen?: () => void}) | null;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (container?.requestFullscreen) {
        await container.requestFullscreen();
      } else if (video?.webkitEnterFullscreen) {
        video.webkitEnterFullscreen();
      }
    } catch {
      // Ignore fullscreen denial
    }
  };

  const handleSelectFitMode = (mode: VideoFitMode) => {
    setFitMode(mode);
    setShowFitMenu(false);
    try {
      window.localStorage.setItem(FIT_MODE_STORAGE_KEY, mode);
    } catch {
      // Ignore storage errors
    }
    scheduleHideControls();
  };

  const handleSkipIntro = () => {
    const video = videoRef.current;
    if (!video || target.mediaType === 'live') return;
    const maxTarget =
      Number.isFinite(video.duration) && video.duration > 2
        ? video.duration - 2
        : Number.MAX_SAFE_INTEGER;
    const nextPos = Math.min(video.currentTime + INTRO_SKIP_SECONDS, maxTarget);
    video.currentTime = nextPos;
    setCurrentTime(nextPos);
    setIntroSkipped(true);
    flushProgress(true);
    scheduleHideControls();
  };

  const handleJumpSeconds = (direction: -1 | 1) => {
    const video = videoRef.current;
    if (!video) return;
    const delta = direction * SEEK_STEP_SECONDS;

    if (target.mediaType === 'live') {
      if (video.seekable && video.seekable.length > 0) {
        const minSeek = video.seekable.start(0);
        const maxSeek = video.seekable.end(video.seekable.length - 1);
        const nextPos = Math.min(Math.max(video.currentTime + delta, minSeek), maxSeek);
        video.currentTime = nextPos;
        setCurrentTime(nextPos);
      }
      scheduleHideControls();
      return;
    }

    const maxTarget =
      Number.isFinite(video.duration) && video.duration > 2
        ? video.duration - 2
        : Number.MAX_SAFE_INTEGER;
    const nextPos = Math.min(Math.max(0, video.currentTime + delta), maxTarget);
    video.currentTime = nextPos;
    setCurrentTime(nextPos);
    flushProgress(true);
    scheduleHideControls();
  };

  const handleManualRetry = () => {
    teardownPlayback();
    autoRetryCountRef.current = 0;
    setErrorState(null);
    setStatusNotice(null);
    setIsLoading(true);
    setAttemptSeed((s) => s + 1);
  };

  const handleClose = () => {
    teardownPlayback();
    flushProgress(true);
    onClose();
  };

  const videoFitClass =
    fitMode === 'cover'
      ? 'object-cover'
      : fitMode === 'fill'
        ? 'object-fill'
        : 'object-contain';

  const canSkipIntro =
    target.mediaType !== 'live' &&
    hasActiveSource &&
    !sourceUnavailable &&
    !errorState &&
    !introSkipped &&
    currentTime < INTRO_WINDOW_MAX_SECONDS &&
    (duration === 0 || currentTime + 15 < duration);

  const currentFitLabel =
    FIT_MODE_OPTIONS.find((opt) => opt.value === fitMode)?.shortLabel || 'Ajustar';

  // Restore saved subtitle sync offset per title
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(subtitleOffsetStorageKey);
      const parsed = saved !== null ? Number(saved) : 0;
      if (Number.isFinite(parsed) && Math.abs(parsed) <= 60) {
        setSubtitleOffsetSec(Math.round(parsed * 10) / 10);
        return;
      }
    } catch {
      // Ignore storage errors
    }
    setSubtitleOffsetSec(0);
  }, [subtitleOffsetStorageKey]);

  const stopBackgroundPrep = useCallback(() => {
    if (bgPrepTimerRef.current !== null) {
      window.clearTimeout(bgPrepTimerRef.current);
      bgPrepTimerRef.current = null;
    }
    if (bgPrepAbortRef.current) {
      bgPrepAbortRef.current.abort();
      bgPrepAbortRef.current = null;
    }
    bgPrepActiveKeyRef.current = null;
  }, []);

  const updateSeasonStatusText = useCallback((seasonKey: string | null) => {
    if (!seasonKey) {
      setSeasonPreparedText(null);
      return;
    }
    const entry = seasonSubsCacheRef.current.get(seasonKey);
    if (!entry || entry.total <= 0) {
      setSeasonPreparedText(null);
      return;
    }
    const preparedCount = Math.min(entry.prepared.size, entry.total);
    setSeasonPreparedText(
      `temporada preparada: ${preparedCount} de ${entry.total} ${entry.total === 1 ? 'episódio' : 'episódios'}`,
    );
  }, []);

  const parseClientRetryAfterMs = (rawHeader: string | null): number => {
    const fallbackMs = 5 * 60 * 1000;
    if (!rawHeader) return fallbackMs;
    const trimmed = rawHeader.trim();
    if (/^\d+$/.test(trimmed)) {
      const secs = Number(trimmed);
      if (Number.isFinite(secs) && secs > 0) {
        return Math.min(Math.max(secs, 1), 86400) * 1000;
      }
      return fallbackMs;
    }
    const parsedDate = Date.parse(trimmed);
    if (Number.isFinite(parsedDate) && parsedDate > Date.now()) {
      return Math.min(parsedDate - Date.now(), 86400 * 1000);
    }
    return fallbackMs;
  };

  const scheduleBackgroundSeasonPrep = useCallback(
    (seasonKey: string, afterEpisode?: number) => {
      if (subtitlePrefRef.current !== 'pt-BR') return;
      const entry = seasonSubsCacheRef.current.get(seasonKey);
      if (!entry || entry.mode === 'pack') return;
      if (currentSeasonKeyRef.current !== seasonKey) return;

      const allEpNums = Object.keys(entry.episodes)
        .map((k) => Number(k))
        .filter((n) => Number.isFinite(n) && n > 0)
        .sort((a, b) => a - b);

      const ordered =
        afterEpisode && afterEpisode > 0
          ? [
              ...allEpNums.filter((n) => n > afterEpisode),
              ...allEpNums.filter((n) => n <= afterEpisode),
            ]
          : allEpNums;

      const nextEp = ordered.find((n) => !entry.prepared.has(n) && !entry.skipped.has(n));
      if (!nextEp) return;

      if (bgPrepTimerRef.current !== null || bgPrepActiveKeyRef.current === seasonKey) {
        return;
      }

      const now = Date.now();
      const cooldownWaitMs =
        subtitleRateLimitUntilRef.current > now
          ? subtitleRateLimitUntilRef.current - now + 1000
          : 2200;

      bgPrepTimerRef.current = window.setTimeout(async () => {
        bgPrepTimerRef.current = null;
        if (subtitlePrefRef.current !== 'pt-BR') return;
        if (currentSeasonKeyRef.current !== seasonKey) return;
        const latestEntry = seasonSubsCacheRef.current.get(seasonKey);
        if (!latestEntry || latestEntry.prepared.has(nextEp) || latestEntry.skipped.has(nextEp)) {
          return;
        }
        const tracks = latestEntry.episodes[String(nextEp)];
        if (!tracks || tracks.length === 0) {
          latestEntry.skipped.add(nextEp);
          scheduleBackgroundSeasonPrep(seasonKey, nextEp);
          return;
        }

        const controller = new AbortController();
        bgPrepAbortRef.current = controller;
        bgPrepActiveKeyRef.current = seasonKey;
        try {
          const res = await fetch(tracks[0].url, {
            method: 'GET',
            credentials: 'same-origin',
            signal: controller.signal,
          });
          if (controller.signal.aborted) return;

          if (res.status === 429) {
            const retryMs = parseClientRetryAfterMs(res.headers.get('retry-after'));
            subtitleRateLimitUntilRef.current = Date.now() + retryMs;
            // Stop queue immediately on HTTP 429 and schedule one gentle resume after Retry-After
            if (currentSeasonKeyRef.current === seasonKey) {
              bgPrepActiveKeyRef.current = null;
              bgPrepAbortRef.current = null;
              scheduleBackgroundSeasonPrep(seasonKey, afterEpisode);
            }
            return;
          }

          const rawText = await res.text();
          if (controller.signal.aborted) return;
          const cues = res.ok ? parseWebVttCues(rawText) : [];
          if (cues.length > 0) {
            latestEntry.prepared.add(nextEp);
            updateSeasonStatusText(seasonKey);
          } else {
            latestEntry.skipped.add(nextEp);
          }
        } catch (err) {
          if (controller.signal.aborted) return;
          if (err instanceof DOMException && err.name === 'AbortError') return;
          latestEntry.skipped.add(nextEp);
        } finally {
          if (bgPrepAbortRef.current === controller) {
            bgPrepAbortRef.current = null;
          }
          if (bgPrepActiveKeyRef.current === seasonKey) {
            bgPrepActiveKeyRef.current = null;
          }
        }

        if (subtitlePrefRef.current === 'pt-BR' && currentSeasonKeyRef.current === seasonKey) {
          scheduleBackgroundSeasonPrep(seasonKey, nextEp);
        }
      }, cooldownWaitMs);
    },
    [updateSeasonStatusText],
  );

  // Stop background queue cleanly when player closes
  useEffect(() => {
    return () => {
      stopBackgroundPrep();
    };
  }, [stopBackgroundPrep]);

  const activeSubtitleTrack = useMemo(() => {
    if (!activeSubtitleId) return null;
    return subtitleTracks.find((t) => t.id === activeSubtitleId) || null;
  }, [subtitleTracks, activeSubtitleId]);

  const getCurrentSeasonMeta = useCallback(() => {
    const mediaType: 'movie' | 'series' = target.mediaType === 'series' ? 'series' : 'movie';
    const itemId = mediaType === 'series' ? target.seriesId || target.id : target.id;
    const externalId = target.imdbId || target.tmdbId;
    const effectiveEp =
      mediaType === 'series'
        ? resolveEffectiveSeasonEpisode({
            seasonNumber: target.seasonNumber,
            episodeNumber: target.episodeNumber,
            texts: [target.subtitle, target.title],
          })
        : {};
    const seasonKey =
      mediaType === 'series' && effectiveEp.season !== undefined
        ? `${externalId || itemId || target.title}:s${effectiveEp.season}`
        : null;
    const queueCountForSeason =
      mediaType === 'series' && effectiveEp.season !== undefined && target.episodesQueue
        ? target.episodesQueue.filter((e) => e.seasonNumber === effectiveEp.season).length
        : 0;
    return {mediaType, itemId, externalId, effectiveEp, seasonKey, queueCountForSeason};
  }, [
    target.mediaType,
    target.seriesId,
    target.id,
    target.imdbId,
    target.tmdbId,
    target.seasonNumber,
    target.episodeNumber,
    target.subtitle,
    target.title,
    target.episodesQueue,
  ]);

  // Clear previous episode cues immediately on switch so old captions never flash on a new episode
  useEffect(() => {
    if (subtitleSearchAbortRef.current) {
      subtitleSearchAbortRef.current.abort();
      subtitleSearchAbortRef.current = null;
    }

    const {seasonKey} = getCurrentSeasonMeta();
    if (currentSeasonKeyRef.current && currentSeasonKeyRef.current !== seasonKey) {
      stopBackgroundPrep();
    }
    currentSeasonKeyRef.current = seasonKey;

    setSubtitleTracks([]);
    setActiveSubtitleId(null);
    setSubtitleMessage(null);
    setLoadedSubtitleCues([]);
    setLoadedSubtitleTrackId(null);
    setSubtitleCueCount(null);
    setSubtitleTrackError(null);
    setSubtitleTrackLoading(false);
    setActiveCueTexts([]);
    lastCueKeyRef.current = '';
    setShowSubtitleMenu(false);

    if (seasonKey && seasonSubsCacheRef.current.has(seasonKey)) {
      updateSeasonStatusText(seasonKey);
    } else {
      setSeasonPreparedText(null);
    }

    if (target.mediaType === 'live' || target.isDemo || !resolveSubtitlesRef.current) {
      setSubtitleStatus('empty');
      setSubtitleMessage(
        target.isDemo ? 'Indisponível no modo demonstração' : 'Sem legenda em português',
      );
      return;
    }

    setSubtitleStatus('idle');

    return () => {
      if (subtitleSearchAbortRef.current) {
        subtitleSearchAbortRef.current.abort();
        subtitleSearchAbortRef.current = null;
      }
    };
  }, [
    subtitleIdentityKey,
    target.mediaType,
    target.isDemo,
    getCurrentSeasonMeta,
    stopBackgroundPrep,
    updateSeasonStatusText,
  ]);

  // Fetch the selected WebVTT track strictly once per episode, stopping immediately on HTTP 429
  useEffect(() => {
    if (!activeSubtitleTrack) {
      setLoadedSubtitleCues([]);
      setLoadedSubtitleTrackId(null);
      setSubtitleCueCount(null);
      setSubtitleTrackError(null);
      setSubtitleTrackLoading(false);
      setActiveCueTexts([]);
      lastCueKeyRef.current = '';
      return;
    }

    // Reuse already-loaded cues in-session without any network call
    const cachedEntry = subtitleCuesCacheRef.current.get(subtitleIdentityKey);
    if (cachedEntry && cachedEntry.cues.length > 0 && cachedEntry.track.id === activeSubtitleTrack.id) {
      setLoadedSubtitleCues(cachedEntry.cues);
      setLoadedSubtitleTrackId(cachedEntry.track.id);
      setSubtitleCueCount(cachedEntry.cues.length);
      setSubtitleTrackError(null);
      setSubtitleTrackLoading(false);
      const {seasonKey, effectiveEp} = getCurrentSeasonMeta();
      if (seasonKey && effectiveEp.episode) {
        const sEntry = seasonSubsCacheRef.current.get(seasonKey);
        if (sEntry) {
          sEntry.prepared.add(effectiveEp.episode);
          updateSeasonStatusText(seasonKey);
          scheduleBackgroundSeasonPrep(seasonKey, effectiveEp.episode);
        }
      }
      return;
    }

    // Respect active SubDL download cooldown without sending another request
    if (subtitleRateLimitUntilRef.current > Date.now()) {
      setSubtitleTrackLoading(false);
      setSubtitleCueCount(0);
      setLoadedSubtitleCues([]);
      setLoadedSubtitleTrackId(activeSubtitleTrack.id);
      setSubtitleTrackError('limite de download do SubDL, tente mais tarde');
      return;
    }

    // Enforce at most one download attempt per episode
    const prevAttemptError = subtitleAttemptedDownloadErrorsRef.current.get(subtitleIdentityKey);
    if (prevAttemptError !== undefined) {
      setSubtitleTrackLoading(false);
      if (prevAttemptError) {
        setSubtitleCueCount(0);
        setLoadedSubtitleCues([]);
        setLoadedSubtitleTrackId(activeSubtitleTrack.id);
        setSubtitleTrackError(prevAttemptError);
      }
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    subtitleAttemptedDownloadErrorsRef.current.set(subtitleIdentityKey, '');
    setSubtitleTrackLoading(true);
    setSubtitleTrackError(null);
    setSubtitleCueCount(null);
    setLoadedSubtitleCues([]);
    setLoadedSubtitleTrackId(null);

    const fetchTrackText = async () => {
      try {
        const res = await fetch(activeSubtitleTrack.url, {
          method: 'GET',
          credentials: 'same-origin',
          signal: controller.signal,
        });
        const rawText = await res.text();
        if (cancelled) return;

        if (res.status === 429) {
          const cooldownMs = parseClientRetryAfterMs(res.headers.get('retry-after'));
          subtitleRateLimitUntilRef.current = Date.now() + cooldownMs;
          subtitleAttemptedDownloadErrorsRef.current.delete(subtitleIdentityKey);
          stopBackgroundPrep();
          setSubtitleCueCount(0);
          setSubtitleTrackError('limite de download do SubDL, tente mais tarde');
          setLoadedSubtitleCues([]);
          setLoadedSubtitleTrackId(activeSubtitleTrack.id);
          return;
        }

        const cues = parseWebVttCues(rawText);
        if (!res.ok || cues.length === 0) {
          const serverDiag = (res.headers.get('x-cineva-subtitle-error') || '').trim();
          const diagMessage =
            serverDiag ||
            (!res.ok
              ? `busca ok, download falhou (HTTP ${res.status})`
              : 'arquivo vazio');

          subtitleAttemptedDownloadErrorsRef.current.set(subtitleIdentityKey, diagMessage);
          setSubtitleCueCount(0);
          setSubtitleTrackError(diagMessage);
          setLoadedSubtitleCues([]);
          setLoadedSubtitleTrackId(activeSubtitleTrack.id);
          return;
        }

        subtitleAttemptedDownloadErrorsRef.current.delete(subtitleIdentityKey);
        subtitleCuesCacheRef.current.set(subtitleIdentityKey, {
          track: activeSubtitleTrack,
          cues,
        });
        setLoadedSubtitleCues(cues);
        setLoadedSubtitleTrackId(activeSubtitleTrack.id);
        setSubtitleCueCount(cues.length);
        setSubtitleTrackError(null);

        // Update season prepared progress and start gentle background prep if series had no season pack
        const {seasonKey, effectiveEp} = getCurrentSeasonMeta();
        if (seasonKey && effectiveEp.episode) {
          const sEntry = seasonSubsCacheRef.current.get(seasonKey);
          if (sEntry) {
            sEntry.prepared.add(effectiveEp.episode);
            updateSeasonStatusText(seasonKey);
            scheduleBackgroundSeasonPrep(seasonKey, effectiveEp.episode);
          }
        }
      } catch (err) {
        if (cancelled) return;
        if (err instanceof DOMException && err.name === 'AbortError') {
          subtitleAttemptedDownloadErrorsRef.current.delete(subtitleIdentityKey);
          return;
        }
        const netMsg = 'busca ok, download falhou (rede)';
        subtitleAttemptedDownloadErrorsRef.current.set(subtitleIdentityKey, netMsg);
        setSubtitleCueCount(0);
        setSubtitleTrackError(netMsg);
        setLoadedSubtitleCues([]);
        setLoadedSubtitleTrackId(activeSubtitleTrack.id);
      } finally {
        if (!cancelled) {
          setSubtitleTrackLoading(false);
        }
      }
    };

    void fetchTrackText();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [activeSubtitleTrack, subtitleIdentityKey]);

  // Build a fresh WebVTT Blob URL whenever parsed cues or sync offset change
  useEffect(() => {
    if (subtitleBlobUrlRef.current) {
      URL.revokeObjectURL(subtitleBlobUrlRef.current);
      subtitleBlobUrlRef.current = null;
    }

    if (
      !activeSubtitleTrack ||
      loadedSubtitleTrackId !== activeSubtitleTrack.id ||
      loadedSubtitleCues.length === 0
    ) {
      setSubtitleBlobUrl(null);
      return;
    }

    const vttText = buildCleanWebVtt(loadedSubtitleCues, subtitleOffsetSec);
    const blob = new Blob([vttText], {type: 'text/vtt; charset=utf-8'});
    const nextUrl = URL.createObjectURL(blob);
    subtitleBlobUrlRef.current = nextUrl;
    setSubtitleBlobUrl(nextUrl);

    return () => {
      if (subtitleBlobUrlRef.current === nextUrl) {
        URL.revokeObjectURL(nextUrl);
        subtitleBlobUrlRef.current = null;
      }
    };
  }, [activeSubtitleTrack, loadedSubtitleTrackId, loadedSubtitleCues, subtitleOffsetSec]);

  const controlsOverlayVisible = showControls || showFitMenu || showSubtitleMenu;

  // Keep native HTML5 TextTrack disabled so only the styled custom SubtitleOverlay renders (no double captions)
  const syncTextTracks = useCallback(() => {
    const video = videoRef.current;
    if (!video || !video.textTracks) return;
    for (let i = 0; i < video.textTracks.length; i++) {
      const tt = video.textTracks[i];
      if (tt.mode !== 'disabled') {
        tt.mode = 'disabled';
      }
    }
    const trackEl = subtitleTrackRef.current;
    if (trackEl?.track && trackEl.track.mode !== 'disabled') {
      trackEl.track.mode = 'disabled';
    }
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    syncTextTracks();
    const timer1 = window.setTimeout(syncTextTracks, 120);
    if (video && video.textTracks) {
      video.textTracks.addEventListener('addtrack', syncTextTracks);
      video.addEventListener('loadedmetadata', syncTextTracks);
    }
    return () => {
      window.clearTimeout(timer1);
      if (video && video.textTracks) {
        video.textTracks.removeEventListener('addtrack', syncTextTracks);
        video.removeEventListener('loadedmetadata', syncTextTracks);
      }
    };
  }, [syncTextTracks, subtitleBlobUrl, subtitleTracks, hasActiveSource, isFullscreen]);

  // Synchronize custom subtitle overlay cues tightly against video.currentTime and sync offset
  useEffect(() => {
    const isEnabled = Boolean(
      activeSubtitleTrack &&
        loadedSubtitleTrackId === activeSubtitleTrack.id &&
        loadedSubtitleCues.length > 0,
    );

    const updateCues = () => {
      if (!isEnabled) {
        if (lastCueKeyRef.current !== '') {
          lastCueKeyRef.current = '';
          setActiveCueTexts([]);
        }
        return;
      }
      const video = videoRef.current;
      const nowSec = video && Number.isFinite(video.currentTime) ? video.currentTime : currentTime;
      const next = findActiveSubtitleCues(loadedSubtitleCues, nowSec, subtitleOffsetSec);
      const nextKey = next.join('\u0001');
      if (nextKey !== lastCueKeyRef.current) {
        lastCueKeyRef.current = nextKey;
        setActiveCueTexts(next);
      }
    };

    updateCues();
    if (!isEnabled) return;

    const video = videoRef.current;
    if (video) {
      video.addEventListener('seeked', updateCues);
      video.addEventListener('timeupdate', updateCues);
    }
    const intervalId = isPlaying ? window.setInterval(updateCues, 100) : null;

    return () => {
      if (video) {
        video.removeEventListener('seeked', updateCues);
        video.removeEventListener('timeupdate', updateCues);
      }
      if (intervalId !== null) {
        window.clearInterval(intervalId);
      }
    };
  }, [activeSubtitleTrack, loadedSubtitleTrackId, loadedSubtitleCues, subtitleOffsetSec, isPlaying, currentTime]);

  const handleAppearanceChange = useCallback(
    (next: SubtitleAppearance) => {
      setSubtitleAppearance(next);
      saveSubtitleAppearance(next);
      scheduleHideControls();
    },
    [scheduleHideControls],
  );

  const handleResetAppearance = useCallback(() => {
    const reset = {...DEFAULT_SUBTITLE_APPEARANCE};
    setSubtitleAppearance(reset);
    saveSubtitleAppearance(reset);
    scheduleHideControls();
  }, [scheduleHideControls]);

  const handleSubtitleButtonClick = useCallback(() => {
    scheduleHideControls();
    setShowFitMenu(false);
    setShowSubtitleMenu((prev) => !prev);
  }, [scheduleHideControls]);

  const handleSelectPortuguese = useCallback(async () => {
    scheduleHideControls();

    // 1. Restore already-loaded cues instantaneously without any network request
    const cachedCues = subtitleCuesCacheRef.current.get(subtitleIdentityKey);
    if (cachedCues && cachedCues.cues.length > 0) {
      setSubtitleTracks([cachedCues.track]);
      setActiveSubtitleId(cachedCues.track.id);
      setLoadedSubtitleCues(cachedCues.cues);
      setLoadedSubtitleTrackId(cachedCues.track.id);
      setSubtitleCueCount(cachedCues.cues.length);
      setSubtitleTrackError(null);
      setSubtitleMessage(null);
      setSubtitleStatus('ready');
      return;
    }

    // 2. Respect active HTTP 429 cooldown without calling search or download
    if (subtitleRateLimitUntilRef.current > Date.now()) {
      setSubtitleStatus('empty');
      setSubtitleMessage('limite de download do SubDL, tente mais tarde');
      return;
    }

    // 3. Avoid repeating a failed download attempt for the same episode
    const prevAttemptError = subtitleAttemptedDownloadErrorsRef.current.get(subtitleIdentityKey);
    if (prevAttemptError !== undefined && prevAttemptError !== '') {
      setSubtitleStatus('empty');
      setSubtitleTrackError(prevAttemptError);
      return;
    }

    if (subtitleStatus === 'loading' || subtitleTrackLoading) {
      return;
    }

    const {mediaType, itemId, externalId, effectiveEp, seasonKey, queueCountForSeason} =
      getCurrentSeasonMeta();

    // 4. For series, check cached season map first before searching again
    if (mediaType === 'series' && seasonKey && effectiveEp.episode !== undefined) {
      const cachedSeasonEntry = seasonSubsCacheRef.current.get(seasonKey);
      if (cachedSeasonEntry) {
        updateSeasonStatusText(seasonKey);
        const epTracks = cachedSeasonEntry.episodes[String(effectiveEp.episode)];
        if (epTracks && epTracks.length > 0) {
          const bestTrack = epTracks[0];
          setSubtitleTracks([bestTrack]);
          setSubtitleMessage(null);
          setSubtitleStatus('ready');
          setActiveSubtitleId(bestTrack.id);
          return;
        }
      }
    }

    // 5. Reuse cached single-item search result (short TTL) without calling /api/legendas again
    const cachedSearch = subtitleSearchCacheRef.current.get(subtitleIdentityKey);
    if (cachedSearch && cachedSearch.expiresAt > Date.now()) {
      if (cachedSearch.tracks.length > 0) {
        const bestTrack = cachedSearch.tracks[0];
        setSubtitleTracks([bestTrack]);
        setSubtitleMessage(null);
        setSubtitleStatus('ready');
        setActiveSubtitleId(bestTrack.id);
      } else {
        setSubtitleStatus('empty');
        setSubtitleMessage(cachedSearch.message || 'Sem legenda em português');
      }
      return;
    }

    if (!resolveSubtitlesRef.current || target.mediaType === 'live' || target.isDemo) {
      setSubtitleStatus('empty');
      setSubtitleMessage(
        target.isDemo ? 'Indisponível no modo demonstração' : 'Sem legenda em português',
      );
      return;
    }

    if (!externalId && !itemId && !target.title && !target.originalTitle) {
      setSubtitleStatus('empty');
      setSubtitleMessage('Título não identificado');
      return;
    }

    if (subtitleSearchAbortRef.current) {
      subtitleSearchAbortRef.current.abort();
    }
    const controller = new AbortController();
    subtitleSearchAbortRef.current = controller;

    setSubtitleStatus('loading');
    setSubtitleMessage(null);
    setSubtitleTrackError(null);

    try {
      let tracks: SubtitleTrack[] = [];
      let failureMessage: string | null = null;
      let skipEpisodeFallback = false;

      // For series: try whole-season pack first so one download serves every episode from shared cache
      if (
        mediaType === 'series' &&
        seasonKey &&
        effectiveEp.season !== undefined &&
        effectiveEp.episode !== undefined &&
        resolveSeasonSubtitlesRef.current
      ) {
        const seasonRes = await resolveSeasonSubtitlesRef.current(
          {
            itemId,
            id: externalId,
            imdbId: target.imdbId,
            tmdbId: target.tmdbId,
            season: effectiveEp.season,
            title: target.title,
            originalTitle: target.originalTitle,
            year: target.year,
            language: 'pt-BR',
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;

        if (seasonRes?.ok && seasonRes.episodes) {
          const epKeysCount = Object.keys(seasonRes.episodes).length;
          const totalCount = Math.max(
            queueCountForSeason,
            seasonRes.totalEpisodes || 0,
            epKeysCount,
          );
          seasonSubsCacheRef.current.set(seasonKey, {
            episodes: seasonRes.episodes,
            mode: seasonRes.mode || 'individual',
            prepared: new Set(seasonRes.preparedEpisodes || []),
            skipped: new Set(),
            total: totalCount,
          });
          updateSeasonStatusText(seasonKey);
          const epTracks = seasonRes.episodes[String(effectiveEp.episode)];
          if (epTracks && epTracks.length > 0) {
            tracks = epTracks;
          } else if (seasonRes.reason) {
            failureMessage = formatSubtitleReasonMessage(
              seasonRes.reason,
              seasonRes.upstreamStatus,
              seasonRes.detail,
            );
          }
        } else if (seasonRes && (!seasonRes.ok || seasonRes.reason)) {
          failureMessage = formatSubtitleReasonMessage(
            seasonRes.reason,
            seasonRes.upstreamStatus,
            seasonRes.detail,
          );
          if (seasonRes.reason === 'rate_limit') {
            const retryMs = seasonRes.retryAfterSec
              ? Math.min(Math.max(seasonRes.retryAfterSec, 1), 86400) * 1000
              : 5 * 60 * 1000;
            subtitleRateLimitUntilRef.current = Date.now() + retryMs;
            skipEpisodeFallback = true;
          } else if (
            seasonRes.reason === 'missing_key' ||
            seasonRes.reason === 'unidentified_title' ||
            seasonRes.reason === 'missing_episode' ||
            seasonRes.reason === 'api_error' ||
            seasonRes.reason === 'timeout'
          ) {
            skipEpisodeFallback = true;
          }
        }
      }

      // Single-item search for movies, or if the season lookup didn't include the current episode
      if (tracks.length === 0 && !skipEpisodeFallback) {
        const primaryRes = await resolveSubtitlesRef.current(
          {
            type: mediaType,
            itemId,
            id: externalId,
            imdbId: target.imdbId,
            tmdbId: target.tmdbId,
            season: mediaType === 'series' ? effectiveEp.season : undefined,
            episode: mediaType === 'series' ? effectiveEp.episode : undefined,
            title: target.title,
            originalTitle: target.originalTitle,
            episodeTitle: target.subtitle,
            year: target.year,
            language: 'pt-BR',
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;

        if (primaryRes?.ok && Array.isArray(primaryRes.tracks) && primaryRes.tracks.length > 0) {
          tracks = primaryRes.tracks;
        } else if (primaryRes && (!primaryRes.ok || primaryRes.reason)) {
          failureMessage = formatSubtitleReasonMessage(
            primaryRes.reason,
            primaryRes.upstreamStatus,
            primaryRes.detail,
          );
        }
      }

      if (controller.signal.aborted) return;

      if (tracks.length === 0) {
        const finalMsg = failureMessage || 'Sem legenda em português';
        subtitleSearchCacheRef.current.set(subtitleIdentityKey, {
          tracks: [],
          message: finalMsg,
          expiresAt: Date.now() + 2 * 60 * 1000,
        });
        setSubtitleStatus('empty');
        setSubtitleMessage(finalMsg);
        return;
      }

      const bestTrack = tracks[0];
      subtitleSearchCacheRef.current.set(subtitleIdentityKey, {
        tracks: [bestTrack],
        message: null,
        expiresAt: Date.now() + 10 * 60 * 1000,
      });
      setSubtitleTracks([bestTrack]);
      setSubtitleMessage(null);
      setSubtitleStatus('ready');
      setActiveSubtitleId(bestTrack.id);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      const errMsg = err instanceof Error ? err.message.trim() : '';
      setSubtitleStatus('empty');
      setSubtitleMessage(errMsg || 'Erro ao consultar legendas');
    } finally {
      if (subtitleSearchAbortRef.current === controller) {
        subtitleSearchAbortRef.current = null;
      }
    }
  }, [
    scheduleHideControls,
    subtitleIdentityKey,
    subtitleStatus,
    subtitleTrackLoading,
    getCurrentSeasonMeta,
    updateSeasonStatusText,
    target.mediaType,
    target.isDemo,
    target.imdbId,
    target.tmdbId,
    target.title,
    target.originalTitle,
    target.subtitle,
    target.year,
  ]);

  // Auto-activate Portuguese subtitles on any new movie/episode once the user has enabled the preference
  useEffect(() => {
    if (subtitlePrefRef.current !== 'pt-BR') return;
    if (target.mediaType === 'live' || target.isDemo) return;
    if (!resolveSubtitlesRef.current) return;
    if (activeSubtitleId || subtitleStatus !== 'idle') return;
    const t = window.setTimeout(() => {
      if (subtitlePrefRef.current === 'pt-BR') {
        void handleSelectPortuguese();
      }
    }, 60);
    return () => window.clearTimeout(t);
  }, [
    subtitleIdentityKey,
    subtitleStatus,
    activeSubtitleId,
    target.mediaType,
    target.isDemo,
    handleSelectPortuguese,
  ]);

  const handleSelectSubtitle = useCallback(
    (trackId: string | null) => {
      if (trackId === null) {
        subtitlePrefRef.current = 'off';
        saveSubtitlePreference('off');
        stopBackgroundPrep();
        setActiveSubtitleId(null);
        setActiveCueTexts([]);
        lastCueKeyRef.current = '';
        setShowSubtitleMenu(false);
        scheduleHideControls();
        return;
      }
      subtitlePrefRef.current = 'pt-BR';
      saveSubtitlePreference('pt-BR');
      void handleSelectPortuguese();
    },
    [handleSelectPortuguese, scheduleHideControls, stopBackgroundPrep],
  );

  const handleAdjustSubtitleOffset = useCallback(
    (deltaSec: number) => {
      setSubtitleOffsetSec((prev) => {
        const next = deltaSec === 0 ? 0 : Math.min(60, Math.max(-60, Math.round((prev + deltaSec) * 10) / 10));
        try {
          if (next === 0) {
            window.localStorage.removeItem(subtitleOffsetStorageKey);
          } else {
            window.localStorage.setItem(subtitleOffsetStorageKey, String(next));
          }
        } catch {
          // Ignore storage errors
        }
        return next;
      });
      scheduleHideControls();
    },
    [subtitleOffsetStorageKey, scheduleHideControls],
  );

  const seekPercent =
    duration > 0 ? Math.min(100, Math.max(0, (Math.min(currentTime, duration) / duration) * 100)) : 0;
  const volumePercent = Math.min(100, Math.max(0, (isMuted ? 0 : volume) * 100));

  return (
    <div
      ref={containerRef}
      onMouseMove={scheduleHideControls}
      onTouchStart={scheduleHideControls}
      className="fixed inset-0 z-50 bg-[#050807] flex flex-col justify-between overflow-hidden select-none text-[#F5F7F5]"
      role="dialog"
      aria-modal="true"
      aria-label={`Player: ${target.title}`}
    >
      {/* Top Overlay Header */}
      <div
        className={`relative z-30 flex items-center justify-between gap-3 sm:gap-4 px-3 sm:px-6 py-4 pt-safe bg-gradient-to-b from-[#050807]/95 via-[#050807]/60 to-transparent transition-opacity duration-200 ${
          showControls || sourceUnavailable || errorState ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={handleClose}
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center gap-2 px-3 rounded-[14px] bg-white/[0.1] hover:bg-white/[0.2] border border-white/[0.08] backdrop-blur-md text-[#F5F7F5] text-sm font-medium transition-all duration-150 shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
          >
            <ArrowLeft className="h-5 w-5" />
            <span className="hidden sm:inline">Voltar</span>
          </button>
          <div className="min-w-0">
            <h2 className="font-display text-sm sm:text-lg font-semibold text-[#F5F7F5] truncate tracking-tight">
              {target.title}
            </h2>
            {target.subtitle && (
              <p className="text-xs text-[#A7B3AB] truncate">{target.subtitle}</p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {target.episodesQueue && target.episodesQueue.length > 0 && onSelectEpisode && (
            <button
              type="button"
              onClick={() => setDrawerMode(drawerMode === 'episodes' ? 'none' : 'episodes')}
              className="min-h-[44px] inline-flex items-center gap-2 px-3.5 rounded-[14px] bg-white/[0.1] hover:bg-white/[0.2] border border-white/[0.08] backdrop-blur-md text-[#F5F7F5] text-xs sm:text-sm font-medium transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
            >
              <ListVideo className="h-4 w-4 text-[var(--cineva-accent-light)]" />
              <span className="hidden sm:inline">Episódios</span>
            </button>
          )}

          {target.channelsQueue && target.channelsQueue.length > 0 && onSelectChannel && (
            <button
              type="button"
              onClick={() => setDrawerMode(drawerMode === 'channels' ? 'none' : 'channels')}
              className="min-h-[44px] inline-flex items-center gap-2 px-3.5 rounded-[14px] bg-white/[0.1] hover:bg-white/[0.2] border border-white/[0.08] backdrop-blur-md text-[#F5F7F5] text-xs sm:text-sm font-medium transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
            >
              <Radio className="h-4 w-4 text-[var(--cineva-accent-light)]" />
              <span className="hidden sm:inline">Canais</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Video Stage */}
      <div className="absolute inset-0 flex items-center justify-center bg-[#050807]">
        {sourceUnavailable ? (
          /* Clean Unavailable Source State (Zero fake playback links) */
          <div className="relative z-20 max-w-md w-[calc(100%-2rem)] mx-auto rounded-[24px] border border-white/[0.08] bg-[#0A0F0D]/95 backdrop-blur-xl p-6 sm:p-8 text-center shadow-[0_24px_60px_-16px_rgba(0,0,0,0.9)]">
            <div className="mx-auto mb-5 h-14 w-14 rounded-2xl border border-[rgba(var(--cineva-accent-rgb),0.3)] bg-[rgba(var(--cineva-accent-rgb),0.1)] flex items-center justify-center">
              <Plug className="h-7 w-7 text-[var(--cineva-accent-light)]" />
            </div>
            <h3 className="font-display text-xl sm:text-2xl font-semibold text-[#F5F7F5]">
              Reprodução ainda não disponível
            </h3>
            <p className="mt-2.5 text-sm text-[#A7B3AB] leading-relaxed">
              {target.isDemo
                ? 'Este título faz parte do catálogo de demonstração visual do Cineva. Conecte sua lista IPTV real (Xtream Codes ou M3U) para assistir a transmissões e vídeos.'
                : 'Nenhuma fonte de vídeo compatível foi encontrada para este conteúdo no momento.'}
            </p>
            <div className="mt-6 flex flex-col sm:flex-row items-center justify-center gap-3">
              {onConnectIptv && (
                <button
                  type="button"
                  onClick={() => {
                    handleClose();
                    onConnectIptv();
                  }}
                  className="w-full sm:w-auto min-h-[46px] px-5 py-2.5 rounded-[14px] bg-gradient-to-r from-[var(--cineva-accent)] to-[var(--cineva-accent-strong)] hover:from-[var(--cineva-accent-light)] hover:to-[var(--cineva-accent)] text-[var(--cineva-on-accent)] font-semibold text-sm transition-all duration-150 shadow-[0_10px_24px_-8px_rgba(var(--cineva-accent-rgb),0.55)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
                >
                  Conectar lista IPTV
                </button>
              )}
              <button
                type="button"
                onClick={handleClose}
                className="w-full sm:w-auto min-h-[46px] px-5 py-2.5 rounded-[14px] border border-white/[0.12] bg-[#121A16] hover:bg-white/[0.1] text-[#F5F7F5] text-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
              >
                Voltar ao catálogo
              </button>
            </div>
          </div>
        ) : (
          <>
            <video
              ref={videoRef}
              playsInline
              onClick={togglePlay}
              onPlay={() => setIsPlaying(true)}
              onPause={() => {
                setIsPlaying(false);
                flushProgress(true);
              }}
              onWaiting={() => setIsLoading(true)}
              onPlaying={() => {
                setIsLoading(false);
                setStatusNotice(null);
              }}
              onTimeUpdate={() => {
                if (!videoRef.current) return;
                setCurrentTime(videoRef.current.currentTime);
                flushProgress(false);
              }}
              onLoadedMetadata={() => {
                if (!videoRef.current) return;
                setDuration(
                  Number.isFinite(videoRef.current.duration) ? videoRef.current.duration : 0,
                );
              }}
              className={`w-full h-full max-w-full max-h-full ${videoFitClass}`}
            >
              {activeSubtitleTrack && subtitleBlobUrl && (
                <track
                  ref={subtitleTrackRef}
                  key={`${activeSubtitleTrack.id}:${subtitleOffsetSec.toFixed(1)}`}
                  kind="subtitles"
                  src={subtitleBlobUrl}
                  srcLang="pt-BR"
                  label={activeSubtitleTrack.label}
                  onLoad={syncTextTracks}
                />
              )}
            </video>

            {activeSubtitleTrack && !errorState && (
              <SubtitleOverlay
                cueTexts={activeCueTexts}
                appearance={subtitleAppearance}
                controlsVisible={controlsOverlayVisible}
                isFullscreen={isFullscreen}
              />
            )}

            {isLoading && !errorState && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3.5 pointer-events-none px-6 text-center">
                <div className="h-12 w-12 rounded-full border-[3px] border-[rgba(var(--cineva-accent-rgb),0.25)] border-t-[var(--cineva-accent-light)] animate-spin shadow-[0_0_24px_rgba(var(--cineva-accent-rgb),0.3)]" />
                {statusNotice && (
                  <p className="text-xs sm:text-sm text-[#F5F7F5] bg-[#0A0F0D]/85 backdrop-blur-md px-4 py-2 rounded-[14px] border border-white/[0.1] shadow-lg">
                    {statusNotice}
                  </p>
                )}
              </div>
            )}

            {errorState && (
              <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#050807]/90 backdrop-blur-sm p-4 sm:p-6">
                <div className="max-w-md w-full rounded-[24px] border border-white/[0.08] bg-[#0A0F0D]/95 p-6 sm:p-8 text-center shadow-[0_24px_60px_-16px_rgba(0,0,0,0.9)]">
                  <div className="mx-auto mb-4 h-12 w-12 rounded-2xl bg-red-500/10 border border-red-500/25 flex items-center justify-center">
                    <AlertCircle className="h-6 w-6 text-red-400" />
                  </div>
                  <h3 className="font-display text-lg sm:text-xl font-semibold text-[#F5F7F5]">
                    Erro na reprodução
                  </h3>
                  <p className="mt-2 text-sm text-[#A7B3AB] leading-relaxed">{errorState.message}</p>
                  <div className="mt-6 flex flex-col sm:flex-row items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={handleManualRetry}
                      className="w-full sm:w-auto min-h-[46px] inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-[14px] bg-gradient-to-r from-[var(--cineva-accent)] to-[var(--cineva-accent-strong)] hover:from-[var(--cineva-accent-light)] hover:to-[var(--cineva-accent)] text-[var(--cineva-on-accent)] font-semibold text-sm transition-all duration-150 shadow-[0_10px_24px_-8px_rgba(var(--cineva-accent-rgb),0.55)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
                    >
                      <RotateCcw className="h-4 w-4" />
                      <span>Tentar novamente</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleClose}
                      className="w-full sm:w-auto min-h-[46px] px-5 py-2.5 rounded-[14px] border border-white/[0.12] bg-[#121A16] hover:bg-white/[0.1] text-[#F5F7F5] text-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
                    >
                      Fechar
                    </button>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Bottom Controls Bar */}
      {hasActiveSource && !sourceUnavailable && !errorState && (
        <div
          className={`relative z-30 px-3 sm:px-6 pb-5 pb-safe pt-12 bg-gradient-to-t from-[#050807]/95 via-[#050807]/75 to-transparent transition-opacity duration-200 ${
            showControls || showFitMenu || showSubtitleMenu ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        >
          {/* Compact Skip Intro Button (Movies & Series Episodes only) */}
          {canSkipIntro && (
            <div className="mb-3 flex justify-end">
              <button
                type="button"
                onClick={handleSkipIntro}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 rounded-[12px] border border-[rgba(var(--cineva-accent-rgb),0.45)] bg-[#0A0F0D]/90 hover:bg-[var(--cineva-accent)] text-[var(--cineva-accent-light)] hover:text-[var(--cineva-on-accent)] text-xs font-semibold tracking-wide backdrop-blur-md transition-all duration-150 shadow-lg cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
              >
                <FastForward className="h-3.5 w-3.5 shrink-0" />
                <span>Pular abertura</span>
              </button>
            </div>
          )}

          {/* Seek Bar for VOD */}
          {target.mediaType !== 'live' && duration > 0 && (
            <div className="mb-3.5 flex items-center gap-2.5 sm:gap-3">
              <span className="font-mono text-xs tabular-nums text-[#F5F7F5] w-12 sm:w-14 text-right shrink-0">
                {formatTime(currentTime)}
              </span>
              <input
                type="range"
                min={0}
                max={duration}
                value={Math.min(currentTime, duration)}
                onChange={handleSeek}
                aria-label="Posição da reprodução"
                className="cineva-range w-full cursor-pointer"
                style={{
                  background: `linear-gradient(to right, var(--cineva-accent) ${seekPercent}%, rgba(255, 255, 255, 0.2) ${seekPercent}%)`,
                }}
              />
              <span className="font-mono text-xs tabular-nums text-[#A7B3AB] w-12 sm:w-14 shrink-0">
                {formatTime(duration)}
              </span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-3">
            <div className="flex items-center gap-1.5 sm:gap-2.5">
              <button
                type="button"
                onClick={togglePlay}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-[14px] bg-[var(--cineva-accent)] hover:bg-[var(--cineva-accent-light)] text-[var(--cineva-on-accent)] transition-all duration-150 shadow-[0_8px_22px_-6px_rgba(var(--cineva-accent-rgb),0.55)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] focus-visible:ring-offset-2 focus-visible:ring-offset-[#050807]"
                aria-label={isPlaying ? 'Pausar' : 'Reproduzir'}
              >
                {isPlaying ? (
                  <Pause className="h-5 w-5 fill-current" />
                ) : (
                  <Play className="h-5 w-5 fill-current ml-0.5" />
                )}
              </button>

              <button
                type="button"
                onClick={() => handleJumpSeconds(-1)}
                className="min-h-[44px] min-w-[44px] px-2.5 sm:px-3 inline-flex items-center justify-center gap-1 rounded-[14px] bg-white/[0.1] hover:bg-white/[0.2] border border-white/[0.08] backdrop-blur-md text-[#F5F7F5] text-xs font-mono font-semibold tabular-nums transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
                aria-label="Voltar 10 segundos"
                title="Voltar 10 segundos"
              >
                <RotateCcw className="h-4 w-4 shrink-0" />
                <span>10s</span>
              </button>

              <button
                type="button"
                onClick={() => handleJumpSeconds(1)}
                className="min-h-[44px] min-w-[44px] px-2.5 sm:px-3 inline-flex items-center justify-center gap-1 rounded-[14px] bg-white/[0.1] hover:bg-white/[0.2] border border-white/[0.08] backdrop-blur-md text-[#F5F7F5] text-xs font-mono font-semibold tabular-nums transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
                aria-label="Adiantar 10 segundos"
                title="Adiantar 10 segundos"
              >
                <span>10s</span>
                <RotateCw className="h-4 w-4 shrink-0" />
              </button>

              <button
                type="button"
                onClick={toggleMute}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-[14px] bg-white/[0.1] hover:bg-white/[0.2] border border-white/[0.08] backdrop-blur-md text-[#F5F7F5] transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
                aria-label={isMuted ? 'Ativar som' : 'Silenciar'}
              >
                {isMuted || volume === 0 ? (
                  <VolumeX className="h-5 w-5" />
                ) : (
                  <Volume2 className="h-5 w-5" />
                )}
              </button>

              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={isMuted ? 0 : volume}
                onChange={handleVolumeChange}
                aria-label="Volume"
                className="cineva-range hidden sm:block w-24 cursor-pointer"
                style={{
                  background: `linear-gradient(to right, var(--cineva-accent) ${volumePercent}%, rgba(255, 255, 255, 0.2) ${volumePercent}%)`,
                }}
              />

              {target.mediaType === 'live' && (
                <span className="ml-1 sm:ml-2 inline-flex items-center gap-1.5 text-xs font-semibold tracking-wider text-[var(--cineva-accent-light)] uppercase">
                  <span className="h-2 w-2 rounded-full bg-[var(--cineva-accent)] animate-pulse" />
                  AO VIVO
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2">
              {nextEpisode && onSelectEpisode && (
                <button
                  type="button"
                  onClick={() => onSelectEpisode(nextEpisode)}
                  className="min-h-[44px] inline-flex items-center gap-2 px-3 sm:px-3.5 rounded-[14px] bg-white/[0.1] hover:bg-white/[0.2] border border-white/[0.08] backdrop-blur-md text-[#F5F7F5] text-xs sm:text-sm font-medium transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
                >
                  <SkipForward className="h-4 w-4 text-[var(--cineva-accent-light)]" />
                  <span className="hidden sm:inline">Próximo episódio</span>
                </button>
              )}

              {/* Subtitle Button (CC) — always visible on movies and episodes */}
              {target.mediaType !== 'live' && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={handleSubtitleButtonClick}
                    className={`min-h-[44px] min-w-[44px] inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 rounded-[14px] border backdrop-blur-md text-xs sm:text-sm font-medium transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] ${
                      activeSubtitleTrack || showSubtitleMenu
                        ? 'border-[rgba(var(--cineva-accent-rgb),0.45)] bg-[rgba(var(--cineva-accent-rgb),0.15)] text-[var(--cineva-accent-light)]'
                        : 'border-white/[0.08] bg-white/[0.1] hover:bg-white/[0.2] text-[#F5F7F5]'
                    }`}
                    aria-label="Legendas"
                    aria-expanded={showSubtitleMenu}
                    aria-haspopup="menu"
                    title="Legendas (CC)"
                  >
                    <Subtitles className="h-4 w-4 shrink-0" />
                    <span className="font-mono text-[11px] sm:text-xs font-semibold tracking-wide">
                      CC
                    </span>
                  </button>

                  {showSubtitleMenu && (
                    <div
                      className="absolute right-0 bottom-full mb-2.5 w-72 max-w-[calc(100vw-1.5rem)] max-h-[min(72svh,540px)] overflow-y-auto overscroll-contain rounded-[16px] border border-white/[0.1] bg-[#0A0F0D]/95 backdrop-blur-xl p-1.5 shadow-[0_20px_48px_-12px_rgba(0,0,0,0.9)]"
                      role="menu"
                      aria-label="Opções de legenda"
                    >
                      <div className="px-2.5 py-1.5 text-[11px] font-medium text-[#A7B3AB]">
                        Legendas
                      </div>
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={!activeSubtitleTrack}
                        onClick={() => handleSelectSubtitle(null)}
                        className={`w-full min-h-[42px] px-2.5 py-2 rounded-[10px] flex items-center justify-between gap-2 text-xs font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] ${
                          !activeSubtitleTrack
                            ? 'bg-[rgba(var(--cineva-accent-rgb),0.15)] text-[var(--cineva-accent-light)]'
                            : 'text-[#F5F7F5] hover:bg-white/[0.06]'
                        }`}
                      >
                        <span>Desligada</span>
                        {!activeSubtitleTrack && (
                          <Check className="h-3.5 w-3.5 text-[var(--cineva-accent-light)] shrink-0" />
                        )}
                      </button>

                      {(() => {
                        const ptSelected = Boolean(activeSubtitleTrack);
                        const ptLoadedOk =
                          ptSelected &&
                          loadedSubtitleTrackId === activeSubtitleTrack?.id &&
                          subtitleCueCount !== null &&
                          subtitleCueCount > 0;
                        const ptDiagnostic = subtitleTrackError || subtitleMessage;
                        const ptBusy = subtitleStatus === 'loading' || subtitleTrackLoading;
                        const ptLabel = ptLoadedOk
                          ? `Português (BR) · ${subtitleCueCount} ${subtitleCueCount === 1 ? 'fala' : 'falas'}`
                          : 'Português (BR)';
                        const ptDisabled = Boolean(target.isDemo);

                        return (
                          <div>
                            <button
                              type="button"
                              role="menuitemradio"
                              aria-checked={ptLoadedOk}
                              disabled={ptDisabled || ptBusy}
                              onClick={() => handleSelectSubtitle('pt-BR')}
                              className={`w-full min-h-[42px] px-2.5 py-2 rounded-[10px] flex items-center justify-between gap-2 text-xs font-medium transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] ${
                                ptSelected && !ptDiagnostic
                                  ? 'bg-[rgba(var(--cineva-accent-rgb),0.15)] text-[var(--cineva-accent-light)]'
                                  : ptDiagnostic && !ptLoadedOk
                                    ? 'bg-amber-500/10 text-amber-300'
                                    : 'text-[#F5F7F5] hover:bg-white/[0.06]'
                              }`}
                            >
                              <span className="truncate">{ptLabel}</span>
                              {ptBusy ? (
                                <span className="text-[10px] text-[#A7B3AB] shrink-0">...</span>
                              ) : ptLoadedOk ? (
                                <Check className="h-3.5 w-3.5 text-[var(--cineva-accent-light)] shrink-0" />
                              ) : null}
                            </button>
                            {ptBusy && (
                              <div className="px-2.5 pt-1 pb-1.5 text-[11px] text-[#A7B3AB]">
                                {subtitleStatus === 'loading'
                                  ? 'Buscando legenda...'
                                  : 'Carregando legenda...'}
                              </div>
                            )}
                            {!ptBusy && ptDiagnostic && !ptLoadedOk && (
                              <div className="px-2.5 pt-1 pb-1.5 text-[11px] text-amber-300/90">
                                {ptDiagnostic}
                              </div>
                            )}
                            {seasonPreparedText && target.mediaType === 'series' && (
                              <div className="px-2.5 pt-0.5 pb-1 text-[10px] text-[#A7B3AB]">
                                Português (BR) · {seasonPreparedText}
                              </div>
                            )}
                          </div>
                        );
                      })()}

                      {activeSubtitleTrack && subtitleCueCount !== null && subtitleCueCount > 0 && (
                        <div className="mt-1.5 pt-1.5 border-t border-white/[0.08] px-2 pb-1">
                          <div className="flex items-center justify-between gap-2 mb-1.5">
                            <span className="text-[11px] font-medium text-[#A7B3AB]">
                              Sincronia
                            </span>
                            <button
                              type="button"
                              onClick={() => handleAdjustSubtitleOffset(0)}
                              title="Zerar atraso da legenda"
                              className="font-mono text-[11px] tabular-nums text-[#F5F7F5] hover:text-[var(--cineva-accent-light)] transition-colors cursor-pointer"
                            >
                              {formatSyncOffsetLabel(subtitleOffsetSec)}
                            </button>
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleAdjustSubtitleOffset(-0.5)}
                              className="min-h-[38px] rounded-[10px] border border-white/[0.1] bg-white/[0.06] hover:bg-white/[0.14] text-[#F5F7F5] font-mono text-xs font-semibold tabular-nums transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
                            >
                              -0,5s
                            </button>
                            <button
                              type="button"
                              onClick={() => handleAdjustSubtitleOffset(0.5)}
                              className="min-h-[38px] rounded-[10px] border border-white/[0.1] bg-white/[0.06] hover:bg-white/[0.14] text-[#F5F7F5] font-mono text-xs font-semibold tabular-nums transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
                            >
                              +0,5s
                            </button>
                          </div>
                        </div>
                      )}
                      <SubtitleAppearanceSection
                        appearance={subtitleAppearance}
                        onChange={handleAppearanceChange}
                        onReset={handleResetAppearance}
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Border Fill Mode Selector (All Players) */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setShowSubtitleMenu(false);
                    setShowFitMenu((prev) => !prev);
                    scheduleHideControls();
                  }}
                  className={`min-h-[44px] inline-flex items-center gap-2 px-3 rounded-[14px] border backdrop-blur-md text-xs sm:text-sm font-medium transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] ${
                    showFitMenu || fitMode !== 'contain'
                      ? 'border-[rgba(var(--cineva-accent-rgb),0.45)] bg-[rgba(var(--cineva-accent-rgb),0.15)] text-[var(--cineva-accent-light)]'
                      : 'border-white/[0.08] bg-white/[0.1] hover:bg-white/[0.2] text-[#F5F7F5]'
                  }`}
                  aria-label="Escolher preenchimento das bordas"
                  aria-expanded={showFitMenu}
                  title="Preenchimento das bordas"
                >
                  <Scan className="h-4 w-4 shrink-0" />
                  <span className="hidden sm:inline">{currentFitLabel}</span>
                </button>

                {showFitMenu && (
                  <div
                    className="absolute right-0 bottom-full mb-2.5 w-48 rounded-[16px] border border-white/[0.1] bg-[#0A0F0D]/95 backdrop-blur-xl p-1.5 shadow-[0_20px_48px_-12px_rgba(0,0,0,0.9)]"
                    role="menu"
                    aria-label="Modo de preenchimento das bordas"
                  >
                    <div className="px-2.5 py-1.5 text-[11px] font-medium text-[#A7B3AB]">
                      Preenchimento das bordas
                    </div>
                    {FIT_MODE_OPTIONS.map((option) => {
                      const active = fitMode === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          role="menuitemradio"
                          aria-checked={active}
                          onClick={() => handleSelectFitMode(option.value)}
                          className={`w-full min-h-[40px] px-2.5 py-2 rounded-[10px] flex items-center justify-between gap-2 text-xs font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] ${
                            active
                              ? 'bg-[rgba(var(--cineva-accent-rgb),0.15)] text-[var(--cineva-accent-light)]'
                              : 'text-[#F5F7F5] hover:bg-white/[0.06]'
                          }`}
                        >
                          <span>{option.label}</span>
                          {active && <Check className="h-3.5 w-3.5 text-[var(--cineva-accent-light)] shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={toggleFullscreen}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-[14px] bg-white/[0.1] hover:bg-white/[0.2] border border-white/[0.08] backdrop-blur-md text-[#F5F7F5] transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
                aria-label={isFullscreen ? 'Sair da tela cheia' : 'Tela cheia'}
              >
                {isFullscreen ? (
                  <Minimize className="h-5 w-5" />
                ) : (
                  <Maximize className="h-5 w-5" />
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Episode or Channel Switcher Side Drawer */}
      {drawerMode !== 'none' && (
        <aside className="absolute top-0 right-0 bottom-0 z-40 w-full max-w-sm bg-[#0A0F0D]/95 backdrop-blur-xl border-l border-white/[0.08] flex flex-col shadow-[-20px_0_50px_rgba(0,0,0,0.8)]">
          <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.08]">
            <h3 className="font-display text-base font-semibold text-[#F5F7F5]">
              {drawerMode === 'episodes' ? 'Selecionar episódio' : 'Trocar de canal'}
            </h3>
            <button
              type="button"
              onClick={() => setDrawerMode('none')}
              className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center rounded-[12px] text-[#A7B3AB] hover:text-[#F5F7F5] hover:bg-white/[0.06] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
              aria-label="Fechar painel"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-white/[0.06]">
            {drawerMode === 'episodes' &&
              target.episodesQueue?.map((ep) => {
                const active = ep.id === target.episodeId;
                return (
                  <button
                    key={ep.id}
                    type="button"
                    onClick={() => {
                      onSelectEpisode?.(ep);
                      setDrawerMode('none');
                    }}
                    className={`w-full text-left px-5 py-3.5 flex items-center justify-between gap-3 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--cineva-accent-light)] ${
                      active ? 'bg-[rgba(var(--cineva-accent-rgb),0.15)] text-[var(--cineva-accent-light)]' : 'hover:bg-white/[0.04] text-[#F5F7F5]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-mono text-xs text-[var(--cineva-accent-light)] tabular-nums">
                        T{String(ep.seasonNumber).padStart(2, '0')} · E{String(ep.episodeNumber).padStart(2, '0')}
                      </div>
                      <div className="text-sm font-medium truncate mt-0.5">{ep.title}</div>
                    </div>
                    <ChevronRight className="h-4 w-4 shrink-0 opacity-60" />
                  </button>
                );
              })}

            {drawerMode === 'channels' &&
              target.channelsQueue?.map((ch) => {
                const active = ch.id === target.id;
                return (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => {
                      onSelectChannel?.(ch);
                      setDrawerMode('none');
                    }}
                    className={`w-full text-left px-5 py-3.5 flex items-center justify-between gap-3 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--cineva-accent-light)] ${
                      active ? 'bg-[rgba(var(--cineva-accent-rgb),0.15)] text-[var(--cineva-accent-light)]' : 'hover:bg-white/[0.04] text-[#F5F7F5]'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {ch.channelNumber && (
                        <span className="font-mono text-xs tabular-nums text-[#A7B3AB] w-8 shrink-0">
                          {ch.channelNumber}
                        </span>
                      )}
                      <span className="text-sm font-medium truncate">{ch.title}</span>
                    </div>
                    <ChevronRight className="h-4 w-4 shrink-0 opacity-60" />
                  </button>
                );
              })}
          </div>
        </aside>
      )}
    </div>
  );
};
