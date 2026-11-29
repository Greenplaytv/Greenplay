import {useCallback, useEffect, useState} from 'react';
import type {AuthSessionInfo, ContinueWatchingEntry, EpisodeItem} from '../types/catalog';

const SERVER_SERIES_HISTORY_PREFIX = 'cineva_series_history_v1';
const LEGACY_LIBRARY_PREFIX = 'greenplay_tv_library_v1:';
const MAX_SERIES_RECORDS = 200;
const MAX_EPISODES_PER_SERIES = 80;

export interface SharedEpisodeProgress {
  episodeId: string;
  seasonNumber: number;
  episodeNumber: number;
  episodeTitle?: string;
  positionSeconds: number;
  durationSeconds: number;
  updatedAt: number;
}

export interface SharedSeriesHistoryRecord {
  seriesId: string;
  seriesTitle: string;
  normalizedTitle: string;
  lastEpisode: SharedEpisodeProgress;
  episodes: Record<string, SharedEpisodeProgress>;
  updatedAt: number;
}

interface StoredServerSeriesHistory {
  series: Record<string, SharedSeriesHistoryRecord>;
}

export interface ResolvedStoppedEpisode {
  episode: EpisodeItem;
  positionSeconds: number;
  durationSeconds: number;
  updatedAt: number;
}

/**
 * Normalizes a server DNS / host:port identifier without any username, password,
 * scheme, path, or default port (:80 / :443).
 */
export function normalizeServerDns(rawServer?: string | null): string {
  const raw = (rawServer || '').trim().toLowerCase();
  if (!raw) return '';

  const withoutScheme = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const authority = withoutScheme.split(/[/?#]/)[0] || '';
  const hostPort = authority.includes('@')
    ? authority.split('@').pop() || ''
    : authority;

  let hostname = hostPort;
  let port = '';

  if (hostPort.startsWith('[')) {
    const closingIdx = hostPort.indexOf(']');
    if (closingIdx !== -1) {
      hostname = hostPort.slice(0, closingIdx + 1);
      const rest = hostPort.slice(closingIdx + 1);
      if (rest.startsWith(':')) {
        port = rest.slice(1).trim();
      }
    }
  } else {
    const lastColon = hostPort.lastIndexOf(':');
    if (lastColon !== -1) {
      const maybePort = hostPort.slice(lastColon + 1).trim();
      if (/^\d+$/.test(maybePort)) {
        hostname = hostPort.slice(0, lastColon);
        port = maybePort;
      }
    }
  }

  hostname = hostname.replace(/\.+$/, '').trim();
  if (!hostname) return '';

  if (!port || port === '80' || port === '443') {
    return hostname;
  }
  return `${hostname}:${port}`;
}

export function getServerHistoryScope(session: AuthSessionInfo | null): string {
  if (!session?.authenticated || session.mode === 'demo') {
    return 'demo';
  }
  const normalized = normalizeServerDns(session.serverHost);
  if (normalized) {
    return normalized;
  }
  return `fallback:${session.mode}`;
}

function normalizeTitleKey(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripEpisodePrefix(value?: string): string {
  if (!value) return '';
  return value.replace(/^T\d+\s*·\s*E\d+\s*[—-]\s*/i, '').trim();
}

function getStorageKey(serverScope: string): string {
  return `${SERVER_SERIES_HISTORY_PREFIX}:${serverScope || 'demo'}`;
}

function mergeEpisodeIntoStore(
  store: StoredServerSeriesHistory,
  input: {
    seriesId: string;
    seriesTitle: string;
    episodeId: string;
    seasonNumber: number;
    episodeNumber: number;
    episodeTitle?: string;
    positionSeconds: number;
    durationSeconds: number;
    updatedAt: number;
  },
): StoredServerSeriesHistory {
  const seriesId = String(input.seriesId || '').trim();
  const episodeId = String(input.episodeId || '').trim();
  if (!seriesId || !episodeId) return store;

  const existing = store.series[seriesId];
  const epProgress: SharedEpisodeProgress = {
    episodeId,
    seasonNumber: Number(input.seasonNumber) || 1,
    episodeNumber: Number(input.episodeNumber) || 1,
    episodeTitle: input.episodeTitle,
    positionSeconds: Math.max(0, Math.floor(input.positionSeconds || 0)),
    durationSeconds: Math.max(0, Math.floor(input.durationSeconds || 0)),
    updatedAt: input.updatedAt || Date.now(),
  };

  const prevEpisodes = existing?.episodes ? {...existing.episodes} : {};
  const existingEp = prevEpisodes[episodeId];
  if (!existingEp || epProgress.updatedAt >= existingEp.updatedAt) {
    prevEpisodes[episodeId] = epProgress;
  }

  // Cap per-series episode map cleanly
  const episodeEntries = Object.entries(prevEpisodes);
  if (episodeEntries.length > MAX_EPISODES_PER_SERIES) {
    episodeEntries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
    const trimmed: Record<string, SharedEpisodeProgress> = {};
    for (const [k, v] of episodeEntries.slice(0, MAX_EPISODES_PER_SERIES)) {
      trimmed[k] = v;
    }
    Object.keys(prevEpisodes).forEach((k) => {
      if (!(k in trimmed)) delete prevEpisodes[k];
    });
  }

  const nextLastEpisode =
    !existing?.lastEpisode || epProgress.updatedAt >= existing.lastEpisode.updatedAt
      ? epProgress
      : existing.lastEpisode;

  const nextRecord: SharedSeriesHistoryRecord = {
    seriesId,
    seriesTitle: input.seriesTitle || existing?.seriesTitle || '',
    normalizedTitle: normalizeTitleKey(input.seriesTitle || existing?.seriesTitle || ''),
    lastEpisode: nextLastEpisode,
    episodes: prevEpisodes,
    updatedAt: Math.max(existing?.updatedAt || 0, epProgress.updatedAt),
  };

  const nextSeries: Record<string, SharedSeriesHistoryRecord> = {
    ...store.series,
    [seriesId]: nextRecord,
  };

  // Cap total series records by most recently watched
  const allSeries = Object.entries(nextSeries);
  if (allSeries.length > MAX_SERIES_RECORDS) {
    allSeries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
    const capped: Record<string, SharedSeriesHistoryRecord> = {};
    for (const [k, v] of allSeries.slice(0, MAX_SERIES_RECORDS)) {
      capped[k] = v;
    }
    return {series: capped};
  }

  return {series: nextSeries};
}

function seedFromLegacyAccountLibraries(
  serverScope: string,
  initial: StoredServerSeriesHistory,
): {store: StoredServerSeriesHistory; changed: boolean} {
  if (!serverScope || serverScope === 'demo' || serverScope.startsWith('fallback:')) {
    return {store: initial, changed: false};
  }

  let current = initial;
  let changed = false;

  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (!key || !key.startsWith(LEGACY_LIBRARY_PREFIX)) continue;

      const scopePart = key.slice(LEGACY_LIBRARY_PREFIX.length);
      const firstColon = scopePart.indexOf(':');
      const lastColon = scopePart.lastIndexOf(':');
      if (firstColon === -1 || lastColon <= firstColon) continue;

      const rawHost = scopePart.slice(firstColon + 1, lastColon);
      if (normalizeServerDns(rawHost) !== serverScope) continue;

      const rawValue = window.localStorage.getItem(key);
      if (!rawValue) continue;
      const parsed = JSON.parse(rawValue) as {history?: ContinueWatchingEntry[]};
      if (!Array.isArray(parsed?.history)) continue;

      for (const entry of parsed.history) {
        if (
          entry?.mediaType !== 'series' ||
          !entry.seriesId ||
          !entry.episodeId
        ) {
          continue;
        }
        const existingRec = current.series[entry.seriesId];
        const existingEp = existingRec?.episodes?.[entry.episodeId];
        if (!existingEp || (entry.updatedAt || 0) > existingEp.updatedAt) {
          current = mergeEpisodeIntoStore(current, {
            seriesId: entry.seriesId,
            seriesTitle: entry.title,
            episodeId: entry.episodeId,
            seasonNumber: entry.seasonNumber || 1,
            episodeNumber: entry.episodeNumber || 1,
            episodeTitle: entry.episodeTitle,
            positionSeconds: entry.positionSeconds || 0,
            durationSeconds: entry.durationSeconds || 0,
            updatedAt: entry.updatedAt || Date.now(),
          });
          changed = true;
        }
      }
    }
  } catch {
    // Ignore malformed legacy entries or storage access errors
  }

  return {store: current, changed};
}

function writeServerSeriesHistory(
  serverScope: string,
  data: StoredServerSeriesHistory,
) {
  try {
    window.localStorage.setItem(getStorageKey(serverScope), JSON.stringify(data));
  } catch {
    // Ignore storage quota errors cleanly
  }
}

function readServerSeriesHistory(serverScope: string): StoredServerSeriesHistory {
  let base: StoredServerSeriesHistory = {series: {}};
  try {
    const raw = window.localStorage.getItem(getStorageKey(serverScope));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StoredServerSeriesHistory>;
      if (parsed?.series && typeof parsed.series === 'object') {
        base = {series: parsed.series};
      }
    }
  } catch {
    base = {series: {}};
  }

  const seeded = seedFromLegacyAccountLibraries(serverScope, base);
  if (seeded.changed) {
    writeServerSeriesHistory(serverScope, seeded.store);
  }
  return seeded.store;
}

function findSeriesRecord(
  store: StoredServerSeriesHistory,
  seriesId: string,
  seriesTitle: string,
): SharedSeriesHistoryRecord | undefined {
  const direct = store.series[seriesId];
  if (direct) return direct;

  const normTitle = normalizeTitleKey(seriesTitle);
  if (!normTitle) return undefined;

  let best: SharedSeriesHistoryRecord | undefined;
  for (const record of Object.values(store.series)) {
    if (record.normalizedTitle === normTitle) {
      if (!best || record.updatedAt > best.updatedAt) {
        best = record;
      }
    }
  }
  return best;
}

function matchEpisodeInList(
  allEpisodes: EpisodeItem[],
  progress: {
    episodeId?: string;
    seasonNumber?: number;
    episodeNumber?: number;
    episodeTitle?: string;
  },
): EpisodeItem | undefined {
  if (allEpisodes.length === 0) return undefined;

  if (progress.episodeId) {
    const byId = allEpisodes.find((e) => e.id === progress.episodeId);
    if (byId) return byId;
  }

  if (
    typeof progress.seasonNumber === 'number' &&
    typeof progress.episodeNumber === 'number'
  ) {
    const bySeasonEp = allEpisodes.find(
      (e) =>
        e.seasonNumber === progress.seasonNumber &&
        e.episodeNumber === progress.episodeNumber,
    );
    if (bySeasonEp) return bySeasonEp;
  }

  const cleanTargetTitle = normalizeTitleKey(
    stripEpisodePrefix(progress.episodeTitle),
  );
  if (cleanTargetTitle) {
    const byTitle = allEpisodes.find(
      (e) => normalizeTitleKey(e.title) === cleanTargetTitle,
    );
    if (byTitle) return byTitle;
  }

  return undefined;
}

export function useServerSeriesHistory(serverScope: string) {
  const [store, setStore] = useState<StoredServerSeriesHistory>(() =>
    readServerSeriesHistory(serverScope),
  );

  useEffect(() => {
    setStore(readServerSeriesHistory(serverScope));
  }, [serverScope]);

  const recordSeriesEpisodeProgress = useCallback(
    (input: {
      seriesId: string;
      seriesTitle: string;
      episodeId: string;
      seasonNumber: number;
      episodeNumber: number;
      episodeTitle?: string;
      positionSeconds: number;
      durationSeconds: number;
      updatedAt?: number;
    }) => {
      const timestamp = input.updatedAt || Date.now();
      setStore((prev) => {
        const next = mergeEpisodeIntoStore(prev, {
          ...input,
          updatedAt: timestamp,
        });
        writeServerSeriesHistory(serverScope, next);
        return next;
      });
    },
    [serverScope],
  );

  const getStoppedEpisodeForSeries = useCallback(
    (
      series: {id: string; title: string},
      allEpisodes: EpisodeItem[],
      fallbackEntry?: ContinueWatchingEntry,
    ): ResolvedStoppedEpisode | null => {
      const record = findSeriesRecord(store, series.id, series.title);
      const sharedLast = record?.lastEpisode;

      let chosen:
        | {
            episodeId?: string;
            seasonNumber?: number;
            episodeNumber?: number;
            episodeTitle?: string;
            positionSeconds: number;
            durationSeconds: number;
            updatedAt: number;
          }
        | undefined;

      if (sharedLast && fallbackEntry?.episodeId) {
        chosen =
          fallbackEntry.updatedAt > sharedLast.updatedAt
            ? fallbackEntry
            : sharedLast;
      } else {
        chosen = sharedLast || (fallbackEntry?.episodeId ? fallbackEntry : undefined);
      }

      if (!chosen) return null;

      const matched = matchEpisodeInList(allEpisodes, chosen);
      if (!matched) return null;

      return {
        episode: matched,
        positionSeconds: chosen.positionSeconds || 0,
        durationSeconds: chosen.durationSeconds || 0,
        updatedAt: chosen.updatedAt || 0,
      };
    },
    [store],
  );

  const getEpisodeSavedProgress = useCallback(
    (
      series: {id: string; title: string},
      episode: EpisodeItem,
    ): SharedEpisodeProgress | undefined => {
      const record = findSeriesRecord(store, series.id, series.title);
      if (!record) return undefined;

      if (record.episodes[episode.id]) {
        return record.episodes[episode.id];
      }

      for (const epProgress of Object.values(record.episodes)) {
        if (
          epProgress.seasonNumber === episode.seasonNumber &&
          epProgress.episodeNumber === episode.episodeNumber
        ) {
          return epProgress;
        }
      }

      return undefined;
    },
    [store],
  );

  return {
    recordSeriesEpisodeProgress,
    getStoppedEpisodeForSeries,
    getEpisodeSavedProgress,
  };
}
