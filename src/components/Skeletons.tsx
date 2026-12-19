import React from 'react';

export const HeroSkeleton: React.FC = () => (
  <div className="relative w-full h-[64vh] min-h-[450px] max-h-[720px] bg-[#0A0F0D] overflow-hidden">
    <div className="absolute inset-0 bg-gradient-to-r from-[#050807] via-[#121A16] to-[#050807] opacity-80" />
    <div className="relative z-10 h-full max-w-[1440px] mx-auto px-4 sm:px-8 lg:px-12 flex flex-col justify-end pb-12 sm:pb-16">
      <div className="h-3.5 w-36 rounded-full cineva-shimmer mb-4" />
      <div className="h-10 sm:h-12 w-2/3 max-w-lg rounded-2xl cineva-shimmer mb-4" />
      <div className="h-4 w-full max-w-md rounded-full cineva-shimmer mb-2.5" />
      <div className="h-4 w-4/5 max-w-sm rounded-full cineva-shimmer mb-7" />
      <div className="flex gap-3.5">
        <div className="h-12 w-36 rounded-[16px] bg-[rgba(var(--cineva-accent-rgb),0.2)] cineva-shimmer" />
        <div className="h-12 w-44 rounded-[16px] cineva-shimmer" />
      </div>
    </div>
  </div>
);

export const RowSkeleton: React.FC = () => (
  <div className="space-y-4">
    <div className="h-6 w-48 rounded-lg cineva-shimmer" />
    <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-4">
      {Array.from({length: 6}).map((_, i) => (
        <div key={i} className="space-y-3">
          <div className="aspect-[2/3] rounded-[16px] cineva-shimmer border border-white/[0.06]" />
          <div className="h-3.5 w-3/4 rounded-full cineva-shimmer" />
          <div className="h-3 w-1/2 rounded-full cineva-shimmer" />
        </div>
      ))}
    </div>
  </div>
);

export const GridSkeleton: React.FC<{count?: number}> = ({count = 12}) => (
  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4 sm:gap-5">
    {Array.from({length: count}).map((_, i) => (
      <div key={i} className="space-y-3">
        <div className="aspect-[2/3] rounded-[16px] cineva-shimmer border border-white/[0.06]" />
        <div className="h-3.5 w-3/4 rounded-full cineva-shimmer" />
        <div className="h-3 w-1/2 rounded-full cineva-shimmer" />
      </div>
    ))}
  </div>
);
