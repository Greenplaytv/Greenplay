export type MediaType = 'movie' | 'series' | 'live';

export interface CategoryItem {
  id: string;
  name: string;
  type: MediaType;
}

export interface MediaItem {
  id: string;
  type: MediaType;
  title: string;
  description: string;
  poster: string;
  banner: string;
  genres: string[];
  categoryId: string;
  categoryName?: string;
  year?: string;
  duration?: string;
  durationSeconds?: number;
  rating?: string;
  streamUrl?: string;
  streamFormat?: 'hls' | 'mp4' | 'mkv' | 'ts' | 'unsupported';
  channelNumber?: number;
  imdbId?: string;
  tmdbId?: string;
  originalTitle?: string;
  isDemo?: boolean;
}

export interface EpisodeItem {
  id: string;
  seriesId: string;
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  description: string;
  duration?: string;
  durationSeconds?: number;
  thumbnail?: string;
  streamUrl?: string;
  streamFormat?: 'hls' | 'mp4' | 'mkv' | 'ts' | 'unsupported';
  isDemo?: boolean;
}

export interface SeasonGroup {
  seasonNumber: number;
  name: string;
  episodes: EpisodeItem[];
}

export interface SeriesDetail extends MediaItem {
  seasons: SeasonGroup[];
}

export interface ContinueWatchingEntry {
  key: string;
  mediaType: MediaType;
  mediaId: string;
  seriesId?: string;
  episodeId?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  episodeTitle?: string;
  title: string;
  poster: string;
  banner: string;
  positionSeconds: number;
  durationSeconds: number;
  updatedAt: number;
  isDemo?: boolean;
}

export interface AuthSessionInfo {
  authenticated: boolean;
  mode: 'xtream' | 'm3u' | 'demo';
  accountLabel: string;
  serverHost?: string;
  status?: string;
  expiresAt?: string;
  expiresAtTimestamp?: number;
  createdAtTimestamp?: number;
  isTrial?: boolean;
  maxConnections?: string;
  activeConnections?: string;
  capabilities: {
    live: boolean;
    movies: boolean;
    series: boolean;
  };
}

export interface SessionCheckResponse {
  authenticated: boolean;
  expired?: boolean;
  message?: string;
  session?: AuthSessionInfo;
}

export interface HomeCatalogResponse {
  featured: MediaItem | null;
  liveChannels: MediaItem[];
  popularMovies: MediaItem[];
  popularSeries: MediaItem[];
  recentlyAdded: MediaItem[];
  categories: {
    movies: CategoryItem[];
    series: CategoryItem[];
    live: CategoryItem[];
  };
}

export interface HomeSectionResponse {
  type: MediaType;
  categories: CategoryItem[];
  items: MediaItem[];
  recentlyAdded: MediaItem[];
}

export interface PaginatedCatalogResponse {
  items: MediaItem[];
  total: number;
  page: number;
  totalPages: number;
  hasMore?: boolean;
  categories: CategoryItem[];
  years: string[];
  genres: string[];
}

export interface GlobalSearchResponse {
  movies: MediaItem[];
  series: MediaItem[];
  live: MediaItem[];
  episodes: (EpisodeItem & { seriesTitle: string; seriesPoster: string })[];
}

export interface DetectedMediaCodecs {
  video?: string;
  audio?: string;
}

export interface PlaybackSourceResponse {
  streamUrl: string;
  streamFormat: 'hls' | 'mp4' | 'mkv' | 'ts' | 'unsupported';
  backupStreamUrl?: string;
  backupStreamFormat?: 'hls' | 'mp4' | 'mkv' | 'ts' | 'unsupported';
  detectedCodecs?: DetectedMediaCodecs;
}

export interface SubtitleTrack {
  id: string;
  label: string;
  language: string;
  url: string;
  isTranslated?: boolean;
  isHearingImpaired?: boolean;
  source?: string;
}

export type SubtitleFailureReason =
  | 'missing_key'
  | 'unidentified_title'
  | 'missing_episode'
  | 'no_pt_subtitle'
  | 'not_found'
  | 'rate_limit'
  | 'timeout'
  | 'api_error'
  | 'upstream_error';

export interface SubtitlesSearchResponse {
  ok: boolean;
  id?: string;
  season?: number;
  episode?: number;
  language?: string;
  tracks: SubtitleTrack[];
  cached?: boolean;
  reason?: SubtitleFailureReason;
  upstreamStatus?: number;
  detail?: string;
}

export interface SeasonSubtitlesResponse {
  ok: boolean;
  id?: string;
  season?: number;
  language?: string;
  episodes: Record<string, SubtitleTrack[]>;
  mode?: 'pack' | 'individual' | 'cached';
  preparedEpisodes?: number[];
  totalEpisodes?: number;
  retryAfterSec?: number;
  cached?: boolean;
  reason?: SubtitleFailureReason;
  upstreamStatus?: number;
  detail?: string;
}

export interface PlayerTarget {
  mediaType: MediaType;
  id: string;
  title: string;
  originalTitle?: string;
  subtitle?: string;
  poster: string;
  banner: string;
  year?: string;
  imdbId?: string;
  tmdbId?: string;
  streamUrl?: string;
  streamFormat?: 'hls' | 'mp4' | 'mkv' | 'ts' | 'unsupported';
  backupStreamUrl?: string;
  backupStreamFormat?: 'hls' | 'mp4' | 'mkv' | 'ts' | 'unsupported';
  detectedCodecs?: DetectedMediaCodecs;
  isDemo?: boolean;
  seriesId?: string;
  episodeId?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  episodesQueue?: EpisodeItem[];
  channelsQueue?: MediaItem[];
  resumeAtSeconds?: number;
}
