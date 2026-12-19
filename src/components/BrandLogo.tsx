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
  const iconSize = size === 'lg' ? 'h-10 w-10' : size === 'sm' ? 'h-7 w-7' : 'h-8 w-8';
  const textSize =
    size === 'lg' ? 'text-2xl sm:text-[28px]' : size === 'sm' ? 'text-lg' : 'text-xl';

  const content = (
    <span className="inline-flex items-center gap-3 whitespace-nowrap shrink-0 select-none">
      <svg
        viewBox="0 0 40 40"
        fill="none"
        className={`${iconSize} drop-shadow-[0_6px_16px_rgba(var(--cineva-accent-rgb),0.22)]`}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="cineva-bg-grad" x1="0" y1="0" x2="40" y2="40" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#161A18" />
            <stop offset="100%" stopColor="#080A09" />
          </linearGradient>
          <linearGradient id="cineva-green-grad" x1="6" y1="8" x2="29" y2="33" gradientUnits="userSpaceOnUse">
            <stop offset="0%" style={{stopColor: 'var(--cineva-accent-light)'}} />
            <stop offset="100%" style={{stopColor: 'var(--cineva-accent)'}} />
          </linearGradient>
        </defs>
        <rect
          x="1.5"
          y="1.5"
          width="37"
          height="37"
          rx="11"
          fill="url(#cineva-bg-grad)"
          style={{stroke: 'var(--cineva-accent)'}}
          strokeOpacity="0.4"
          strokeWidth="1.5"
        />
        <path
          d="M27.6 11.7C25.3 9.3 22 7.8 18.4 7.8C11.4 7.8 5.8 13.4 5.8 20.4C5.8 27.4 11.4 33 18.4 33C22 33 25.3 31.5 27.6 29.1L24.2 25.8C22.8 27.3 20.7 28.2 18.4 28.2C14.1 28.2 10.6 24.7 10.6 20.4C10.6 16.1 14.1 12.6 18.4 12.6C20.7 12.6 22.8 13.5 24.2 15L27.6 11.7Z"
          fill="url(#cineva-green-grad)"
        />
        <path d="M13.5 9.1L18.4 12.8" stroke="#0A0F0D" strokeWidth="1.2" strokeLinecap="round" />
        <path d="M7 16.5L11.6 15.8" stroke="#0A0F0D" strokeWidth="1.2" strokeLinecap="round" />
        <path d="M7.2 24.8L11.4 22.8" stroke="#0A0F0D" strokeWidth="1.2" strokeLinecap="round" />
        <path
          d="M17.8 15.6C17.8 14.8 18.7 14.3 19.4 14.7L27.4 19.5C28.1 19.9 28.1 20.9 27.4 21.3L19.4 26.1C18.7 26.5 17.8 26 17.8 25.2V15.6Z"
          style={{fill: 'var(--cineva-accent-light)'}}
        />
      </svg>
      <span className="inline-flex flex-col leading-none">
        <span className={`font-display font-bold tracking-tight ${textSize}`}>
          <span className="text-[#F5F7F5]">Cine</span>
          <span className="text-[var(--cineva-accent-light)]">va</span>
        </span>
        {showTagline && (
          <span className="mt-1 text-[11px] font-medium tracking-wide text-[#A7B3AB]">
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
        className="inline-flex items-center focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] focus-visible:ring-offset-2 focus-visible:ring-offset-[#050807] rounded-xl cursor-pointer transition-opacity hover:opacity-95"
        aria-label="Cineva — Ir para Início"
      >
        {content}
      </button>
    );
  }

  return content;
};
