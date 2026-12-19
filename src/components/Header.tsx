import React from 'react';
import {
  Bookmark,
  Film,
  Home,
  Radio,
  Search,
  Tv,
  User,
} from 'lucide-react';
import type {AuthSessionInfo} from '../types/catalog';
import {BrandLogo} from './BrandLogo';
import {PWAInstallPrompt} from './PWAInstallPrompt';
import {ThemePicker} from './ThemePicker';
import {ValidityCountdown} from './ValidityCountdown';

export type AppRoute =
  | 'home'
  | 'movies'
  | 'series'
  | 'live'
  | 'mylist'
  | 'search'
  | 'detail';

interface HeaderProps {
  activeRoute: AppRoute;
  onNavigate: (route: AppRoute) => void;
  session: AuthSessionInfo;
  onOpenAccount: () => void;
  onSessionExpired?: () => void;
}

const NAV_ITEMS: {route: AppRoute; label: string; icon: React.ComponentType<{className?: string}>}[] = [
  {route: 'home', label: 'Início', icon: Home},
  {route: 'movies', label: 'Filmes', icon: Film},
  {route: 'series', label: 'Séries', icon: Tv},
  {route: 'live', label: 'TV ao vivo', icon: Radio},
  {route: 'mylist', label: 'Minha lista', icon: Bookmark},
];

export const Header: React.FC<HeaderProps> = ({
  activeRoute,
  onNavigate,
  session,
  onOpenAccount,
  onSessionExpired,
}) => {
  return (
    <>
      {/* Desktop & Mobile Top Navigation */}
      <header className="sticky top-0 z-40 w-full bg-[#050807]/85 backdrop-blur-xl border-b border-white/[0.08] pt-safe">
        {/* Desktop Top Bar (3-zone contract) */}
        <div className="hidden md:flex items-center justify-between gap-3 lg:gap-6 xl:gap-8 max-w-[1440px] mx-auto h-15 px-4 lg:px-8 xl:px-10">
          {/* Zone 1: Brand Wordmark */}
          <div className="shrink-0">
            <BrandLogo onClick={() => onNavigate('home')} />
          </div>

          {/* Zone 2: Primary Navigation Links */}
          <nav className="flex items-center gap-3.5 lg:gap-5 xl:gap-7 min-w-0" aria-label="Navegação principal">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeRoute === item.route;
              return (
                <button
                  key={item.route}
                  type="button"
                  onClick={() => onNavigate(item.route)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`relative inline-flex items-center gap-1.5 lg:gap-2 py-2.5 text-xs lg:text-sm font-medium transition-colors duration-200 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] rounded-lg ${
                    isActive
                      ? 'text-[var(--cineva-accent-light)]'
                      : 'text-[#A7B3AB] hover:text-[#F5F7F5]'
                  }`}
                >
                  <Icon className="h-4 w-4 lg:h-[18px] lg:w-[18px] shrink-0" />
                  <span>{item.label}</span>
                  {isActive && (
                    <span
                      className="absolute left-0 right-0 -bottom-[1px] h-[2px] bg-[var(--cineva-accent)] rounded-full shadow-[0_0_10px_rgba(var(--cineva-accent-rgb),0.6)]"
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Search, Install, Theme, Compact Validity & Discreet Account Icon */}
          <div className="flex items-center gap-2 lg:gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('search')}
              aria-current={activeRoute === 'search' ? 'page' : undefined}
              className={`inline-flex items-center gap-2 min-h-[38px] px-2.5 lg:px-3.5 py-1.5 rounded-[12px] border text-sm font-medium transition-all duration-200 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] ${
                activeRoute === 'search'
                  ? 'border-[rgba(var(--cineva-accent-rgb),0.4)] bg-[#121A16] text-[var(--cineva-accent-light)]'
                  : 'border-white/[0.08] bg-[#0A0F0D]/80 text-[#C9D3CD] hover:text-[#F5F7F5] hover:bg-[#121A16] hover:border-white/[0.16]'
              }`}
              aria-label="Buscar catálogo"
            >
              <Search className="h-[17px] w-[17px] shrink-0" />
              <span className="hidden lg:inline">Buscar</span>
            </button>

            <PWAInstallPrompt />

            {session.mode !== 'demo' && (
              <ValidityCountdown
                expiresAtTimestamp={session.expiresAtTimestamp}
                isTrial={session.isTrial}
                variant="header"
                onClick={onOpenAccount}
                onExpired={onSessionExpired}
              />
            )}

            <ThemePicker />

            <button
              type="button"
              onClick={onOpenAccount}
              className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-[12px] border border-white/[0.08] bg-[#121A16] hover:bg-[#19241E] hover:border-[rgba(var(--cineva-accent-rgb),0.4)] text-[#D5DFD9] hover:text-[var(--cineva-accent-light)] transition-all duration-200 shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
              aria-label={session.mode === 'demo' ? 'Conectar IPTV' : 'Conta e conexão IPTV'}
              title={session.mode === 'demo' ? 'Conectar IPTV' : 'Conta e conexão IPTV'}
            >
              <User className="h-[18px] w-[18px]" />
            </button>
          </div>
        </div>

        {/* Mobile Compact Top Bar (48px single row with embedded trial/validity badge) */}
        <div className="flex md:hidden items-center justify-between gap-2 h-12 px-3 sm:px-4">
          <div className="shrink-0">
            <BrandLogo size="sm" onClick={() => onNavigate('home')} />
          </div>
          <div className="flex items-center gap-1 min-w-0 justify-end">
            {session.mode !== 'demo' && (
              <ValidityCountdown
                expiresAtTimestamp={session.expiresAtTimestamp}
                isTrial={session.isTrial}
                variant="compact"
                onClick={onOpenAccount}
                onExpired={onSessionExpired}
              />
            )}
            <PWAInstallPrompt compact />
            <ThemePicker compact />
            <button
              type="button"
              onClick={() => onNavigate('search')}
              className={`min-h-[38px] min-w-[38px] flex items-center justify-center rounded-[12px] border transition-colors shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] ${
                activeRoute === 'search'
                  ? 'border-[rgba(var(--cineva-accent-rgb),0.4)] bg-[#121A16] text-[var(--cineva-accent-light)]'
                  : 'border-transparent text-[#C9D3CD] hover:text-[#F5F7F5] hover:bg-[#121A16]'
              }`}
              aria-label="Buscar"
            >
              <Search className="h-[18px] w-[18px]" />
            </button>
            <button
              type="button"
              onClick={onOpenAccount}
              className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-[12px] border border-white/[0.08] bg-[#121A16] text-[#D5DFD9] hover:text-[var(--cineva-accent-light)] hover:border-[rgba(var(--cineva-accent-rgb),0.4)] transition-colors shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
              aria-label={session.mode === 'demo' ? 'Conectar IPTV' : 'Conta e conexão IPTV'}
              title={session.mode === 'demo' ? 'Conectar IPTV' : 'Conta e conexão IPTV'}
            >
              <User className="h-[18px] w-[18px]" />
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Bottom Thumb-Zone Navigation (60px + safe area) */}
      <nav
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#0A0F0D]/95 backdrop-blur-xl border-t border-white/[0.08] pb-safe shadow-[0_-12px_32px_rgba(0,0,0,0.65)]"
        aria-label="Navegação móvel"
      >
        <div className="grid grid-cols-5 h-[62px] items-center">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeRoute === item.route;
            return (
              <button
                key={item.route}
                type="button"
                onClick={() => onNavigate(item.route)}
                aria-current={isActive ? 'page' : undefined}
                className={`relative min-h-[46px] flex flex-col items-center justify-center gap-1 transition-colors duration-200 cursor-pointer ${
                  isActive ? 'text-[var(--cineva-accent-light)]' : 'text-[#A7B3AB] hover:text-[#F5F7F5]'
                }`}
              >
                {isActive && (
                  <span
                    className="absolute top-0 w-7 h-[2.5px] rounded-full bg-[var(--cineva-accent)]"
                    aria-hidden="true"
                  />
                )}
                <Icon className="h-[18px] w-[18px] shrink-0" />
                <span className="text-[11px] font-medium leading-none tracking-tight truncate max-w-[68px]">
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </>
  );
};
