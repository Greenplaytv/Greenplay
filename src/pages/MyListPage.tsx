import React, {useMemo, useState} from 'react';
import {Bookmark, Trash2} from 'lucide-react';
import {MediaCard} from '../components/MediaCard';
import type {MediaItem, MediaType} from '../types/catalog';

interface MyListPageProps {
  favorites: MediaItem[];
  onSelectItem: (item: MediaItem) => void;
  onRemoveFavorite: (type: MediaType, id: string) => void;
}

export const MyListPage: React.FC<MyListPageProps> = ({
  favorites,
  onSelectItem,
  onRemoveFavorite,
}) => {
  const [filter, setFilter] = useState<'all' | MediaType>('all');

  const filtered = useMemo(() => {
    if (filter === 'all') return favorites;
    return favorites.filter((f) => f.type === filter);
  }, [favorites, filter]);

  const tabs: {key: 'all' | MediaType; label: string}[] = [
    {key: 'all', label: 'Todos'},
    {key: 'movie', label: 'Filmes'},
    {key: 'series', label: 'Séries'},
    {key: 'live', label: 'TV ao vivo'},
  ];

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-8 lg:px-12 py-8 pb-16 animate-cineva-fade">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-7">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#F5F7F5]">
            Minha lista
          </h1>
          <p className="mt-1 text-xs sm:text-sm text-[#A7B3AB] tabular-nums">
            {favorites.length} {favorites.length === 1 ? 'item salvo' : 'itens salvos'}
          </p>
        </div>

        {favorites.length > 0 && (
          <div className="flex items-center gap-1.5 p-1.5 rounded-[16px] bg-[#0A0F0D] border border-white/[0.08] overflow-x-auto no-scrollbar">
            {tabs.map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setFilter(tab.key)}
                className={`min-h-[40px] px-4 rounded-[12px] text-xs sm:text-sm whitespace-nowrap transition-all duration-200 cursor-pointer ${
                  filter === tab.key
                    ? 'bg-[var(--cineva-accent)] text-[var(--cineva-on-accent)] font-semibold shadow-[0_6px_16px_-6px_rgba(var(--cineva-accent-rgb),0.55)]'
                    : 'text-[#A7B3AB] hover:text-[#F5F7F5] hover:bg-white/[0.04] font-medium'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {filtered.length === 0 ? (
        <div className="py-16 text-center max-w-md mx-auto">
          <div className="rounded-[24px] border border-white/[0.08] bg-[#0A0F0D] p-8 shadow-2xl">
            <div className="mx-auto mb-4 h-12 w-12 rounded-2xl border border-[rgba(var(--cineva-accent-rgb),0.3)] bg-[rgba(var(--cineva-accent-rgb),0.1)] flex items-center justify-center">
              <Bookmark className="h-6 w-6 text-[var(--cineva-accent-light)]" />
            </div>
            <h2 className="font-display text-lg font-semibold text-[#F5F7F5]">
              Sua lista está vazia
            </h2>
            <p className="mt-2 text-sm text-[#A7B3AB] leading-relaxed">
              Adicione filmes, séries e canais favoritos para acessá-los rapidamente por aqui.
            </p>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4 sm:gap-5">
          {filtered.map((item) => (
            <div key={`fav-${item.type}-${item.id}`} className="relative group">
              <MediaCard item={item} onSelect={onSelectItem} />
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onRemoveFavorite(item.type, item.id);
                }}
                className="absolute top-2.5 right-2.5 min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl bg-[#050807]/85 border border-white/[0.14] text-[#F5F7F5] hover:bg-red-600 hover:border-red-500 hover:text-white opacity-90 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 backdrop-blur-md transition-all duration-150 cursor-pointer"
                aria-label={`Remover ${item.title} da minha lista`}
                title="Remover da minha lista"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
