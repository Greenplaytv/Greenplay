import React, {useEffect, useRef, useState} from 'react';
import {Check, Palette, X} from 'lucide-react';
import {useTheme} from '../hooks/useTheme';
import {PRESET_THEME_LIST} from '../utils/theme';

interface ThemePickerProps {
  compact?: boolean;
}

export const ThemePicker: React.FC<ThemePickerProps> = ({compact = false}) => {
  const {preference, palette, selectPresetTheme, selectCustomTheme} = useTheme();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const customInputValue =
    preference.id === 'custom' && preference.customHex
      ? preference.customHex
      : palette.accent;

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: MouseEvent | TouchEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('touchstart', onPointerDown, {passive: true});
    window.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('touchstart', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Escolher cor do tema"
        title="Cor do tema"
        className={`relative flex items-center justify-center rounded-[12px] border transition-all duration-200 shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] ${
          compact ? 'min-h-[38px] min-w-[38px]' : 'min-h-[38px] min-w-[38px]'
        } ${
          open
            ? 'border-[rgba(var(--cineva-accent-rgb),0.45)] bg-[#121A16] text-[var(--cineva-accent-light)]'
            : compact
              ? 'border-transparent text-[#C9D3CD] hover:text-[#F5F7F5] hover:bg-[#121A16]'
              : 'border-white/[0.08] bg-[#121A16] hover:bg-[#19241E] hover:border-[rgba(var(--cineva-accent-rgb),0.4)] text-[#D5DFD9] hover:text-[var(--cineva-accent-light)]'
        }`}
      >
        <Palette className="h-[18px] w-[18px]" />
        <span
          className="absolute right-1.5 bottom-1.5 h-2 w-2 rounded-full border border-[#050807] bg-[var(--cineva-accent-light)]"
          aria-hidden="true"
        />
      </button>

      {open && (
        <>
          {/* Mobile subtle backdrop so tapping outside closes cleanly */}
          <div
            className="fixed inset-0 z-40 bg-black/45 sm:hidden"
            onClick={() => setOpen(false)}
            aria-hidden="true"
          />

          <div
            role="dialog"
            aria-label="Cor do tema"
            className="fixed inset-x-4 top-14 mx-auto max-w-[340px] sm:mx-0 sm:max-w-none sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[300px] z-50 rounded-[20px] border border-white/[0.1] bg-[#0A0F0D]/95 backdrop-blur-xl p-4 shadow-[0_24px_60px_-14px_rgba(0,0,0,0.92)] animate-cineva-in"
          >
            <div className="flex items-center justify-between gap-2 pb-3 mb-3 border-b border-white/[0.08]">
              <div className="flex items-center gap-2 min-w-0">
                <Palette className="h-4 w-4 text-[var(--cineva-accent-light)] shrink-0" />
                <h3 className="font-display text-sm font-semibold text-[#F5F7F5] truncate">
                  Cor do tema
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="min-h-[36px] min-w-[36px] -mr-1.5 flex items-center justify-center rounded-[10px] text-[#A7B3AB] hover:text-[#F5F7F5] hover:bg-white/[0.06] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
                aria-label="Fechar seletor de cores"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {PRESET_THEME_LIST.map((theme) => {
                const isSelected = preference.id === theme.id;
                return (
                  <button
                    key={theme.id}
                    type="button"
                    onClick={() => selectPresetTheme(theme.id)}
                    aria-pressed={isSelected}
                    className={`min-h-[48px] px-3 py-2 rounded-[14px] border flex items-center gap-2.5 text-left transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] ${
                      isSelected
                        ? 'border-[rgba(var(--cineva-accent-rgb),0.6)] bg-[rgba(var(--cineva-accent-rgb),0.14)] text-[#F5F7F5]'
                        : 'border-white/[0.08] bg-[#121A16] hover:bg-white/[0.06] hover:border-white/[0.16] text-[#D5DFD9]'
                    }`}
                  >
                    <span
                      className="h-5 w-5 rounded-full shrink-0 border border-white/25 flex items-center justify-center shadow-sm"
                      style={{backgroundColor: theme.swatch}}
                      aria-hidden="true"
                    >
                      {isSelected && (
                        <Check
                          className="h-3 w-3 stroke-[3]"
                          style={{color: theme.onAccent}}
                        />
                      )}
                    </span>
                    <span className="text-xs sm:text-sm font-medium truncate">
                      {theme.name}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="mt-3 pt-3 border-t border-white/[0.08]">
              <label
                className={`relative min-h-[48px] w-full px-3 py-2 rounded-[14px] border flex items-center justify-between gap-3 transition-all duration-150 cursor-pointer focus-within:ring-2 focus-within:ring-[var(--cineva-accent-light)] ${
                  preference.id === 'custom'
                    ? 'border-[rgba(var(--cineva-accent-rgb),0.6)] bg-[rgba(var(--cineva-accent-rgb),0.14)] text-[#F5F7F5]'
                    : 'border-white/[0.08] bg-[#121A16] hover:bg-white/[0.06] hover:border-white/[0.16] text-[#D5DFD9]'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <span
                    className="h-5 w-5 rounded-full shrink-0 border border-white/25 flex items-center justify-center shadow-sm"
                    style={{
                      background:
                        preference.id === 'custom'
                          ? palette.accent
                          : 'conic-gradient(#ef4444, #eab308, #22c55e, #3b82f6, #8b5cf6, #ec4899, #ef4444)',
                    }}
                    aria-hidden="true"
                  >
                    {preference.id === 'custom' && (
                      <Check
                        className="h-3 w-3 stroke-[3]"
                        style={{color: palette.onAccent}}
                      />
                    )}
                  </span>
                  <span className="text-xs sm:text-sm font-medium truncate">
                    Cor personalizada
                  </span>
                </span>

                <span className="font-mono text-[11px] uppercase tabular-nums text-[#A7B3AB] shrink-0">
                  {customInputValue}
                </span>

                <input
                  type="color"
                  value={customInputValue}
                  onChange={(e) => selectCustomTheme(e.target.value)}
                  onInput={(e) =>
                    selectCustomTheme((e.target as HTMLInputElement).value)
                  }
                  aria-label="Selecionar cor personalizada"
                  className="sr-only"
                />
              </label>

              {preference.id === 'custom' && palette.wasAdjusted && (
                <p className="mt-2 px-1 text-[11px] text-[#A7B3AB] leading-snug">
                  Brilho ajustado automaticamente para manter boa leitura.
                </p>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
