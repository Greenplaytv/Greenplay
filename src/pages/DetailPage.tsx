import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Bookmark,
  Check,
  Eye,
  Play,
  RotateCcw,
} from 'lucide-react';
import {HorizontalCarousel} from '../components/HorizontalCarousel';
import {MediaCard} from '../components/MediaCard';
import {MediaImage} from '../components/MediaImage';
import {HeroSkeleton} from '../components/Skeletons';
import {getDemoItemDetail} from '../data/demoCatalog';
import type {
  ResolvedStoppedEpisode,
  SharedEpisodeProgress,
} from '../hooks/useServerSeriesHistory';
import {fetchItemDetail} from '../services/iptvApi';
import type {
  ContinueWatchingEntry,
  EpisodeItem,
  MediaItem,
  SeriesDetail,
} from '../types/catalog';

interface DetailPageProps {
  mediaType: 'movie' | 'series';
  mediaId: string;
  isDemoMode: boolean;
  isFavorite: (type: MediaItem['type'], id: string) => boolean;
  onToggleFavorite: (item: MediaItem) => void;
  getSavedPosition: (key: string) => ContinueWatchingEntry | undefined;
  getStoppedEpisode?: (
    series: {id: string; title: string},
    allEpisodes: EpisodeItem[],
    fallbackEntry?: ContinueWatchingEntry,
  ) => ResolvedStoppedEpisode | null;
  getEpisodeSavedProgress?: (
    series: {id: string; title: string},
    episode: EpisodeItem,
  ) => SharedEpisodeProgress | undefined;
  onPlayMovie: (movie: MediaItem, resumeAtSeconds?: number) => void;
  onPlayEpisode: (
    series: SeriesDetail,
    episode: EpisodeItem,
    allEpisodes: EpisodeItem[],
    resumeAtSeconds?: number,
  ) => void;
  onSelectRelated: (item: MediaItem) => void;
  onBack: () => void;
}

function formatResumeHint(totalSeconds: number): string {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const rem = sec % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

export const DetailPage: React.FC<DetailPageProps> = ({
  mediaType,
  mediaId,
  isDemoMode,
  isFavorite,
  onToggleFavorite,
  getSavedPosition,
  getStoppedEpisode,
  getEpisodeSavedProgress,
  onPlayMovie,
  onPlayEpisode,
  onSelectRelated,
  onBack,
}) => {
  const [item, setItem] = useState<MediaItem | SeriesDetail | null>(null);
  const [related, setRelated] = useState<MediaItem[]>([]);
  const [selectedSeason, setSelectedSeason] = useState<number>(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const getSavedPositionRef = useRef(getSavedPosition);
  const getStoppedEpisodeRef = useRef(getStoppedEpisode);
  getSavedPositionRef.current = getSavedPosition;
  getStoppedEpisodeRef.current = getStoppedEpisode;

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = isDemoMode
          ? getDemoItemDetail(mediaType, mediaId)
          : await fetchItemDetail(mediaType, mediaId);
        if (!active) return;
        if (!res) {
          setError('Conteúdo não encontrado.');
          return;
        }
        setItem(res.item);
        setRelated(res.related);
        if (res.item.type === 'series' && 'seasons' in res.item && res.item.seasons.length > 0) {
          const loadedSeries = res.item as SeriesDetail;
          const loadedEpisodes = loadedSeries.seasons.flatMap((s) => s.episodes);
          const legacySaved = getSavedPositionRef.current(`series:${loadedSeries.id}`);
          const resolved = getStoppedEpisodeRef.current?.(
            loadedSeries,
            loadedEpisodes,
            legacySaved,
          );
          setSelectedSeason(
            resolved?.episode.seasonNumber ?? loadedSeries.seasons[0].seasonNumber,
          );
        }
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Erro ao carregar detalhes.');
      } finally {
        if (active) setLoading(false);
      }
    };
    load();
    return () => {
      active = false;
    };
  }, [mediaType, mediaId, isDemoMode, reloadTick]);

  const seriesDetail = item && 'seasons' in item ? (item as SeriesDetail) : null;
  const allEpisodes = useMemo(
    () => (seriesDetail ? seriesDetail.seasons.flatMap((s) => s.episodes) : []),
    [seriesDetail],
  );
  const activeSeason = useMemo(
    () =>
      seriesDetail?.seasons.find((s) => s.seasonNumber === selectedSeason) ||
      seriesDetail?.seasons[0],
    [seriesDetail, selectedSeason],
  );

  const savedSeriesEntry =
    item?.type === 'series' ? getSavedPosition(`series:${item.id}`) : undefined;

  const stoppedEpisodeInfo = useMemo<ResolvedStoppedEpisode | null>(() => {
    if (!seriesDetail) return null;
    if (getStoppedEpisode) {
      return getStoppedEpisode(seriesDetail, allEpisodes, savedSeriesEntry);
    }
    if (savedSeriesEntry?.episodeId) {
      const matched = allEpisodes.find((e) => e.id === savedSeriesEntry.episodeId);
      if (matched) {
        return {
          episode: matched,
          positionSeconds: savedSeriesEntry.positionSeconds,
          durationSeconds: savedSeriesEntry.durationSeconds,
          updatedAt: savedSeriesEntry.updatedAt,
        };
      }
    }
    return null;
  }, [seriesDetail, allEpisodes, savedSeriesEntry, getStoppedEpisode]);

  if (loading) {
    return <HeroSkeleton />;
  }

  if (error || !item) {
    return (
      <div className="max-w-lg mx-auto px-4 py-20 text-center animate-cineva-in">
        <div className="rounded-[24px] border border-white/[0.08] bg-[#0A0F0D] p-8 shadow-2xl">
          <div className="mx-auto mb-4 h-12 w-12 rounded-2xl border border-red-500/30 bg-red-500/10 flex items-center justify-center">
            <AlertCircle className="h-6 w-6 text-red-400" />
          </div>
          <h2 className="font-display text-xl font-semibold text-[#F5F7F5]">
            Conteúdo indisponível
          </h2>
          <p className="mt-2 text-sm text-[#A7B3AB] leading-relaxed">{error || 'Item não localizado.'}</p>
          <div className="mt-6 flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => setReloadTick((t) => t + 1)}
              className="min-h-[46px] inline-flex items-center gap-2 px-5 py-2.5 rounded-[14px] bg-[var(--cineva-accent)] hover:bg-[var(--cineva-accent-light)] text-[var(--cineva-on-accent)] font-semibold text-sm transition-colors cursor-pointer"
            >
              <RotateCcw className="h-4 w-4" />
              <span>Tentar novamente</span>
            </button>
            <button
              type="button"
              onClick={onBack}
              className="min-h-[46px] px-5 py-2.5 rounded-[14px] border border-white/[0.14] bg-[#121A16] hover:bg-[#17221D] text-[#F5F7F5] text-sm font-medium transition-colors cursor-pointer"
            >
              Voltar
            </button>
          </div>
        </div>
      </div>
    );
  }

  const savedMovieEntry =
    item.type === 'movie' ? getSavedPosition(`movie:${item.id}`) : undefined;

  const fav = isFavorite(item.type, item.id);

  const metaParts = [
    item.isDemo ? 'Demonstração' : item.type === 'series' ? 'Série' : 'Filme',
    item.year,
    item.rating && Number(item.rating) > 0 ? `★ ${item.rating}` : undefined,
    item.genres.slice(0, 3).join(', '),
    item.duration,
  ].filter(Boolean);

  const handlePrimaryPlay = () => {
    if (seriesDetail) {
      const targetEp = stoppedEpisodeInfo?.episode || allEpisodes[0];
      if (targetEp) {
        onPlayEpisode(
          seriesDetail,
          targetEp,
          allEpisodes,
          stoppedEpisodeInfo?.episode.id === targetEp.id
            ? stoppedEpisodeInfo.positionSeconds
            : undefined,
        );
      }
      return;
    }
    onPlayMovie(item, savedMovieEntry?.positionSeconds);
  };

  return (
    <div className="pb-16 animate-cineva-fade">
      {/* Banner Backdrop */}
      <div className="relative w-full min-h-[460px] sm:min-h-[540px] overflow-hidden bg-[#050807]">
        <MediaImage
          src={item.banner || item.poster}
          alt={item.title}
          fallbackType={item.type}
          priority
          className="absolute inset-0 w-full h-full object-cover opacity-55"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-[#050807] via-[#050807]/75 to-black/40" />
        <div className="absolute inset-0 bg-gradient-to-r from-[#050807] via-[#050807]/75 to-transparent" />
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_15%_80%,rgba(var(--cineva-accent-rgb),0.08),transparent_45%)]" />

        <div className="relative z-10 max-w-[1440px] mx-auto px-4 sm:px-8 lg:px-12 pt-6 pb-10 sm:pb-14">
          <button
            type="button"
            onClick={onBack}
            className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-[14px] border border-white/[0.1] bg-[#121A16]/80 hover:bg-[#18221D] backdrop-blur-md text-sm font-medium text-[#F5F7F5] transition-colors mb-8 cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Voltar</span>
          </button>

          <div className="flex flex-col md:flex-row gap-6 sm:gap-8 items-start md:items-end">
            <div className="w-36 sm:w-48 lg:w-56 aspect-[2/3] rounded-[18px] overflow-hidden border border-white/[0.1] bg-[#121A16] shadow-[0_24px_48px_-12px_rgba(0,0,0,0.9)] shrink-0">
              <MediaImage
                src={item.poster}
                alt={item.title}
                fallbackType={item.type}
                priority
                className="w-full h-full object-cover"
              />
            </div>

            <div className="flex-1 min-w-0 max-w-2xl">
              {/* Unboxed Metadata */}
              <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm font-medium text-[var(--cineva-accent-light)] mb-3 tabular-nums">
                {metaParts.map((part, idx) => (
                  <React.Fragment key={`${part}-${idx}`}>
                    {idx > 0 && (
                      <span className="text-[#A7B3AB]/60" aria-hidden="true">
                        ·
                      </span>
                    )}
                    <span>{part}</span>
                  </React.Fragment>
                ))}
              </div>

              <h1 className="font-display text-2xl sm:text-4xl lg:text-5xl font-bold tracking-tight text-[#F5F7F5] leading-[1.08] [text-wrap:balance]">
                {item.title}
              </h1>

              <p className="mt-4 text-sm sm:text-base text-[#D1DCD5] leading-relaxed">
                {item.description || 'Nenhuma sinopse detalhada fornecida pelo catálogo.'}
              </p>

              <div className="mt-7 flex flex-wrap items-center gap-3.5">
                <button
                  type="button"
                  onClick={handlePrimaryPlay}
                  className="min-h-[48px] inline-flex items-center justify-center gap-2.5 px-7 py-3 rounded-[16px] bg-gradient-to-r from-[var(--cineva-accent)] to-[var(--cineva-accent-strong)] hover:from-[var(--cineva-accent-light)] hover:to-[var(--cineva-accent)] active:scale-[0.98] text-[var(--cineva-on-accent)] font-semibold text-sm sm:text-base shadow-[0_14px_28px_-10px_rgba(var(--cineva-accent-rgb),0.5)] transition-all duration-200 cursor-pointer"
                >
                  <Play className="h-[18px] w-[18px] fill-current shrink-0" />
                  <span>
                    {savedMovieEntry || stoppedEpisodeInfo ? 'Retomar reprodução' : 'Assistir'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => onToggleFavorite(item)}
                  className={`min-h-[48px] inline-flex items-center justify-center gap-2 px-6 py-3 rounded-[16px] border text-sm sm:text-base font-medium backdrop-blur-md transition-all duration-200 cursor-pointer ${
                    fav
                      ? 'border-[rgba(var(--cineva-accent-rgb),0.5)] bg-[rgba(var(--cineva-accent-rgb),0.15)] text-[var(--cineva-accent-light)]'
                      : 'border-white/[0.16] bg-[#121A16]/75 hover:bg-[#121A16] text-[#F5F7F5]'
                  }`}
                >
                  {fav ? <Check className="h-[18px] w-[18px]" /> : <Bookmark className="h-[18px] w-[18px]" />}
                  <span>{fav ? 'Na minha lista' : 'Adicionar à minha lista'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Seasons & Episodes Section (for Series) */}
      {seriesDetail && (
        <section className="max-w-[1440px] mx-auto px-4 sm:px-8 lg:px-12 mt-8">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-white/[0.08]">
            <h2 className="font-display text-xl font-semibold text-[#F5F7F5]">
              Temporadas e episódios
            </h2>

            {seriesDetail.seasons.length > 0 && (
              <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-1">
                {seriesDetail.seasons.map((season) => {
                  const active = season.seasonNumber === activeSeason?.seasonNumber;
                  return (
                    <button
                      key={season.seasonNumber}
                      type="button"
                      onClick={() => setSelectedSeason(season.seasonNumber)}
                      className={`min-h-[42px] px-4 py-2 rounded-[14px] text-xs sm:text-sm whitespace-nowrap shrink-0 transition-all duration-200 cursor-pointer ${
                        active
                          ? 'bg-[var(--cineva-accent)] text-[var(--cineva-on-accent)] font-semibold shadow-[0_6px_16px_-6px_rgba(var(--cineva-accent-rgb),0.55)]'
                          : 'bg-[#121A16] border border-white/[0.08] text-[#A7B3AB] hover:text-[#F5F7F5] hover:border-white/[0.18] font-medium'
                      }`}
                    >
                      {season.name}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {!activeSeason || activeSeason.episodes.length === 0 ? (
            <div className="mt-6 rounded-[20px] border border-white/[0.08] bg-[#0A0F0D] p-8 text-center">
              <p className="text-sm text-[#A7B3AB]">
                Nenhum episódio listado para esta série no catálogo conectado.
              </p>
            </div>
          ) : (
            <div className="mt-6 grid grid-cols-1 md:grid-cols-2 gap-4">
              {activeSeason.episodes.map((ep) => {
                const isLastStopped = stoppedEpisodeInfo?.episode.id === ep.id;
                const sharedEpProgress = !isLastStopped
                  ? getEpisodeSavedProgress?.(seriesDetail, ep)
                  : undefined;

                const effectivePositionSeconds = isLastStopped
                  ? stoppedEpisodeInfo.positionSeconds
                  : sharedEpProgress?.positionSeconds;
                const effectiveDurationSeconds = isLastStopped
                  ? stoppedEpisodeInfo.durationSeconds
                  : sharedEpProgress?.durationSeconds || 0;

                const progressPct =
                  effectivePositionSeconds && effectiveDurationSeconds > 0
                    ? Math.round(
                        (effectivePositionSeconds / effectiveDurationSeconds) * 100,
                      )
                    : 0;

                const openThisEpisode = () => {
                  const matchedEp =
                    allEpisodes.find((candidate) => candidate.id === ep.id) || ep;
                  onPlayEpisode(
                    seriesDetail,
                    matchedEp,
                    allEpisodes,
                    effectivePositionSeconds && effectivePositionSeconds > 0
                      ? effectivePositionSeconds
                      : undefined,
                  );
                };

                return (
                  <div
                    key={ep.id}
                    role="button"
                    tabIndex={0}
                    onClick={openThisEpisode}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openThisEpisode();
                      }
                    }}
                    className={`group text-left flex gap-3 sm:gap-4 p-3 sm:p-3.5 rounded-[16px] border transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] ${
                      isLastStopped
                        ? 'bg-[#121A16] border-[rgba(var(--cineva-accent-rgb),0.4)] shadow-[0_12px_28px_-14px_rgba(var(--cineva-accent-rgb),0.25)]'
                        : 'bg-[#121A16] border-white/[0.08] hover:border-[rgba(var(--cineva-accent-rgb),0.45)] hover:bg-[#16201B]'
                    }`}
                  >
                    <div className="relative w-28 sm:w-40 aspect-video rounded-[12px] overflow-hidden bg-[#0A0F0D] border border-white/[0.06] shrink-0">
                      <MediaImage
                        src={ep.thumbnail || seriesDetail.banner || seriesDetail.poster}
                        alt={ep.title}
                        fallbackType="series"
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                      />
                      <div className="absolute inset-0 bg-black/35 flex items-center justify-center opacity-85 group-hover:opacity-100 transition-opacity">
                        <span className="h-9 w-9 rounded-full bg-[rgba(var(--cineva-accent-rgb),0.95)] text-[var(--cineva-on-accent)] flex items-center justify-center shadow-lg">
                          <Play className="h-4 w-4 fill-current ml-0.5" />
                        </span>
                      </div>
                      {progressPct > 0 && (
                        <div className="absolute bottom-0 left-0 right-0 h-1.5 bg-black/55">
                          <div
                            className="h-full bg-gradient-to-r from-[var(--cineva-accent)] to-[var(--cineva-accent-light)]"
                            style={{width: `${Math.min(100, progressPct)}%`}}
                          />
                        </div>
                      )}
                    </div>

                    <div className="flex-1 min-w-0 py-0.5">
                      <div className="flex items-center justify-between gap-2 text-xs text-[var(--cineva-accent-light)] font-mono tabular-nums">
                        <span>
                          T{String(ep.seasonNumber).padStart(2, '0')} · E{String(ep.episodeNumber).padStart(2, '0')}
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          {isLastStopped && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openThisEpisode();
                              }}
                              onKeyDown={(e) => e.stopPropagation()}
                              title={
                                stoppedEpisodeInfo.positionSeconds > 0
                                  ? `Continuar de onde parei (${formatResumeHint(stoppedEpisodeInfo.positionSeconds)})`
                                  : 'Abrir episódio onde parei de assistir'
                              }
                              aria-label="Abrir episódio onde parei de assistir"
                              className="inline-flex items-center justify-center h-7 w-7 rounded-lg bg-[rgba(var(--cineva-accent-rgb),0.15)] border border-[rgba(var(--cineva-accent-rgb),0.4)] text-[var(--cineva-accent-light)] hover:bg-[rgba(var(--cineva-accent-rgb),0.3)] hover:text-[var(--cineva-accent-soft)] transition-colors cursor-pointer"
                            >
                              <Eye className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {ep.duration && (
                            <span className="text-[#A7B3AB]">{ep.duration}</span>
                          )}
                        </div>
                      </div>
                      <h3 className="mt-1 text-sm sm:text-base font-semibold text-[#F5F7F5] group-hover:text-[var(--cineva-accent-light)] transition-colors line-clamp-1">
                        {ep.title}
                      </h3>
                      {ep.description && (
                        <p className="mt-1 text-xs text-[#A7B3AB] line-clamp-2 leading-relaxed">
                          {ep.description}
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Related Content */}
      {related.length > 0 && (
        <div className="max-w-[1440px] mx-auto px-4 sm:px-8 lg:px-12 mt-12">
          <HorizontalCarousel title="Conteúdos relacionados">
            {related.map((rel) => (
              <div
                key={`rel-${rel.type}-${rel.id}`}
                className="w-[148px] sm:w-[174px] md:w-[192px] shrink-0 snap-start"
              >
                <MediaCard item={rel} onSelect={onSelectRelated} />
              </div>
            ))}
          </HorizontalCarousel>
        </div>
      )}
    </div>
  );
};
