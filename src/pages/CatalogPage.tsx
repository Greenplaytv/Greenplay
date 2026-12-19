import React, {useEffect, useState} from 'react';
import {AlertCircle, Film, RotateCcw, Search, Tv} from 'lucide-react';
import {MediaCard} from '../components/MediaCard';
import {GridSkeleton} from '../components/Skeletons';
import {getDemoCatalogPage} from '../data/demoCatalog';
import {fetchCatalogPage} from '../services/iptvApi';
import type {MediaItem, PaginatedCatalogResponse} from '../types/catalog';
import {formatCategoryLabel} from '../utils/visualFormat';

interface CatalogPageProps {
  mediaType: 'movie' | 'series';
  isDemoMode: boolean;
  initialCategoryId?: string;
  onSelectItem: (item: MediaItem) => void;
}

export const CatalogPage: React.FC<CatalogPageProps> = ({
  mediaType,
  isDemoMode,
  initialCategoryId = 'all',
  onSelectItem,
}) => {
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [categoryId, setCategoryId] = useState(initialCategoryId);
  const [genre, setGenre] = useState('all');
  const [year, setYear] = useState('all');
  const [sort, setSort] = useState('default');
  const [page, setPage] = useState(1);

  const [data, setData] = useState<PaginatedCatalogResponse | null>(null);
  const [items, setItems] = useState<MediaItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    setCategoryId(initialCategoryId);
    setGenre('all');
    setYear('all');
    setSearchInput('');
    setDebouncedQuery('');
    setPage(1);
  }, [mediaType, initialCategoryId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput);
      setPage(1);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    let active = true;

    const load = async () => {
      if (page === 1) {
        setLoading(true);
        setItems([]);
      } else {
        setLoadingMore(true);
      }
      setError(null);

      try {
        const res = isDemoMode
          ? getDemoCatalogPage({
              type: mediaType,
              categoryId,
              q: debouncedQuery,
              genre,
              year,
              sort,
              page,
              limit: 36,
            })
          : await fetchCatalogPage({
              type: mediaType,
              categoryId,
              q: debouncedQuery,
              genre,
              year,
              sort,
              page,
              limit: 36,
            });

        if (!active) return;
        setData(res);
        setItems((prev) => (page === 1 ? res.items : [...prev, ...res.items]));
      } catch (err) {
        if (!active) return;
        setError(
          err instanceof Error
            ? err.message
            : 'Falha ao carregar o catálogo.',
        );
      } finally {
        if (active) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    };

    load();
    return () => {
      active = false;
    };
  }, [mediaType, isDemoMode, categoryId, debouncedQuery, genre, year, sort, page, reloadTick]);

  const title = mediaType === 'movie' ? 'Filmes' : 'Séries';
  const Icon = mediaType === 'movie' ? Film : Tv;

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-8 lg:px-12 py-4 sm:py-6 pb-12 sm:pb-16 animate-cineva-fade">
      {/* Page Header & Compact Filters */}
      <div className="flex flex-col gap-3 mb-5 sm:mb-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="flex items-baseline gap-3">
            <h1 className="font-display text-xl sm:text-3xl font-bold tracking-tight text-[#F5F7F5]">
              {title}
            </h1>
            {data && (
              <p className="text-xs sm:text-sm text-[#A7B3AB] tabular-nums">
                {data.total} {data.total === 1 ? 'título' : 'títulos'}
              </p>
            )}
          </div>
        </div>

        {/* Compact Filter Toolbar */}
        <div className="rounded-[16px] border border-white/[0.08] bg-[#0A0F0D] p-2.5 sm:p-3 space-y-2">
          <div className="grid grid-cols-2 sm:grid-cols-12 gap-2 sm:gap-2.5">
            <div className="relative col-span-2 sm:col-span-4 group">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#A7B3AB] group-focus-within:text-[var(--cineva-accent-light)] transition-colors pointer-events-none" />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={`Buscar ${mediaType === 'movie' ? 'filmes' : 'séries'} por título...`}
                className="w-full min-h-[40px] pl-9 pr-3 rounded-[12px] bg-[#121A16] border border-white/[0.1] hover:border-white/[0.2] focus:border-[var(--cineva-accent)] focus:ring-2 focus:ring-[rgba(var(--cineva-accent-rgb),0.25)] focus:outline-none text-xs sm:text-sm text-[#F5F7F5] placeholder:text-[#7F8E86] transition-all duration-150"
              />
            </div>

            <select
              aria-label="Filtrar por categoria"
              value={categoryId}
              onChange={(e) => {
                setCategoryId(e.target.value);
                setPage(1);
              }}
              className="col-span-1 sm:col-span-3 min-h-[40px] px-2.5 sm:px-3 rounded-[12px] bg-[#121A16] border border-white/[0.1] hover:border-white/[0.2] focus:border-[var(--cineva-accent)] focus:ring-2 focus:ring-[rgba(var(--cineva-accent-rgb),0.25)] focus:outline-none text-xs sm:text-sm text-[#F5F7F5] transition-all duration-150 cursor-pointer truncate"
            >
              <option value="all">Todas as categorias</option>
              {data?.categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {formatCategoryLabel(c.name)}
                </option>
              ))}
            </select>

            <select
              aria-label="Filtrar por gênero"
              value={genre}
              onChange={(e) => {
                setGenre(e.target.value);
                setPage(1);
              }}
              className="col-span-1 sm:col-span-2 lg:col-span-3 min-h-[40px] px-2.5 sm:px-3 rounded-[12px] bg-[#121A16] border border-white/[0.1] hover:border-white/[0.2] focus:border-[var(--cineva-accent)] focus:ring-2 focus:ring-[rgba(var(--cineva-accent-rgb),0.25)] focus:outline-none text-xs sm:text-sm text-[#F5F7F5] transition-all duration-150 cursor-pointer truncate"
            >
              <option value="all">Todos os gêneros</option>
              {data?.genres.map((g) => (
                <option key={g} value={g}>
                  {formatCategoryLabel(g)}
                </option>
              ))}
            </select>

            <div
              className={`col-span-2 sm:col-span-3 lg:col-span-2 grid gap-2 ${
                data && data.years.length > 0 ? 'grid-cols-2 lg:grid-cols-1' : 'grid-cols-1'
              }`}
            >
              {data && data.years.length > 0 && (
                <select
                  aria-label="Filtrar por ano"
                  value={year}
                  onChange={(e) => {
                    setYear(e.target.value);
                    setPage(1);
                  }}
                  className="min-h-[40px] px-2.5 rounded-[12px] bg-[#121A16] border border-white/[0.1] hover:border-white/[0.2] focus:border-[var(--cineva-accent)] focus:ring-2 focus:ring-[rgba(var(--cineva-accent-rgb),0.25)] focus:outline-none text-xs sm:text-sm text-[#F5F7F5] lg:hidden cursor-pointer"
                >
                  <option value="all">Ano</option>
                  {data.years.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              )}

              <select
                aria-label="Ordenar catálogo"
                value={sort}
                onChange={(e) => {
                  setSort(e.target.value);
                  setPage(1);
                }}
                className="min-h-[40px] px-2.5 sm:px-3 rounded-[12px] bg-[#121A16] border border-white/[0.1] hover:border-white/[0.2] focus:border-[var(--cineva-accent)] focus:ring-2 focus:ring-[rgba(var(--cineva-accent-rgb),0.25)] focus:outline-none text-xs sm:text-sm text-[#F5F7F5] transition-all duration-150 cursor-pointer truncate"
              >
                <option value="default">Ordenação padrão</option>
                <option value="recent">Mais recentes</option>
                <option value="title_asc">Título (A–Z)</option>
                <option value="title_desc">Título (Z–A)</option>
                <option value="year_desc">Ano (mais novos)</option>
              </select>
            </div>
          </div>

          {/* Desktop Year Filter Row when years exist */}
          {data && data.years.length > 0 && (
            <div className="hidden lg:flex items-center gap-1.5 overflow-x-auto no-scrollbar pt-2 border-t border-white/[0.06]">
              <span className="text-xs font-medium text-[#A7B3AB] mr-1 shrink-0">Ano:</span>
              <button
                type="button"
                onClick={() => {
                  setYear('all');
                  setPage(1);
                }}
                className={`min-h-[32px] px-3 rounded-[10px] text-xs font-medium transition-all duration-150 cursor-pointer shrink-0 ${
                  year === 'all'
                    ? 'bg-[var(--cineva-accent)] text-[var(--cineva-on-accent)] font-semibold'
                    : 'bg-[#121A16] text-[#A7B3AB] hover:text-[#F5F7F5] border border-white/[0.08]'
                }`}
              >
                Todos
              </button>
              {data.years.slice(0, 14).map((y) => (
                <button
                  key={y}
                  type="button"
                  onClick={() => {
                    setYear(y);
                    setPage(1);
                  }}
                  className={`min-h-[32px] px-3 rounded-[10px] text-xs font-mono tabular-nums transition-all duration-150 cursor-pointer shrink-0 ${
                    year === y
                      ? 'bg-[var(--cineva-accent)] text-[var(--cineva-on-accent)] font-semibold'
                      : 'bg-[#121A16] text-[#A7B3AB] hover:text-[#F5F7F5] border border-white/[0.08]'
                  }`}
                >
                  {y}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Content Grid */}
      {loading ? (
        <GridSkeleton count={18} />
      ) : error && items.length === 0 ? (
        <div className="py-16 text-center max-w-md mx-auto">
          <div className="rounded-[24px] border border-white/[0.08] bg-[#0A0F0D] p-8 shadow-2xl">
            <div className="mx-auto mb-4 h-12 w-12 rounded-2xl border border-red-500/30 bg-red-500/10 flex items-center justify-center">
              <AlertCircle className="h-6 w-6 text-red-400" />
            </div>
            <h2 className="font-display text-lg font-semibold text-[#F5F7F5]">
              Erro ao carregar {title.toLowerCase()}
            </h2>
            <p className="mt-2 text-sm text-[#A7B3AB] leading-relaxed">{error}</p>
            <button
              type="button"
              onClick={() => setReloadTick((t) => t + 1)}
              className="mt-6 min-h-[46px] inline-flex items-center gap-2 px-6 py-2.5 rounded-[14px] bg-[var(--cineva-accent)] hover:bg-[var(--cineva-accent-light)] text-[var(--cineva-on-accent)] font-semibold text-sm transition-colors duration-200 cursor-pointer"
            >
              <RotateCcw className="h-4 w-4" />
              <span>Tentar novamente</span>
            </button>
          </div>
        </div>
      ) : items.length === 0 ? (
        <div className="py-16 text-center max-w-md mx-auto">
          <div className="rounded-[24px] border border-white/[0.08] bg-[#0A0F0D] p-8">
            <div className="mx-auto mb-4 h-12 w-12 rounded-2xl border border-[rgba(var(--cineva-accent-rgb),0.25)] bg-[rgba(var(--cineva-accent-rgb),0.1)] flex items-center justify-center">
              <Icon className="h-6 w-6 text-[var(--cineva-accent-light)]" />
            </div>
            <h2 className="font-display text-lg font-semibold text-[#F5F7F5]">
              Nenhum título encontrado
            </h2>
            <p className="mt-2 text-sm text-[#A7B3AB] leading-relaxed">
              Tente ajustar sua busca ou remover alguns filtros ativos.
            </p>
          </div>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4 sm:gap-5">
            {items.map((item) => (
              <MediaCard
                key={`${item.type}-${item.id}`}
                item={item}
                onSelect={onSelectItem}
              />
            ))}
          </div>

          {error && items.length > 0 && (
            <div className="mt-8 flex flex-col items-center gap-2.5 text-center">
              <p className="text-sm text-red-300">{error}</p>
              <button
                type="button"
                onClick={() => setReloadTick((t) => t + 1)}
                className="min-h-[42px] inline-flex items-center gap-2 px-5 rounded-[14px] bg-[rgba(var(--cineva-accent-rgb),0.15)] hover:bg-[rgba(var(--cineva-accent-rgb),0.25)] text-[var(--cineva-accent-light)] text-xs font-semibold transition-colors cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Tentar carregar mais novamente</span>
              </button>
            </div>
          )}

          {!error && (data?.hasMore || (data && data.page < data.totalPages)) && (
            <div className="mt-10 flex flex-col items-center gap-2.5">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => setPage((p) => p + 1)}
                className="min-h-[48px] px-7 py-2.5 rounded-[16px] border border-[rgba(var(--cineva-accent-rgb),0.4)] bg-[#121A16] hover:bg-[rgba(var(--cineva-accent-rgb),0.15)] hover:border-[var(--cineva-accent-light)] text-[var(--cineva-accent-light)] text-sm font-semibold transition-all duration-200 cursor-pointer disabled:opacity-50"
              >
                {loadingMore ? 'Carregando...' : 'Carregar mais títulos'}
              </button>
              <span className="text-xs text-[#A7B3AB] tabular-nums">
                {data.hasMore && data.page >= data.totalPages
                  ? `Página ${data.page} · Mais categorias disponíveis`
                  : `Página ${data.page} de ${data.totalPages}`}
              </span>
            </div>
          )}
        </>
      )}
    </div>
  );
};
