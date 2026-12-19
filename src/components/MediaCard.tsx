import React from 'react';
import {Play} from 'lucide-react';
import type {MediaItem} from '../types/catalog';
import {getCardCleanGenre} from '../utils/visualFormat';
import {MediaImage} from './MediaImage';

interface MediaCardProps {
  item: MediaItem;
  onSelect: (item: MediaItem) => void;
  progressPercent?: number;
  subtitleOverride?: string;
  aspect?: 'poster' | 'landscape';
}

export const MediaCard: React.FC<MediaCardProps> = ({
  item,
  onSelect,
  progressPercent,
  subtitleOverride,
  aspect = 'poster',
}) => {
  const aspectClass = aspect === 'landscape' ? 'aspect-video' : 'aspect-[2/3]';
  const cleanGenre = getCardCleanGenre(item);
  const subtitleParts = subtitleOverride
    ? [subtitleOverride]
    : [
        item.year,
        cleanGenre,
        item.rating && Number(item.rating) > 0 ? `★ ${item.rating}` : undefined,
      ].filter(Boolean);

  return (
    <button
      type="button"
      onClick={() => onSelect(item)}
      className="group text-left w-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] focus-visible:ring-offset-2 focus-visible:ring-offset-[#050807] rounded-[16px] cursor-pointer transition-transform duration-200 hover:-translate-y-1 focus-visible:-translate-y-1"
    >
      <div
        className={`relative w-full ${aspectClass} rounded-[16px] overflow-hidden bg-[#121A16] border border-white/[0.08] shadow-[0_12px_28px_-14px_rgba(0,0,0,0.85)] group-hover:border-[rgba(var(--cineva-accent-rgb),0.55)] group-focus-visible:border-[var(--cineva-accent-light)] group-hover:shadow-[0_18px_36px_-12px_rgba(0,0,0,0.92),0_0_0_1px_rgba(var(--cineva-accent-rgb),0.22)] transition-all duration-200`}
      >
        <MediaImage
          src={aspect === 'landscape' ? item.banner || item.poster : item.poster}
          alt={item.title}
          fallbackType={item.type}
          className="w-full h-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.04]"
        />

        {/* Hover & focus play affordance */}
        <div className="absolute inset-0 bg-gradient-to-t from-[#050807]/85 via-[#050807]/15 to-transparent opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity duration-200 flex items-end justify-end p-3">
          <span className="h-10 w-10 rounded-full bg-[var(--cineva-accent)] text-[var(--cineva-on-accent)] flex items-center justify-center shadow-[0_8px_20px_rgba(var(--cineva-accent-rgb),0.45)] transition-transform duration-200 group-hover:scale-105">
            <Play className="h-4 w-4 fill-current ml-0.5" />
          </span>
        </div>

        {/* Resume progress bar (for Continue Watching) */}
        {typeof progressPercent === 'number' && progressPercent > 0 && (
          <div className="absolute bottom-0 left-0 right-0 h-1.5 bg-black/55 backdrop-blur-xs">
            <div
              className="h-full bg-gradient-to-r from-[var(--cineva-accent)] to-[var(--cineva-accent-light)]"
              style={{width: `${Math.min(100, Math.max(4, progressPercent))}%`}}
            />
          </div>
        )}
      </div>

      {/* Clean title & year/genre/rating metadata below poster */}
      <div className="mt-2.5 px-0.5 space-y-0.5">
        <h3 className="text-sm font-semibold text-[#F5F7F5] group-hover:text-[var(--cineva-accent-light)] group-focus-visible:text-[var(--cineva-accent-light)] transition-colors duration-200 leading-snug truncate">
          {item.title}
        </h3>
        {subtitleParts.length > 0 && (
          <p className="text-xs text-[#C2CCC6] leading-snug truncate tabular-nums">
            {subtitleParts.join(' · ')}
          </p>
        )}
      </div>
    </button>
  );
};
