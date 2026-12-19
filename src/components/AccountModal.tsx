import React from 'react';
import {LogOut, Plug, Server, ShieldCheck, X} from 'lucide-react';
import type {AuthSessionInfo} from '../types/catalog';
import {describeProviderPlanDuration, ValidityCountdown} from './ValidityCountdown';

interface AccountModalProps {
  session: AuthSessionInfo;
  onClose: () => void;
  onDisconnect: () => void;
  onConnectList: () => void;
}

export const AccountModal: React.FC<AccountModalProps> = ({
  session,
  onClose,
  onDisconnect,
  onConnectList,
}) => {
  const planSummary = describeProviderPlanDuration(
    session.createdAtTimestamp,
    session.expiresAtTimestamp,
    session.isTrial,
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#050807]/80 backdrop-blur-md p-0 sm:p-4 animate-cineva-fade"
      role="dialog"
      aria-modal="true"
      aria-labelledby="account-modal-title"
    >
      <div className="w-full sm:max-w-md max-h-[92dvh] overflow-y-auto rounded-t-[24px] sm:rounded-[24px] border border-white/[0.08] bg-[#0A0F0D] p-6 shadow-[0_24px_64px_-12px_rgba(0,0,0,0.9)] animate-cineva-in pb-safe">
        <div className="flex items-start justify-between gap-4 pb-4 border-b border-white/[0.08]">
          <div>
            <h2 id="account-modal-title" className="font-display text-lg font-semibold text-[#F5F7F5]">
              Conexão IPTV
            </h2>
            <p className="text-xs text-[#A7B3AB] mt-0.5">
              {session.mode === 'demo'
                ? 'Modo demonstração ativo (sem lista real conectada)'
                : session.mode === 'xtream'
                  ? 'Autenticado via Xtream Codes'
                  : 'Autenticado via Lista M3U'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] -mr-2 -mt-2 flex items-center justify-center rounded-xl text-[#A7B3AB] hover:text-[#F5F7F5] hover:bg-white/[0.06] transition-colors cursor-pointer"
            aria-label="Fechar"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="py-5 space-y-3.5 text-sm">
          <div className="flex items-center justify-between gap-4">
            <span className="text-[#A7B3AB]">Conta</span>
            <span className="font-medium text-[#F5F7F5] truncate max-w-[220px]">
              {session.accountLabel}
            </span>
          </div>

          {session.serverHost && (
            <div className="flex items-center justify-between gap-4">
              <span className="text-[#A7B3AB] inline-flex items-center gap-1.5">
                <Server className="h-3.5 w-3.5" />
                Servidor
              </span>
              <span className="font-mono text-xs text-[#E2EAE5] truncate max-w-[220px]">
                {session.serverHost}
              </span>
            </div>
          )}

          {session.status && (
            <div className="flex items-center justify-between gap-4">
              <span className="text-[#A7B3AB]">Status</span>
              <span className="font-semibold text-[var(--cineva-accent-light)]">{session.status}</span>
            </div>
          )}

          {session.mode !== 'demo' && (
            <>
              {planSummary && (
                <div className="flex items-center justify-between gap-4">
                  <span className="text-[#A7B3AB]">Plano</span>
                  <span className="font-medium text-[#F5F7F5]">{planSummary}</span>
                </div>
              )}

              <div className="flex items-center justify-between gap-4">
                <span className="text-[#A7B3AB]">Tempo restante</span>
                <ValidityCountdown
                  expiresAtTimestamp={session.expiresAtTimestamp}
                  isTrial={session.isTrial}
                  variant="detailed"
                />
              </div>

              <div className="flex items-center justify-between gap-4">
                <span className="text-[#A7B3AB]">Vencimento</span>
                <span className="font-mono text-xs tabular-nums text-[#F5F7F5]">
                  {session.expiresAt || 'Validade não informada'}
                </span>
              </div>
            </>
          )}

          {session.maxConnections && (
            <div className="flex items-center justify-between gap-4">
              <span className="text-[#A7B3AB]">Conexões</span>
              <span className="font-mono text-xs tabular-nums text-[#F5F7F5]">
                {session.activeConnections || '0'} / {session.maxConnections}
              </span>
            </div>
          )}

          <div className="mt-2 pt-3 border-t border-white/[0.06] flex items-start gap-2.5 text-xs text-[#A7B3AB] leading-relaxed">
            <ShieldCheck className="h-4 w-4 text-[var(--cineva-accent-light)] shrink-0 mt-0.5" />
            <span>
              Sua conexão é mantida em sessão segura criptografada sem expor DNS, usuário ou senha no navegador.
            </span>
          </div>
        </div>

        <div className="pt-2 flex flex-col gap-2.5">
          {session.mode === 'demo' ? (
            <button
              type="button"
              onClick={() => {
                onClose();
                onConnectList();
              }}
              className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-[16px] bg-gradient-to-r from-[var(--cineva-accent)] to-[var(--cineva-accent-strong)] hover:from-[var(--cineva-accent-light)] hover:to-[var(--cineva-accent)] text-[var(--cineva-on-accent)] font-semibold text-sm shadow-[0_10px_24px_-8px_rgba(var(--cineva-accent-rgb),0.45)] transition-all duration-200 cursor-pointer"
            >
              <Plug className="h-4 w-4" />
              <span>Conectar lista IPTV real</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                onClose();
                onDisconnect();
              }}
              className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-[16px] border border-red-500/35 bg-red-500/12 hover:bg-red-500/20 text-red-200 font-semibold text-sm transition-colors duration-200 cursor-pointer"
            >
              <LogOut className="h-4 w-4" />
              <span>Desconectar lista</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
