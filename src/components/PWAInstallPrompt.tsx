import React, {useState} from 'react';
import {Download, Share, X} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall';

export const PWAInstallPrompt: React.FC<{compact?: boolean}> = ({compact = false}) => {
  const {isInstallable, isInstalled, isIOS, install} = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className={`inline-flex items-center justify-center rounded-[12px] border border-[rgba(var(--cineva-accent-rgb),0.35)] bg-[rgba(var(--cineva-accent-rgb),0.1)] text-[var(--cineva-accent-light)] text-xs font-medium hover:bg-[rgba(var(--cineva-accent-rgb),0.2)] transition-colors duration-200 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] ${
          compact ? 'min-h-[38px] min-w-[38px] p-0' : 'gap-2 min-h-[38px] px-3 py-1.5'
        }`}
        title="Instalar Cineva como aplicativo"
        aria-label="Instalar Cineva como aplicativo"
      >
        <Download className="h-[17px] w-[17px] shrink-0" />
        {!compact && <span>Instalar app</span>}
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className={`inline-flex items-center justify-center rounded-[12px] border border-white/[0.1] bg-[#121A16] text-[#E2EAE5] text-xs font-medium hover:bg-[#18221D] hover:border-[rgba(var(--cineva-accent-rgb),0.35)] transition-colors duration-200 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] ${
            compact ? 'min-h-[38px] min-w-[38px] p-0' : 'gap-1.5 min-h-[38px] px-3 py-1.5'
          }`}
          aria-label="Instalar Cineva"
          title="Instalar Cineva"
        >
          <Download className="h-[17px] w-[17px] shrink-0 text-[var(--cineva-accent-light)]" />
          {!compact && <span>Instalar</span>}
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#050807]/80 backdrop-blur-md p-4 animate-cineva-fade"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ios-pwa-title"
          >
            <div className="w-full max-w-sm rounded-[24px] border border-white/[0.08] bg-[#0A0F0D] p-6 pb-safe shadow-2xl animate-cineva-in">
              <div className="flex items-start justify-between gap-4">
                <h3 id="ios-pwa-title" className="font-display text-lg font-semibold text-[#F5F7F5]">
                  Instalar no iPhone ou iPad
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  className="min-h-[44px] min-w-[44px] -mr-2 -mt-2 flex items-center justify-center rounded-xl text-[#A7B3AB] hover:text-[#F5F7F5] hover:bg-white/[0.06] cursor-pointer"
                  aria-label="Fechar"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <ol className="mt-4 space-y-3 text-sm text-[#D1DCD5]">
                <li className="flex items-start gap-2.5">
                  <span className="font-mono text-[var(--cineva-accent-light)] font-semibold">1.</span>
                  <span>
                    Toque no botão <strong className="text-[#F5F7F5] inline-flex items-center gap-1">Compartilhar <Share className="h-3.5 w-3.5 inline" /></strong> na barra do Safari.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="font-mono text-[var(--cineva-accent-light)] font-semibold">2.</span>
                  <span>
                    Role as opções e toque em <strong className="text-[#F5F7F5]">Adicionar à Tela de Início</strong>.
                  </span>
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-6 w-full min-h-[46px] rounded-[14px] bg-[var(--cineva-accent)] hover:bg-[var(--cineva-accent-light)] text-[var(--cineva-on-accent)] text-sm font-semibold transition-colors duration-200 cursor-pointer"
              >
                Entendi
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};
