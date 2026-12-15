import React from 'react';
import {WifiOff} from 'lucide-react';
import {useOnlineStatus} from '../hooks/useOnlineStatus';

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] md:bottom-5 left-4 right-4 sm:right-auto z-50 flex items-center gap-2.5 rounded-[14px] border border-amber-500/40 bg-[#121A16]/95 backdrop-blur-md px-4 py-3 text-xs font-medium text-amber-100 shadow-2xl animate-cineva-in"
      role="status"
      aria-live="polite"
    >
      <WifiOff className="h-4 w-4 text-amber-400 shrink-0" />
      <span>Sem conexão com a internet. Transmissões ao vivo e catálogos online requerem rede ativa.</span>
    </div>
  );
};
