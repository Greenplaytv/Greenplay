import React from 'react';
import {Info, Play} from 'lucide-react';
import type {MediaItem} from '../types/catalog';
import {MediaImage} from './MediaImage';

interface HeroBannerProps {
  item: MediaItem;
  onPlay: (item: MediaItem) => void;
  onMoreInfo: (item: MediaItem) => void;
}

export const HeroBanner: React.FC<HeroBannerProps> = ({item, onPlay, onMoreInfo}) => {
  const metadataParts = [
    item.isDemo ? 'Demonstração' : item.type === 'series' ? 'Série' : item.type === 'live' ? 'Ao vivo' : 'Filme',
    item.year,
    item.genres[0],
    item.rating && Number(item.rating) > 0 ? `★ ${item.rating}` : undefined,
    item.duration,
  ].filter(Boolean);

  return (
    <section className="relative w-full h-[64vh] min-h-[450px] max-h-[720px] overflow-hidden bg-[#050807]">
      {/* Backdrop Image */}
      <div className="absolute inset-0">
        <MediaImage
          src={item.banner || item.poster}
          alt={item.title}
          fallbackType={item.type}
          priority
          className="w-full h-full object-cover object-center scale-[1.02]"
        />
        {/* Measured contrast scrims & subtle brand vignette */}
        <div className="absolute inset-0 bg-gradient-to-t from-[#050807] via-[#050807]/55 to-black/30" />
        <div className="absolute inset-0 bg-gradient-to-r from-[#050807]/95 via-[#050807]/65 to-transparent" />
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_15%_85%,rgba(34,197,94,0.08),transparent_45%)]" />
      </div>

      {/* Hero Foreground Content */}
      <div className="relative z-10 h-full max-w-[1440px] mx-auto px-4 sm:px-8 lg:px-12 flex flex-col justify-end pb-10 sm:pb-14 lg:pb-16 animate-cineva-in">
        <div className="max-w-2xl">
          {/* Unboxed Metadata */}
          <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm font-medium text-[#4ADE80] mb-3 tabular-nums">
            {metadataParts.map((part, idx) => (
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

          <h1 className="font-display text-3xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-[#F5F7F5] leading-[1.06] [text-wrap:balance] mb-4 drop-shadow-[0_4px_24px_rgba(0,0,0,0.65)]">
            {item.title}
          </h1>

          {item.description && (
            <p className="text-sm sm:text-base text-[#D1DCD5] leading-relaxed line-clamp-3 max-w-xl mb-7">
              {item.description}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-3.5">
            <button
              type="button"
              onClick={() => onPlay(item)}
              className="inline-flex items-center justify-center gap-2.5 min-h-[48px] px-7 py-3 rounded-[16px] bg-gradient-to-r from-[#22C55E] to-[#16A34A] hover:from-[#4ADE80] hover:to-[#22C55E] active:scale-[0.98] text-[#04120B] font-semibold text-sm sm:text-base shadow-[0_14px_30px_-10px_rgba(34,197,94,0.55)] transition-all duration-200 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4ADE80] focus-visible:ring-offset-2 focus-visible:ring-offset-[#050807]"
            >
              <Play className="h-[18px] w-[18px] fill-current shrink-0" />
              <span>Assistir</span>
            </button>

            <button
              type="button"
              onClick={() => onMoreInfo(item)}
              className="inline-flex items-center justify-center gap-2 min-h-[48px] px-6 py-3 rounded-[16px] border border-white/[0.16] bg-[#121A16]/75 hover:bg-[#121A16] hover:border-white/[0.28] active:scale-[0.98] text-[#F5F7F5] font-medium text-sm sm:text-base backdrop-blur-md transition-all duration-200 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4ADE80] focus-visible:ring-offset-2 focus-visible:ring-offset-[#050807]"
            >
              <Info className="h-[18px] w-[18px] shrink-0 text-[#A7B3AB]" />
              <span>Mais informações</span>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
