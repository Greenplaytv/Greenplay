import React, {useEffect, useMemo, useState} from 'react';
import {
  AlertCircle,
  Heart,
  Play,
  Plug,
  Radio,
  RotateCcw,
  Search,
} from 'lucide-react';
import {MediaImage} from '../components/MediaImage';
import {GridSkeleton} from '../components/Skeletons';
import {fetchCatalogPage, fetchOwnerLivePlaylist} from '../services/iptvApi';
import type {CategoryItem, MediaItem} from '../types/catalog';
import {formatCategoryLabel} from '../utils/visualFormat';

interface LiveTVPageProps {
  isDemoMode: boolean;
  initialCategoryId?: string;
  isFavorite: (type: MediaItem['type'], id: string) => boolean;
  onToggleFavorite: (item: MediaItem) => void;
  onPlayChannel: (channel: MediaItem, allChannels: MediaItem[]) => void;
  onConnectIptv: () => void;
}

export const LiveTVPage: React.FC<LiveTVPageProps> = ({
  isDemoMode,
  initialCategoryId = 'all',
  isFavorite,
  onToggleFavorite,
  onPlayChannel,
  onConnectIptv,
}) => {
  const [channels, setChannels] = useState<MediaItem[]>([]);
  const [categories, setCategories] = useState<CategoryItem[]>([]);
  const [selectedCategory, setSelectedCategory] = useState(initialCategoryId);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    setSelectedCategory(initialCategoryId);
    setPage(1);
  }, [initialCategoryId]);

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
        setChannels([]);
      } else {
        setLoadingMore(true);
      }
      setError(null);

      try {
        if (isDemoMode) {
          const ownerRes = await fetchOwnerLivePlaylist();
          if (!active) return;
          if (!ownerRes.configured) {
            setChannels([]);
            setCategories([]);
            setTotalPages(1);
            setHasMore(false);
          } else {
            setCategories(ownerRes.categories);
            setChannels(ownerRes.channels);
            setTotalPages(1);
            setHasMore(false);
          }
        } else {
          const res = await fetchCatalogPage({
            type: 'live',
            categoryId: selectedCategory,
            q: debouncedQuery,
            page,
            limit: 48,
          });
          if (!active) return;
          setCategories(res.categories);
          setChannels((prev) => (page === 1 ? res.items : [...prev, ...res.items]));
          setTotalPages(res.totalPages);
          setHasMore(Boolean(res.hasMore));
        }
      } catch (err) {
        if (!active) return;
        setError(
          err instanceof Error
            ? err.message
            : 'Erro ao carregar canais de TV ao vivo.',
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
  }, [isDemoMode, selectedCategory, debouncedQuery, page, reloadTick]);

  const visibleChannels = useMemo(() => {
    if (!isDemoMode) return channels;
    return channels.filter((ch) => {
      const catOk = selectedCategory === 'all' || ch.categoryId === selectedCategory;
      const qOk =
        !debouncedQuery.trim() ||
        ch.title.toLowerCase().includes(debouncedQuery.trim().toLowerCase());
      return catOk && qOk;
    });
  }, [channels, isDemoMode, selectedCategory, debouncedQuery]);

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-8 lg:px-12 py-4 sm:py-6 pb-12 sm:pb-16 animate-cineva-fade">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 mb-4 sm:mb-5">
        <div>
          <h1 className="font-display text-xl sm:text-3xl font-bold tracking-tight text-[#F5F7F5]">
            TV ao vivo
          </h1>
          <p className="mt-0.5 text-xs sm:text-sm text-[#A7B3AB]">
            Canais organizados por categoria com troca rápida direto no player.
          </p>
        </div>

        {(channels.length > 0 || !isDemoMode) && (
          <div className="relative w-full sm:w-72 group">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#A7B3AB] group-focus-within:text-[var(--cineva-accent-light)] transition-colors pointer-events-none" />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Buscar canal..."
              className="w-full min-h-[40px] pl-9 pr-3.5 rounded-[12px] bg-[#121A16] border border-white/[0.1] hover:border-white/[0.2] focus:border-[var(--cineva-accent)] focus:ring-2 focus:ring-[rgba(var(--cineva-accent-rgb),0.25)] focus:outline-none text-xs sm:text-sm text-[#F5F7F5] placeholder:text-[#7F8E86] transition-all duration-150"
            />
          </div>
        )}
      </div>

      {/* Category Filter Strip */}
      {categories.length > 0 && (
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-3 mb-4 sm:mb-5 border-b border-white/[0.08]">
          <button
            type="button"
            onClick={() => {
              setSelectedCategory('all');
              setPage(1);
            }}
            className={`min-h-[38px] px-3.5 rounded-[12px] text-xs whitespace-nowrap shrink-0 transition-all duration-200 cursor-pointer ${
              selectedCategory === 'all'
                ? 'bg-[var(--cineva-accent)] text-[var(--cineva-on-accent)] font-semibold shadow-[0_6px_16px_-6px_rgba(var(--cineva-accent-rgb),0.55)]'
                : 'bg-[#121A16] border border-white/[0.08] text-[#A7B3AB] hover:text-[#F5F7F5] hover:border-white/[0.18] font-medium'
            }`}
          >
            Todos os canais
          </button>
          {categories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => {
                setSelectedCategory(cat.id);
                setPage(1);
              }}
              className={`min-h-[38px] px-3.5 rounded-[12px] text-xs whitespace-nowrap shrink-0 transition-all duration-200 cursor-pointer ${
                selectedCategory === cat.id
                  ? 'bg-[var(--cineva-accent)] text-[var(--cineva-on-accent)] font-semibold shadow-[0_6px_16px_-6px_rgba(var(--cineva-accent-rgb),0.55)]'
                  : 'bg-[#121A16] border border-white/[0.08] text-[#A7B3AB] hover:text-[#F5F7F5] hover:border-white/[0.18] font-medium'
              }`}
            >
              {formatCategoryLabel(cat.name)}
            </button>
          ))}
        </div>
      )}

      {loading ? (
        <GridSkeleton count={12} />
      ) : error && visibleChannels.length === 0 ? (
        <div className="py-16 text-center max-w-md mx-auto">
          <div className="rounded-[24px] border border-white/[0.08] bg-[#0A0F0D] p-8 shadow-2xl">
            <div className="mx-auto mb-4 h-12 w-12 rounded-2xl border border-red-500/30 bg-red-500/10 flex items-center justify-center">
              <AlertCircle className="h-6 w-6 text-red-400" />
            </div>
            <h2 className="font-display text-lg font-semibold text-[#F5F7F5]">
              Não foi possível carregar os canais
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
      ) : visibleChannels.length === 0 ? (
        /* Professional Unconfigured / Empty Live TV Screen */
        <div className="my-8 rounded-[24px] border border-white/[0.08] bg-[#0A0F0D] p-8 sm:p-12 text-center max-w-2xl mx-auto shadow-2xl">
          <div className="mx-auto mb-5 h-14 w-14 rounded-2xl border border-[rgba(var(--cineva-accent-rgb),0.3)] bg-[rgba(var(--cineva-accent-rgb),0.1)] flex items-center justify-center">
            <Radio className="h-7 w-7 text-[var(--cineva-accent-light)]" />
          </div>
          <h2 className="font-display text-xl sm:text-2xl font-semibold text-[#F5F7F5]">
            {isDemoMode
              ? 'Programação ao vivo ainda não conectada'
              : 'Nenhum canal encontrado nesta seleção'}
          </h2>
          <p className="mt-3 text-sm text-[#A7B3AB] leading-relaxed max-w-lg mx-auto">
            {isDemoMode
              ? 'O Cineva não exibe canais fictícios ou transmissões sem fonte legítima. Conecte suas credenciais IPTV (Xtream Codes ou lista M3U) ou configure uma playlist autorizada no servidor.'
              : 'Nenhum canal corresponde ao filtro ou busca informada.'}
          </p>
          {isDemoMode && (
            <button
              type="button"
              onClick={onConnectIptv}
              className="mt-6 min-h-[48px] inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-[16px] bg-gradient-to-r from-[var(--cineva-accent)] to-[var(--cineva-accent-strong)] hover:from-[var(--cineva-accent-light)] hover:to-[var(--cineva-accent)] text-[var(--cineva-on-accent)] font-semibold text-sm transition-all duration-200 cursor-pointer"
            >
              <Plug className="h-4 w-4" />
              <span>Conectar lista IPTV</span>
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {visibleChannels.map((ch) => {
              const fav = isFavorite('live', ch.id);
              return (
                <div
                  key={ch.id}
                  className="group flex items-center gap-3.5 p-3.5 rounded-[16px] bg-[#121A16] border border-white/[0.08] hover:border-[rgba(var(--cineva-accent-rgb),0.5)] hover:bg-[#16201B] shadow-[0_10px_24px_-14px_rgba(0,0,0,0.8)] transition-all duration-200"
                >
                  <button
                    type="button"
                    onClick={() => onPlayChannel(ch, visibleChannels)}
                    className="flex-1 min-w-0 flex items-center gap-3.5 text-left cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
                  >
                    <div className="h-14 w-20 rounded-[12px] overflow-hidden bg-[#0A0F0D] border border-white/[0.06] shrink-0 flex items-center justify-center">
                      <MediaImage
                        src={ch.poster}
                        alt={ch.title}
                        fallbackType="live"
                        className="w-full h-full object-contain p-1.5"
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 text-[11px] font-semibold text-[var(--cineva-accent-light)]">
                        {ch.channelNumber && (
                          <span className="font-mono tabular-nums text-[#A7B3AB]">
                            CH {String(ch.channelNumber).padStart(2, '0')}
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1">
                          <span className="h-1.5 w-1.5 rounded-full bg-[var(--cineva-accent-light)]" />
                          AO VIVO
                        </span>
                      </div>
                      <h3 className="mt-0.5 text-sm font-semibold text-[#F5F7F5] group-hover:text-[var(--cineva-accent-light)] transition-colors truncate">
                        {ch.title}
                      </h3>
                      {ch.categoryName && (
                        <p className="text-xs text-[#A7B3AB] truncate">
                          {formatCategoryLabel(ch.categoryName)}
                        </p>
                      )}
                    </div>
                  </button>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onToggleFavorite(ch)}
                      className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-[12px] transition-colors duration-150 cursor-pointer ${
                        fav
                          ? 'text-[var(--cineva-accent-light)] bg-[rgba(var(--cineva-accent-rgb),0.15)]'
                          : 'text-[#A7B3AB] hover:text-[#F5F7F5] hover:bg-white/[0.06]'
                      }`}
                      aria-label={fav ? 'Remover dos favoritos' : 'Favoritar canal'}
                    >
                      <Heart className={`h-4 w-4 ${fav ? 'fill-current' : ''}`} />
                    </button>
                    <button
                      type="button"
                      onClick={() => onPlayChannel(ch, visibleChannels)}
                      className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-[12px] bg-[rgba(var(--cineva-accent-rgb),0.15)] hover:bg-[var(--cineva-accent)] text-[var(--cineva-accent-light)] hover:text-[var(--cineva-on-accent)] transition-colors duration-150 cursor-pointer"
                      aria-label={`Assistir ${ch.title}`}
                    >
                      <Play className="h-4 w-4 fill-current ml-0.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {error && visibleChannels.length > 0 && (
            <div className="mt-8 flex flex-col items-center gap-2.5 text-center">
              <p className="text-sm text-red-300">{error}</p>
              <button
                type="button"
                onClick={() => setReloadTick((t) => t + 1)}
                className="min-h-[42px] inline-flex items-center gap-2 px-5 rounded-[14px] bg-[rgba(var(--cineva-accent-rgb),0.15)] hover:bg-[rgba(var(--cineva-accent-rgb),0.25)] text-[var(--cineva-accent-light)] text-xs font-semibold cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Tentar carregar mais novamente</span>
              </button>
            </div>
          )}

          {!isDemoMode && !error && (hasMore || page < totalPages) && (
            <div className="mt-10 flex justify-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => setPage((p) => p + 1)}
                className="min-h-[48px] px-7 py-2.5 rounded-[16px] border border-[rgba(var(--cineva-accent-rgb),0.4)] bg-[#121A16] hover:bg-[rgba(var(--cineva-accent-rgb),0.15)] hover:border-[var(--cineva-accent-light)] text-[var(--cineva-accent-light)] text-sm font-semibold transition-all duration-200 cursor-pointer disabled:opacity-50"
              >
                {loadingMore ? 'Carregando...' : 'Carregar mais canais'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
};
