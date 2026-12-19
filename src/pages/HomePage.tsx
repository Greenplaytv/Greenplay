import React from 'react';
import {AlertCircle, RotateCcw} from 'lucide-react';
import {HeroBanner} from '../components/HeroBanner';
import {HorizontalCarousel} from '../components/HorizontalCarousel';
import {MediaCard} from '../components/MediaCard';
import {HeroSkeleton, RowSkeleton} from '../components/Skeletons';
import {formatCategoryLabel} from '../utils/visualFormat';
import type {
  CategoryItem,
  ContinueWatchingEntry,
  HomeCatalogResponse,
  MediaItem,
  MediaType,
} from '../types/catalog';

interface HomePageProps {
  catalog: HomeCatalogResponse | null;
  sectionLoading: Record<MediaType, boolean>;
  sectionErrors: Record<MediaType, string | null>;
  onRetrySection: (type: MediaType) => void;
  onRetryAll: () => void;
  favorites: MediaItem[];
  history: ContinueWatchingEntry[];
  onPlayItem: (item: MediaItem) => void;
  onResumeHistory: (entry: ContinueWatchingEntry) => void;
  onOpenDetail: (item: MediaItem) => void;
  onNavigateCatalog: (type: MediaType, categoryId?: string) => void;
  onNavigateMyList: () => void;
}

export const HomePage: React.FC<HomePageProps> = ({
  catalog,
  sectionLoading,
  sectionErrors,
  onRetrySection,
  onRetryAll,
  favorites,
  history,
  onPlayItem,
  onResumeHistory,
  onOpenDetail,
  onNavigateCatalog,
  onNavigateMyList,
}) => {
  const anyLoading = sectionLoading.movie || sectionLoading.series || sectionLoading.live;
  const allErrored =
    !anyLoading &&
    !catalog &&
    Boolean(sectionErrors.movie || sectionErrors.series || sectionErrors.live);

  if (anyLoading && !catalog) {
    return (
      <div>
        <HeroSkeleton />
        <div className="max-w-[1440px] mx-auto px-4 sm:px-8 lg:px-12 py-10 space-y-10">
          <RowSkeleton />
          <RowSkeleton />
        </div>
      </div>
    );
  }

  if (allErrored) {
    return (
      <div className="max-w-lg mx-auto px-4 py-20 text-center animate-cineva-in">
        <div className="rounded-[24px] border border-white/[0.08] bg-[#0A0F0D] p-8 shadow-2xl">
          <div className="mx-auto mb-4 h-12 w-12 rounded-2xl border border-red-500/30 bg-red-500/10 flex items-center justify-center">
            <AlertCircle className="h-6 w-6 text-red-400" />
          </div>
          <h2 className="font-display text-xl font-semibold text-[#F5F7F5]">
            Não foi possível carregar o catálogo inicial
          </h2>
          <p className="mt-2 text-sm text-[#A7B3AB] leading-relaxed">
            {sectionErrors.movie || sectionErrors.series || sectionErrors.live}
          </p>
          <button
            type="button"
            onClick={onRetryAll}
            className="mt-6 min-h-[46px] inline-flex items-center gap-2 px-6 py-2.5 rounded-[14px] bg-[var(--cineva-accent)] hover:bg-[var(--cineva-accent-light)] text-[var(--cineva-on-accent)] font-semibold text-sm transition-colors duration-200 cursor-pointer"
          >
            <RotateCcw className="h-4 w-4" />
            <span>Tentar novamente</span>
          </button>
        </div>
      </div>
    );
  }

  if (!catalog) return null;

  const allCategories: CategoryItem[] = [
    ...catalog.categories.movies.slice(0, 6),
    ...catalog.categories.series.slice(0, 6),
    ...catalog.categories.live.slice(0, 4),
  ];

  const featuredList = [
    ...catalog.popularMovies.slice(1, 5),
    ...catalog.popularSeries.slice(0, 4),
  ];

  return (
    <div className="pb-16 animate-cineva-fade">
      {catalog.featured ? (
        <HeroBanner
          item={catalog.featured}
          onPlay={onPlayItem}
          onMoreInfo={onOpenDetail}
        />
      ) : (
        anyLoading && <HeroSkeleton />
      )}

      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 lg:px-12 pt-8 sm:pt-10 space-y-10 sm:space-y-12">
        {/* Continue Watching */}
        {history.length > 0 && (
          <HorizontalCarousel title="Continue assistindo">
            {history.map((entry) => {
              const pct =
                entry.durationSeconds > 0
                  ? Math.round((entry.positionSeconds / entry.durationSeconds) * 100)
                  : 15;
              const subtitle = entry.episodeTitle
                ? `T${entry.seasonNumber || 1} · E${entry.episodeNumber || 1} · ${entry.episodeTitle}`
                : 'Continuar reprodução';
              return (
                <div
                  key={entry.key}
                  className="w-[216px] sm:w-[256px] shrink-0 snap-start"
                >
                  <MediaCard
                    aspect="landscape"
                    item={{
                      id: entry.mediaId,
                      type: entry.mediaType,
                      title: entry.title,
                      description: '',
                      poster: entry.poster,
                      banner: entry.banner,
                      genres: [],
                      categoryId: '',
                      isDemo: entry.isDemo,
                    }}
                    progressPercent={pct}
                    subtitleOverride={subtitle}
                    onSelect={() => onResumeHistory(entry)}
                  />
                </div>
              );
            })}
          </HorizontalCarousel>
        )}

        {/* Em destaque */}
        {featuredList.length > 0 && (
          <HorizontalCarousel title="Em destaque">
            {featuredList.map((item) => (
              <div
                key={`feat-${item.type}-${item.id}`}
                className="w-[148px] sm:w-[174px] md:w-[192px] shrink-0 snap-start"
              >
                <MediaCard item={item} onSelect={onOpenDetail} />
              </div>
            ))}
          </HorizontalCarousel>
        )}

        {/* Filmes populares */}
        {sectionLoading.movie && catalog.popularMovies.length === 0 ? (
          <RowSkeleton />
        ) : sectionErrors.movie && catalog.popularMovies.length === 0 ? (
          <section className="rounded-[16px] border border-white/[0.08] bg-[#121A16] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <p className="text-sm text-[#A7B3AB]">
              Não foi possível carregar filmes: {sectionErrors.movie}
            </p>
            <button
              type="button"
              onClick={() => onRetrySection('movie')}
              className="min-h-[42px] px-4 rounded-[14px] bg-[rgba(var(--cineva-accent-rgb),0.15)] hover:bg-[rgba(var(--cineva-accent-rgb),0.25)] text-[var(--cineva-accent-light)] text-xs font-semibold shrink-0 transition-colors cursor-pointer"
            >
              Tentar novamente
            </button>
          </section>
        ) : (
          catalog.popularMovies.length > 0 && (
            <HorizontalCarousel
              title="Filmes populares"
              actionLabel="Ver todos"
              onAction={() => onNavigateCatalog('movie')}
            >
              {catalog.popularMovies.map((item) => (
                <div
                  key={`mov-${item.id}`}
                  className="w-[148px] sm:w-[174px] md:w-[192px] shrink-0 snap-start"
                >
                  <MediaCard item={item} onSelect={onOpenDetail} />
                </div>
              ))}
            </HorizontalCarousel>
          )
        )}

        {/* Séries populares */}
        {sectionLoading.series && catalog.popularSeries.length === 0 ? (
          <RowSkeleton />
        ) : sectionErrors.series && catalog.popularSeries.length === 0 ? (
          <section className="rounded-[16px] border border-white/[0.08] bg-[#121A16] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <p className="text-sm text-[#A7B3AB]">
              Não foi possível carregar séries: {sectionErrors.series}
            </p>
            <button
              type="button"
              onClick={() => onRetrySection('series')}
              className="min-h-[42px] px-4 rounded-[14px] bg-[rgba(var(--cineva-accent-rgb),0.15)] hover:bg-[rgba(var(--cineva-accent-rgb),0.25)] text-[var(--cineva-accent-light)] text-xs font-semibold shrink-0 transition-colors cursor-pointer"
            >
              Tentar novamente
            </button>
          </section>
        ) : (
          catalog.popularSeries.length > 0 && (
            <HorizontalCarousel
              title="Séries populares"
              actionLabel="Ver todas"
              onAction={() => onNavigateCatalog('series')}
            >
              {catalog.popularSeries.map((item) => (
                <div
                  key={`ser-${item.id}`}
                  className="w-[148px] sm:w-[174px] md:w-[192px] shrink-0 snap-start"
                >
                  <MediaCard item={item} onSelect={onOpenDetail} />
                </div>
              ))}
            </HorizontalCarousel>
          )
        )}

        {/* Adicionados recentemente */}
        {catalog.recentlyAdded.length > 0 && (
          <HorizontalCarousel title="Adicionados recentemente">
            {catalog.recentlyAdded.map((item) => (
              <div
                key={`rec-${item.type}-${item.id}`}
                className="w-[148px] sm:w-[174px] md:w-[192px] shrink-0 snap-start"
              >
                <MediaCard item={item} onSelect={onOpenDetail} />
              </div>
            ))}
          </HorizontalCarousel>
        )}

        {/* Minha lista */}
        {favorites.length > 0 && (
          <HorizontalCarousel
            title="Minha lista"
            actionLabel="Abrir lista"
            onAction={onNavigateMyList}
          >
            {favorites.slice(0, 14).map((item) => (
              <div
                key={`fav-${item.type}-${item.id}`}
                className="w-[148px] sm:w-[174px] md:w-[192px] shrink-0 snap-start"
              >
                <MediaCard
                  item={item}
                  onSelect={(selected) =>
                    selected.type === 'live'
                      ? onPlayItem(selected)
                      : onOpenDetail(selected)
                  }
                />
              </div>
            ))}
          </HorizontalCarousel>
        )}

        {/* TV ao vivo */}
        {sectionLoading.live && catalog.liveChannels.length === 0 ? (
          <RowSkeleton />
        ) : sectionErrors.live && catalog.liveChannels.length === 0 ? (
          <section className="rounded-[16px] border border-white/[0.08] bg-[#121A16] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <p className="text-sm text-[#A7B3AB]">
              Não foi possível carregar canais ao vivo: {sectionErrors.live}
            </p>
            <button
              type="button"
              onClick={() => onRetrySection('live')}
              className="min-h-[42px] px-4 rounded-[14px] bg-[rgba(var(--cineva-accent-rgb),0.15)] hover:bg-[rgba(var(--cineva-accent-rgb),0.25)] text-[var(--cineva-accent-light)] text-xs font-semibold shrink-0 transition-colors cursor-pointer"
            >
              Tentar novamente
            </button>
          </section>
        ) : (
          catalog.liveChannels.length > 0 && (
            <HorizontalCarousel
              title="TV ao vivo"
              actionLabel="Ver canais"
              onAction={() => onNavigateCatalog('live')}
            >
              {catalog.liveChannels.map((ch) => (
                <div
                  key={`live-${ch.id}`}
                  className="w-[196px] sm:w-[236px] shrink-0 snap-start"
                >
                  <MediaCard
                    aspect="landscape"
                    item={ch}
                    subtitleOverride={
                      ch.categoryName
                        ? `Ao vivo · ${formatCategoryLabel(ch.categoryName)}`
                        : 'Ao vivo'
                    }
                    onSelect={() => onPlayItem(ch)}
                  />
                </div>
              ))}
            </HorizontalCarousel>
          )
        )}

        {/* Categorias */}
        {allCategories.length > 0 && (
          <section>
            <h2 className="font-display text-lg sm:text-xl font-semibold tracking-tight text-[#F5F7F5] mb-3">
              Categorias
            </h2>
            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-1">
              {allCategories.map((cat) => (
                <button
                  key={`${cat.type}-${cat.id}`}
                  type="button"
                  onClick={() => onNavigateCatalog(cat.type, cat.id)}
                  className="min-h-[38px] px-3.5 py-1.5 rounded-[12px] border border-white/[0.08] bg-[#121A16] hover:border-[rgba(var(--cineva-accent-rgb),0.5)] hover:bg-[#17221D] text-xs font-medium text-[#D5DFD9] hover:text-[var(--cineva-accent-light)] whitespace-nowrap shrink-0 transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
                >
                  {formatCategoryLabel(cat.name)}
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
};
