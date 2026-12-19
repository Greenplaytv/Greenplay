import React, {useEffect, useState} from 'react';
import {AlertCircle, Play, Search, X} from 'lucide-react';
import {MediaCard} from '../components/MediaCard';
import {GridSkeleton} from '../components/Skeletons';
import {searchDemoCatalog} from '../data/demoCatalog';
import {searchGlobalCatalog} from '../services/iptvApi';
import type {EpisodeItem, GlobalSearchResponse, MediaItem} from '../types/catalog';

interface SearchPageProps {
  isDemoMode: boolean;
  onSelectMedia: (item: MediaItem) => void;
  onPlayChannel: (channel: MediaItem) => void;
  onSelectEpisodeSeries: (seriesId: string) => void;
}

export const SearchPage: React.FC<SearchPageProps> = ({
  isDemoMode,
  onSelectMedia,
  onPlayChannel,
  onSelectEpisodeSeries,
}) => {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<GlobalSearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResults(null);
      setError(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    const timer = window.setTimeout(async () => {
      try {
        const res = isDemoMode
          ? searchDemoCatalog(trimmed)
          : await searchGlobalCatalog(trimmed);
        setResults(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Erro ao buscar no catálogo.');
      } finally {
        setLoading(false);
      }
    }, 320);

    return () => window.clearTimeout(timer);
  }, [query, isDemoMode]);

  const totalMatches = results
    ? results.movies.length +
      results.series.length +
      results.episodes.length +
      results.live.length
    : 0;

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-8 lg:px-12 py-8 pb-16 animate-cineva-fade">
      <div className="max-w-2xl mb-8">
        <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#F5F7F5] mb-4">
          Buscar no catálogo
        </h1>
        <div className="relative group">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 h-5 w-5 text-[#A7B3AB] group-focus-within:text-[var(--cineva-accent-light)] transition-colors pointer-events-none" />
          <input
            type="search"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Digite o nome de um filme, série, episódio ou canal..."
            className="w-full min-h-[54px] pl-12 pr-12 rounded-[18px] bg-[#121A16] border border-white/[0.12] hover:border-white/[0.22] focus:border-[var(--cineva-accent)] focus:ring-2 focus:ring-[rgba(var(--cineva-accent-rgb),0.25)] focus:outline-none text-base text-[#F5F7F5] placeholder:text-[#7F8E86] shadow-lg transition-all duration-150"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl text-[#A7B3AB] hover:text-[#F5F7F5] hover:bg-white/[0.06] transition-colors cursor-pointer"
              aria-label="Limpar busca"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        <p className="mt-2.5 text-xs text-[#A7B3AB]">
          Digite pelo menos 2 caracteres para buscar em todo o acervo conectado.
        </p>
      </div>

      {loading && <GridSkeleton count={12} />}

      {error && (
        <div className="py-12 text-center max-w-md mx-auto">
          <div className="rounded-[24px] border border-white/[0.08] bg-[#0A0F0D] p-7">
            <AlertCircle className="h-9 w-9 text-red-400 mx-auto mb-2.5" />
            <p className="text-sm text-[#D1DCD5]">{error}</p>
          </div>
        </div>
      )}

      {!loading && !error && results && totalMatches === 0 && (
        <div className="py-16 text-center max-w-md mx-auto">
          <div className="rounded-[24px] border border-white/[0.08] bg-[#0A0F0D] p-8">
            <div className="mx-auto mb-4 h-12 w-12 rounded-2xl border border-[rgba(var(--cineva-accent-rgb),0.25)] bg-[rgba(var(--cineva-accent-rgb),0.1)] flex items-center justify-center">
              <Search className="h-6 w-6 text-[var(--cineva-accent-light)]" />
            </div>
            <h2 className="font-display text-lg font-semibold text-[#F5F7F5]">
              Nenhum resultado encontrado
            </h2>
            <p className="mt-2 text-sm text-[#A7B3AB] leading-relaxed">
              Não encontramos filmes, séries, episódios ou canais para &ldquo;{query.trim()}&rdquo;.
            </p>
          </div>
        </div>
      )}

      {!loading && !error && results && totalMatches > 0 && (
        <div className="space-y-10">
          {results.movies.length > 0 && (
            <section>
              <h2 className="font-display text-lg font-semibold text-[#F5F7F5] mb-4">
                Filmes ({results.movies.length})
              </h2>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4 sm:gap-5">
                {results.movies.map((m) => (
                  <MediaCard key={`sm-${m.id}`} item={m} onSelect={onSelectMedia} />
                ))}
              </div>
            </section>
          )}

          {results.series.length > 0 && (
            <section>
              <h2 className="font-display text-lg font-semibold text-[#F5F7F5] mb-4">
                Séries ({results.series.length})
              </h2>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4 sm:gap-5">
                {results.series.map((s) => (
                  <MediaCard key={`ss-${s.id}`} item={s} onSelect={onSelectMedia} />
                ))}
              </div>
            </section>
          )}

          {results.episodes.length > 0 && (
            <section>
              <h2 className="font-display text-lg font-semibold text-[#F5F7F5] mb-4">
                Episódios ({results.episodes.length})
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {results.episodes.map((ep: EpisodeItem & {seriesTitle: string}) => (
                  <button
                    key={`sep-${ep.id}`}
                    type="button"
                    onClick={() => onSelectEpisodeSeries(ep.seriesId)}
                    className="group flex items-center justify-between gap-3 p-4 rounded-[16px] bg-[#121A16] border border-white/[0.08] hover:border-[rgba(var(--cineva-accent-rgb),0.5)] hover:bg-[#16201B] text-left transition-all duration-200 cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="font-mono text-xs text-[var(--cineva-accent-light)] tabular-nums">
                        {ep.seriesTitle} · T{ep.seasonNumber}E{ep.episodeNumber}
                      </div>
                      <div className="mt-1 text-sm font-semibold text-[#F5F7F5] group-hover:text-[var(--cineva-accent-light)] transition-colors truncate">
                        {ep.title}
                      </div>
                    </div>
                    <span className="h-9 w-9 rounded-full bg-[rgba(var(--cineva-accent-rgb),0.15)] group-hover:bg-[var(--cineva-accent)] text-[var(--cineva-accent-light)] group-hover:text-[var(--cineva-on-accent)] flex items-center justify-center transition-colors shrink-0">
                      <Play className="h-4 w-4 fill-current ml-0.5" />
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {results.live.length > 0 && (
            <section>
              <h2 className="font-display text-lg font-semibold text-[#F5F7F5] mb-4">
                TV ao vivo ({results.live.length})
              </h2>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4 sm:gap-5">
                {results.live.map((ch) => (
                  <MediaCard
                    key={`sl-${ch.id}`}
                    aspect="landscape"
                    item={ch}
                    subtitleOverride="Ao vivo"
                    onSelect={onPlayChannel}
                  />
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
};
