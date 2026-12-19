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
  const typeBadge =
    item.type === 'series' ? 'Série' : item.type === 'live' ? 'Ao vivo' : 'Filme';

  return (
    <section className="cineva-hero-banner relative w-full overflow-hidden bg-[#050807]">
      {/* Bright Backdrop Image */}
      <div className="absolute inset-0">
        <MediaImage
          src={item.banner || item.poster}
          alt={item.title}
          fallbackType={item.type}
          priority
          className="w-full h-full object-cover object-center scale-[1.01]"
        />
        {/* Bottom-focused dark gradient for title/button legibility while keeping upper artwork bright */}
        <div className="absolute inset-x-0 bottom-0 h-[72%] bg-gradient-to-t from-[#050807] via-[#050807]/68 to-transparent" />
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_bottom_left,rgba(5,8,7,0.52)_0%,transparent_58%)]" />
      </div>

      {/* Hero Foreground Content */}
      <div className="cineva-hero-content relative z-10 h-full max-w-[1440px] mx-auto px-4 sm:px-8 lg:px-12 flex flex-col justify-end pb-7 sm:pb-12 lg:pb-14 animate-cineva-in">
        <div className="max-w-2xl">
          {/* Small Clean Content-Type Badge */}
          <div className="mb-2.5">
            <span className="inline-flex items-center px-2.5 py-0.5 rounded-md border border-[rgba(var(--cineva-accent-rgb),0.4)] bg-[#0A0F0D]/75 backdrop-blur-md text-[11px] font-semibold tracking-wide uppercase text-[var(--cineva-accent-light)]">
              {typeBadge}
            </span>
          </div>

          <h1 className="cineva-hero-title font-display text-2xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-[#F5F7F5] leading-[1.06] [text-wrap:balance] mb-3 sm:mb-4 drop-shadow-[0_4px_24px_rgba(0,0,0,0.75)]">
            {item.title}
          </h1>

          {item.description && (
            <p className="cineva-hero-desc text-sm sm:text-base text-[#E2EAE5] leading-relaxed line-clamp-2 sm:line-clamp-3 max-w-xl mb-5 sm:mb-6 drop-shadow-[0_2px_10px_rgba(0,0,0,0.7)]">
              {item.description}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2.5 sm:gap-3.5">
            <button
              type="button"
              onClick={() => onPlay(item)}
              className="inline-flex items-center justify-center gap-2 min-h-[44px] sm:min-h-[48px] px-5 sm:px-7 py-2.5 sm:py-3 rounded-[14px] sm:rounded-[16px] bg-gradient-to-r from-[var(--cineva-accent)] to-[var(--cineva-accent-strong)] hover:from-[var(--cineva-accent-light)] hover:to-[var(--cineva-accent)] active:scale-[0.98] text-[var(--cineva-on-accent)] font-semibold text-sm sm:text-base shadow-[0_14px_30px_-10px_rgba(var(--cineva-accent-rgb),0.55)] transition-all duration-200 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] focus-visible:ring-offset-2 focus-visible:ring-offset-[#050807]"
            >
              <Play className="h-[18px] w-[18px] fill-current shrink-0" />
              <span>Assistir</span>
            </button>

            <button
              type="button"
              onClick={() => onMoreInfo(item)}
              className="inline-flex items-center justify-center gap-2 min-h-[44px] sm:min-h-[48px] px-4 sm:px-6 py-2.5 sm:py-3 rounded-[14px] sm:rounded-[16px] border border-white/[0.18] bg-[#0A0F0D]/80 hover:bg-[#121A16] hover:border-white/[0.3] active:scale-[0.98] text-[#F5F7F5] font-medium text-sm sm:text-base backdrop-blur-md transition-all duration-200 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] focus-visible:ring-offset-2 focus-visible:ring-offset-[#050807]"
            >
              <Info className="h-[18px] w-[18px] shrink-0 text-[#C2CCC6]" />
              <span>Mais informações</span>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
