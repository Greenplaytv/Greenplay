import React, {useRef} from 'react';
import {ChevronLeft, ChevronRight} from 'lucide-react';

interface HorizontalCarouselProps {
  title: string;
  actionLabel?: string;
  onAction?: () => void;
  children: React.ReactNode;
}

export const HorizontalCarousel: React.FC<HorizontalCarouselProps> = ({
  title,
  actionLabel,
  onAction,
  children,
}) => {
  const trackRef = useRef<HTMLDivElement>(null);

  const scrollByAmount = (dir: 'left' | 'right') => {
    const el = trackRef.current;
    if (!el) return;
    const distance = Math.max(320, el.clientWidth * 0.78);
    el.scrollBy({
      left: dir === 'left' ? -distance : distance,
      behavior: 'smooth',
    });
  };

  return (
    <section className="relative group/section">
      <div className="flex items-baseline justify-between gap-4 mb-4">
        <h2 className="font-display text-lg sm:text-xl font-semibold tracking-tight text-[#F5F7F5]">
          {title}
        </h2>
        {actionLabel && onAction && (
          <button
            type="button"
            onClick={onAction}
            className="text-xs sm:text-sm font-semibold text-[var(--cineva-accent-light)] hover:text-[var(--cineva-accent-soft)] transition-colors whitespace-nowrap shrink-0 cursor-pointer rounded-lg px-2 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
          >
            {actionLabel}
          </button>
        )}
      </div>

      <div className="relative">
        {/* Desktop Scroll Arrows */}
        <button
          type="button"
          onClick={() => scrollByAmount('left')}
          className="hidden md:flex absolute left-0 top-[38%] -translate-y-1/2 -translate-x-3 z-20 h-11 w-11 items-center justify-center rounded-full bg-[#121A16]/95 border border-white/[0.12] backdrop-blur-md text-[#F5F7F5] opacity-0 group-hover/section:opacity-100 group-focus-within/section:opacity-100 hover:bg-[var(--cineva-accent)] hover:text-[var(--cineva-on-accent)] hover:border-[var(--cineva-accent)] transition-all duration-200 shadow-xl cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
          aria-label={`Rolar ${title} para a esquerda`}
        >
          <ChevronLeft className="h-5 w-5" />
        </button>

        <div
          ref={trackRef}
          className="flex gap-4 overflow-x-auto no-scrollbar scroll-smooth snap-x snap-mandatory py-1.5 -my-1.5 px-0.5"
        >
          {children}
        </div>

        <button
          type="button"
          onClick={() => scrollByAmount('right')}
          className="hidden md:flex absolute right-0 top-[38%] -translate-y-1/2 translate-x-3 z-20 h-11 w-11 items-center justify-center rounded-full bg-[#121A16]/95 border border-white/[0.12] backdrop-blur-md text-[#F5F7F5] opacity-0 group-hover/section:opacity-100 group-focus-within/section:opacity-100 hover:bg-[var(--cineva-accent)] hover:text-[var(--cineva-on-accent)] hover:border-[var(--cineva-accent)] transition-all duration-200 shadow-xl cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
          aria-label={`Rolar ${title} para a direita`}
        >
          <ChevronRight className="h-5 w-5" />
        </button>
      </div>
    </section>
  );
};
