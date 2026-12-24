import React, {useState} from 'react';
import {AlertCircle, Eye, EyeOff, Link2, Loader2, Lock, Server, User} from 'lucide-react';
import {BrandLogo} from '../components/BrandLogo';
import {loginM3U, loginXtream} from '../services/iptvApi';
import {unlockIntroAudio} from '../utils/introAudio';
import type {AuthSessionInfo} from '../types/catalog';

const WHATSAPP_NUMBER = '5573991985032';
const WHATSAPP_MESSAGE =
  'Olá! Quero assinar o plano mensal do Cineva por R$ 20. Pode me passar as informações?';
const WHATSAPP_SUBSCRIBE_URL = `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(WHATSAPP_MESSAGE)}`;

interface LoginPageProps {
  onAuthenticated: (session: AuthSessionInfo) => void;
  onEnterDemo: () => void;
  noticeError?: string | null;
}

export const LoginPage: React.FC<LoginPageProps> = ({
  onAuthenticated,
  onEnterDemo,
  noticeError = null,
}) => {
  const [authMode, setAuthMode] = useState<'xtream' | 'm3u'>('xtream');
  const [serverUrl, setServerUrl] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [m3uUrl, setM3uUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(noticeError);

  const normalizeInputUrl = (value: string): string | null => {
    const trimmed = value.trim().replace(/^["']+|["']+$/g, '');
    if (!trimmed) return null;
    const withProtocol =
      !trimmed.includes('://') && !/^(javascript|data|vbscript|file|ftp|mailto):/i.test(trimmed)
        ? `http://${trimmed}`
        : trimmed;
    try {
      const parsed = new URL(withProtocol);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return null;
      }
      if (!parsed.hostname || !parsed.hostname.includes('.')) {
        return null;
      }
      return withProtocol;
    } catch {
      return null;
    }
  };

  const handleXtreamSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedServer = serverUrl.trim();
    const trimmedUser = username.trim();

    if (!trimmedServer || !trimmedUser || !password) {
      setError('Preencha a URL do servidor, usuário e senha.');
      return;
    }

    const normalizedServer = normalizeInputUrl(trimmedServer);
    if (!normalizedServer) {
      setError('Informe um DNS ou URL de servidor válida (ex.: http://servidor.com:8080).');
      return;
    }

    unlockIntroAudio();
    setLoading(true);
    try {
      const {session} = await loginXtream({
        serverUrl: normalizedServer,
        username: trimmedUser,
        password,
      });
      onAuthenticated(session);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível conectar ao servidor IPTV.',
      );
    } finally {
      setLoading(false);
    }
  };

  const handleM3USubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedM3U = m3uUrl.trim();
    if (!trimmedM3U) {
      setError('Informe a URL completa da sua lista M3U.');
      return;
    }
    const normalizedM3U = normalizeInputUrl(trimmedM3U);
    if (!normalizedM3U) {
      setError('Informe uma URL M3U válida iniciando com http:// ou https://.');
      return;
    }

    unlockIntroAudio();
    setLoading(true);
    try {
      const {session} = await loginM3U({m3uUrl: normalizedM3U});
      onAuthenticated(session);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível carregar a lista M3U informada.',
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative min-h-[100dvh] w-full bg-gradient-to-b from-[#070B09] via-[#050807] to-[#040706] text-[#F5F7F5] overflow-x-hidden flex items-center justify-center">
      {/* Subtle atmospheric theme glow & desktop backdrop */}
      <div className="pointer-events-none absolute inset-0" aria-hidden="true">
        <img
          src="/src/assets/images/hero_cinema_backdrop_1795629635479.jpg"
          alt="Ambiente cinematográfico Cineva"
          className="hidden lg:block absolute inset-0 w-full h-full object-cover object-left opacity-80"
        />
        <div className="hidden lg:block absolute inset-0 bg-gradient-to-r from-[#050807]/75 via-[#050807]/82 to-[#050807]" />
        <div className="hidden lg:block absolute inset-0 bg-gradient-to-t from-[#050807] via-transparent to-[#050807]/75" />
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_50%_14%,rgba(var(--cineva-accent-rgb),0.14),transparent_56%)]" />
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_82%_84%,rgba(var(--cineva-accent-rgb),0.08),transparent_48%)]" />
      </div>

      {/* Unified Centered Split Layout */}
      <div className="relative z-10 w-full max-w-[1320px] mx-auto px-4 py-4 sm:px-8 sm:py-6 lg:px-12 lg:py-8 grid grid-cols-1 lg:grid-cols-12 items-center gap-6 lg:gap-12">
        {/* Left Presentation Column (Desktop) */}
        <div className="hidden lg:flex lg:col-span-6 xl:col-span-6 flex-col justify-between min-h-[500px] py-4 animate-cineva-in">
          <div>
            <BrandLogo size="lg" />
          </div>

          <div className="max-w-xl my-auto py-8">
            <p className="text-sm font-medium text-[var(--cineva-accent-light)] tracking-wide mb-3">
              Seu entretenimento em um só lugar.
            </p>
            <h1 className="font-display text-4xl xl:text-[52px] font-bold tracking-tight text-[#F5F7F5] leading-[1.08] [text-wrap:balance]">
              Sua lista IPTV com experiência de cinema.
            </h1>
            <p className="mt-5 text-base text-[#C4D0C8] leading-relaxed max-w-lg">
              Conecte seu servidor Xtream Codes ou lista M3U para navegar por filmes, séries com temporadas organizadas e canais ao vivo em um player integrado.
            </p>
          </div>

          <div className="flex items-center gap-4 text-xs text-[#A7B3AB]">
            <span>Xtream Codes</span>
            <span aria-hidden="true" className="text-[var(--cineva-accent-light)]/60">·</span>
            <span>Listas M3U / M3U8</span>
            <span aria-hidden="true" className="text-[var(--cineva-accent-light)]/60">·</span>
            <span>Player integrado</span>
          </div>
        </div>

        {/* Right Authentication Card */}
        <div className="w-full lg:col-span-6 xl:col-span-6 flex justify-center lg:justify-end animate-cineva-in">
          <div className="w-full max-w-[460px] rounded-[24px] border border-white/[0.08] bg-[#0A0F0D]/90 backdrop-blur-xl p-5 sm:p-8 shadow-[0_24px_64px_-16px_rgba(0,0,0,0.85),0_0_50px_-24px_rgba(var(--cineva-accent-rgb),0.22)]">
            <div className="lg:hidden mb-4 pb-4 border-b border-white/[0.08]">
              <BrandLogo size="md" showTagline />
            </div>

            <div className="mb-4 sm:mb-6">
              <h2 className="font-display text-xl sm:text-[26px] font-bold tracking-tight text-[#F5F7F5]">
                Conectar lista IPTV
              </h2>
              <p className="mt-1 text-xs sm:text-sm text-[#A7B3AB] leading-relaxed">
                Insira os dados fornecidos pelo seu provedor para carregar seu catálogo real.
              </p>
            </div>

            {/* Auth Mode Switcher */}
            <div
              className="grid grid-cols-2 gap-1.5 p-1.5 rounded-[16px] bg-[#050807] border border-white/[0.08] mb-6"
              role="tablist"
              aria-label="Formato da lista IPTV"
            >
              <button
                type="button"
                role="tab"
                aria-selected={authMode === 'xtream'}
                onClick={() => {
                  setAuthMode('xtream');
                  setError(null);
                }}
                className={`min-h-[44px] rounded-[12px] text-xs sm:text-sm transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] ${
                  authMode === 'xtream'
                    ? 'bg-[var(--cineva-accent)] text-[var(--cineva-on-accent)] font-semibold shadow-[0_6px_18px_-6px_rgba(var(--cineva-accent-rgb),0.65)]'
                    : 'text-[#A7B3AB] hover:text-[#F5F7F5] hover:bg-white/[0.04] font-medium'
                }`}
              >
                Xtream Codes
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={authMode === 'm3u'}
                onClick={() => {
                  setAuthMode('m3u');
                  setError(null);
                }}
                className={`min-h-[44px] rounded-[12px] text-xs sm:text-sm transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] ${
                  authMode === 'm3u'
                    ? 'bg-[var(--cineva-accent)] text-[var(--cineva-on-accent)] font-semibold shadow-[0_6px_18px_-6px_rgba(var(--cineva-accent-rgb),0.65)]'
                    : 'text-[#A7B3AB] hover:text-[#F5F7F5] hover:bg-white/[0.04] font-medium'
                }`}
              >
                URL M3U Completa
              </button>
            </div>

            {error && (
              <div
                className="mb-5 flex items-start gap-3 rounded-[14px] border border-red-500/40 bg-red-500/12 p-3.5 text-sm text-red-100"
                role="alert"
              >
                <AlertCircle className="h-5 w-5 text-red-400 shrink-0 mt-0.5" />
                <span className="leading-snug">{error}</span>
              </div>
            )}

            {authMode === 'xtream' ? (
              <form onSubmit={handleXtreamSubmit} className="space-y-4" noValidate>
                <div>
                  <label
                    htmlFor="iptv-server"
                    className="block text-[13px] font-medium text-[#E2EAE5] mb-2"
                  >
                    URL do servidor / DNS
                  </label>
                  <div className="relative group">
                    <Server className="absolute left-3.5 top-1/2 -translate-y-1/2 h-[18px] w-[18px] text-[#A7B3AB] group-focus-within:text-[var(--cineva-accent-light)] transition-colors pointer-events-none" />
                    <input
                      id="iptv-server"
                      type="text"
                      inputMode="url"
                      autoComplete="url"
                      placeholder="https://servidor-exemplo.com:8080"
                      value={serverUrl}
                      onChange={(e) => setServerUrl(e.target.value)}
                      disabled={loading}
                      className="w-full min-h-[50px] pl-11 pr-4 rounded-[14px] bg-[#121A16] border border-white/[0.12] hover:border-white/[0.22] focus:border-[var(--cineva-accent)] focus:ring-2 focus:ring-[rgba(var(--cineva-accent-rgb),0.25)] focus:outline-none text-sm text-[#F5F7F5] placeholder:text-[#7F8E86] transition-all duration-150"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="iptv-username"
                    className="block text-[13px] font-medium text-[#E2EAE5] mb-2"
                  >
                    Usuário
                  </label>
                  <div className="relative group">
                    <User className="absolute left-3.5 top-1/2 -translate-y-1/2 h-[18px] w-[18px] text-[#A7B3AB] group-focus-within:text-[var(--cineva-accent-light)] transition-colors pointer-events-none" />
                    <input
                      id="iptv-username"
                      type="text"
                      autoComplete="username"
                      placeholder="usuário fornecido pelo provedor"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      disabled={loading}
                      className="w-full min-h-[50px] pl-11 pr-4 rounded-[14px] bg-[#121A16] border border-white/[0.12] hover:border-white/[0.22] focus:border-[var(--cineva-accent)] focus:ring-2 focus:ring-[rgba(var(--cineva-accent-rgb),0.25)] focus:outline-none text-sm text-[#F5F7F5] placeholder:text-[#7F8E86] transition-all duration-150"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="iptv-password"
                    className="block text-[13px] font-medium text-[#E2EAE5] mb-2"
                  >
                    Senha
                  </label>
                  <div className="relative group">
                    <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-[18px] w-[18px] text-[#A7B3AB] group-focus-within:text-[var(--cineva-accent-light)] transition-colors pointer-events-none" />
                    <input
                      id="iptv-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      placeholder="senha fornecida pelo provedor"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      disabled={loading}
                      className="w-full min-h-[50px] pl-11 pr-12 rounded-[14px] bg-[#121A16] border border-white/[0.12] hover:border-white/[0.22] focus:border-[var(--cineva-accent)] focus:ring-2 focus:ring-[rgba(var(--cineva-accent-rgb),0.25)] focus:outline-none text-sm text-[#F5F7F5] placeholder:text-[#7F8E86] transition-all duration-150"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl text-[#A7B3AB] hover:text-[#F5F7F5] hover:bg-white/[0.06] transition-colors cursor-pointer"
                      aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                    >
                      {showPassword ? <EyeOff className="h-[18px] w-[18px]" /> : <Eye className="h-[18px] w-[18px]" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full min-h-[50px] mt-2 inline-flex items-center justify-center gap-2 rounded-[16px] bg-gradient-to-r from-[var(--cineva-accent)] to-[var(--cineva-accent-strong)] hover:from-[var(--cineva-accent-light)] hover:to-[var(--cineva-accent)] active:scale-[0.985] disabled:opacity-60 text-[var(--cineva-on-accent)] font-semibold text-sm sm:text-base shadow-[0_12px_28px_-8px_rgba(var(--cineva-accent-rgb),0.45)] transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0A0F0D]"
                >
                  {loading ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Validando credenciais...</span>
                    </>
                  ) : (
                    <span>Entrar</span>
                  )}
                </button>
              </form>
            ) : (
              <form onSubmit={handleM3USubmit} className="space-y-4" noValidate>
                <div>
                  <label
                    htmlFor="iptv-m3u"
                    className="block text-[13px] font-medium text-[#E2EAE5] mb-2"
                  >
                    URL completa da playlist M3U / M3U8
                  </label>
                  <div className="relative group">
                    <Link2 className="absolute left-3.5 top-1/2 -translate-y-1/2 h-[18px] w-[18px] text-[#A7B3AB] group-focus-within:text-[var(--cineva-accent-light)] transition-colors pointer-events-none" />
                    <input
                      id="iptv-m3u"
                      type="url"
                      inputMode="url"
                      placeholder="https://servidor-exemplo.com/get.php?username=...&type=m3u_plus"
                      value={m3uUrl}
                      onChange={(e) => setM3uUrl(e.target.value)}
                      disabled={loading}
                      className="w-full min-h-[50px] pl-11 pr-4 rounded-[14px] bg-[#121A16] border border-white/[0.12] hover:border-white/[0.22] focus:border-[var(--cineva-accent)] focus:ring-2 focus:ring-[rgba(var(--cineva-accent-rgb),0.25)] focus:outline-none text-sm text-[#F5F7F5] placeholder:text-[#7F8E86] transition-all duration-150"
                    />
                  </div>
                  <p className="mt-2.5 text-xs text-[#A7B3AB] leading-relaxed">
                    Compatível com listas M3U/M3U Plus contendo canais ao vivo, filmes e séries.
                  </p>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full min-h-[50px] mt-2 inline-flex items-center justify-center gap-2 rounded-[16px] bg-gradient-to-r from-[var(--cineva-accent)] to-[var(--cineva-accent-strong)] hover:from-[var(--cineva-accent-light)] hover:to-[var(--cineva-accent)] active:scale-[0.985] disabled:opacity-60 text-[var(--cineva-on-accent)] font-semibold text-sm sm:text-base shadow-[0_12px_28px_-8px_rgba(var(--cineva-accent-rgb),0.45)] transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0A0F0D]"
                >
                  {loading ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Carregando playlist M3U...</span>
                    </>
                  ) : (
                    <span>Conectar lista M3U</span>
                  )}
                </button>
              </form>
            )}

            {/* Subscription CTA via WhatsApp */}
            <div className="mt-5">
              <div className="mb-3.5 flex items-center gap-3">
                <div className="h-px flex-1 bg-white/[0.08]" />
                <span className="text-xs text-[#A7B3AB] whitespace-nowrap">
                  Ainda não tem acesso?
                </span>
                <div className="h-px flex-1 bg-white/[0.08]" />
              </div>

              <a
                href={WHATSAPP_SUBSCRIBE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full min-h-[48px] px-4 py-2.5 inline-flex items-center justify-center gap-2.5 rounded-[16px] border border-[#22C55E]/45 bg-[#0D1A13]/85 hover:bg-[#13261C] hover:border-[#4ADE80]/75 active:scale-[0.99] text-[#F5F7F5] text-xs sm:text-sm font-medium transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4ADE80] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0A0F0D]"
              >
                <svg
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  className="h-[18px] w-[18px] shrink-0 fill-current text-[#25D366]"
                >
                  <path d="M12.031 2C6.506 2 2.025 6.481 2.025 12.006c0 1.766.462 3.49 1.339 5.01L2 22l5.107-1.339a9.973 9.973 0 0 0 4.924 1.298h.004c5.524 0 10.004-4.481 10.006-10.005C22.043 6.482 17.556 2 12.031 2Zm5.825 14.198c-.244.688-1.425 1.316-1.969 1.397-.502.075-1.137.106-1.834-.116-.423-.135-.966-.315-1.662-.616-2.923-1.263-4.832-4.212-4.978-4.407-.145-.195-1.188-1.582-1.188-3.017 0-1.436.752-2.142 1.019-2.434.267-.292.583-.365.777-.365.195 0 .389.002.559.01.179.009.42-.068.657.501.244.585.828 2.021.9 2.167.073.146.121.316.024.511-.097.195-.146.316-.291.487-.146.17-.307.38-.438.511-.146.146-.298.304-.128.596.17.292.757 1.249 1.626 2.024 1.117.997 2.058 1.306 2.35 1.452.292.146.462.122.633-.073.17-.195.73-.852.925-1.144.195-.292.389-.244.657-.146.268.097 1.699.801 1.991.947.292.146.486.219.559.341.073.121.073.706-.171 1.394Z" />
                </svg>
                <span>Assinar plano mensal — R$ 20/mês</span>
              </a>
            </div>

            {/* Demo Showcase Option (strictly separated, no fake streams) */}
            <div className="mt-4 pt-4 border-t border-white/[0.08]">
              <button
                type="button"
                onClick={() => {
                  unlockIntroAudio();
                  onEnterDemo();
                }}
                disabled={loading}
                className="w-full min-h-[48px] px-4 rounded-[16px] border border-white/[0.14] bg-[#121A16] hover:bg-[#18221D] hover:border-[rgba(var(--cineva-accent-rgb),0.4)] active:scale-[0.99] text-[#E5ECE7] hover:text-white text-xs sm:text-sm font-medium transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
              >
                Explorar interface em modo demonstração (sem fontes de vídeo)
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
