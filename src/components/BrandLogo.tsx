import React from 'react';

interface BrandLogoProps {
  onClick?: () => void;
  size?: 'sm' | 'md' | 'lg';
  showTagline?: boolean;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({
  onClick,
  size = 'md',
  showTagline = false,
}) => {
  const iconSize = size === 'lg' ? 'h-9 w-9' : size === 'sm' ? 'h-6 w-6' : 'h-7 w-7';
  const textSize =
    size === 'lg' ? 'text-2xl sm:text-[26px]' : size === 'sm' ? 'text-lg' : 'text-xl';

  const content = (
    <span className="inline-flex items-center gap-2.5 whitespace-nowrap shrink-0 select-none">
      <svg
        viewBox="0 0 40 40"
        fill="none"
        className={iconSize}
        aria-hidden="true"
      >
        <rect
          x="1.5"
          y="1.5"
          width="37"
          height="37"
          rx="10"
          fill="#0B110E"
          stroke="#10B981"
          strokeOpacity="0.35"
          strokeWidth="1.5"
        />
        <path
          d="M27.6 11.7C25.3 9.3 22 7.8 18.4 7.8C11.4 7.8 5.8 13.4 5.8 20.4C5.8 27.4 11.4 33 18.4 33C22 33 25.3 31.5 27.6 29.1L24.2 25.8C22.8 27.3 20.7 28.2 18.4 28.2C14.1 28.2 10.6 24.7 10.6 20.4C10.6 16.1 14.1 12.6 18.4 12.6C20.7 12.6 22.8 13.5 24.2 15L27.6 11.7Z"
          fill="#10B981"
        />
        <path d="M13.5 9.1L18.4 12.8" stroke="#0B110E" strokeWidth="1.2" strokeLinecap="round" />
        <path d="M7 16.5L11.6 15.8" stroke="#0B110E" strokeWidth="1.2" strokeLinecap="round" />
        <path d="M7.2 24.8L11.4 22.8" stroke="#0B110E" strokeWidth="1.2" strokeLinecap="round" />
        <path
          d="M17.8 15.6C17.8 14.8 18.7 14.3 19.4 14.7L27.4 19.5C28.1 19.9 28.1 20.9 27.4 21.3L19.4 26.1C18.7 26.5 17.8 26 17.8 25.2V15.6Z"
          fill="#34D399"
        />
      </svg>
      <span className="inline-flex flex-col leading-none">
        <span className={`font-display font-bold tracking-tight ${textSize}`}>
          <span className="text-[#F3F6F4]">Cine</span>
          <span className="text-emerald-400">va</span>
        </span>
        {showTagline && (
          <span className="mt-1 text-[11px] font-medium tracking-wide text-[#9CA8A2]">
            Seu entretenimento em um só lugar.
          </span>
        )}
      </span>
    </span>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="inline-flex items-center focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 rounded-lg cursor-pointer"
        aria-label="Cineva — Ir para Início"
      >
        {content}
      </button>
    );
  }

  return content;
};
