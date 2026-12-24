import React, {useCallback, useEffect, useRef, useState} from 'react';
import {playCinevaIntroSound, stopCinevaIntroSound} from '../utils/introAudio';

const INTRO_DURATION_MS = 2850;
const REDUCED_DURATION_MS = 1000;
const CINEVA_LETTERS = ['C', 'I', 'N', 'E', 'V', 'A'];

interface CinevaIntroProps {
  playSound: boolean;
  onComplete: () => void;
}

interface DustParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  alpha: number;
  phase: number;
  side: -1 | 1;
}

function readThemeAccentRgb(): string {
  try {
    const val = getComputedStyle(document.documentElement)
      .getPropertyValue('--cineva-accent-rgb')
      .trim();
    const parts = val.split(',').map((p) => Number(p.trim()));
    if (parts.length === 3 && parts.every((n) => Number.isFinite(n) && n >= 0 && n <= 255)) {
      return `${parts[0]}, ${parts[1]}, ${parts[2]}`;
    }
  } catch {
    // Fallback to Cineva default emerald
  }
  return '34, 197, 94';
}

function readThemeAccentLightRgb(): string {
  try {
    const hex = getComputedStyle(document.documentElement)
      .getPropertyValue('--cineva-accent-light')
      .trim();
    const match = hex.match(/^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i);
    if (match) {
      return `${parseInt(match[1], 16)}, ${parseInt(match[2], 16)}, ${parseInt(match[3], 16)}`;
    }
  } catch {
    // Fallback to Cineva default emerald light
  }
  return '74, 222, 128';
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);
}

function easeInOutQuad(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
}

export const CinevaIntro: React.FC<CinevaIntroProps> = ({playSound, onComplete}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const completedRef = useRef(false);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const [reducedMotion] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  const finishIntro = useCallback(() => {
    if (completedRef.current) return;
    completedRef.current = true;
    stopCinevaIntroSound();
    onCompleteRef.current();
  }, []);

  // Schedule WebAudio cue if allowed, or play sound on first tap? No: rule says tap skips immediately,
  // and session auto-restore shows intro silently without blocking entry.
  useEffect(() => {
    if (playSound && !reducedMotion) {
      playCinevaIntroSound();
    }

    const totalMs = reducedMotion ? REDUCED_DURATION_MS : INTRO_DURATION_MS;
    const timer = window.setTimeout(finishIntro, totalMs);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        finishIntro();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown);
      stopCinevaIntroSound();
    };
  }, [playSound, reducedMotion, finishIntro]);

  // Lightweight DPR-capped canvas rendering converging theme-colored light beams, dust & subtle lens flare
  useEffect(() => {
    if (reducedMotion) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', {alpha: true});
    if (!ctx) return;

    const accentRgb = readThemeAccentRgb();
    const lightRgb = readThemeAccentLightRgb();

    let width = 0;
    let height = 0;
    let rafId = 0;
    const startTs = performance.now();

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    window.addEventListener('resize', resize);

    // Light particle count tuned for smooth 60fps on mobile
    const particleCount = width < 640 ? 34 : 58;
    const particles: DustParticle[] = Array.from({length: particleCount}, (_, i) => {
      const side: -1 | 1 = i % 2 === 0 ? -1 : 1;
      return {
        x: side === -1 ? Math.random() * 0.45 : 0.55 + Math.random() * 0.45,
        y: 0.2 + Math.random() * 0.6,
        vx: (0.04 + Math.random() * 0.08) * -side,
        vy: (Math.random() - 0.5) * 0.025,
        size: 0.9 + Math.random() * 2.1,
        alpha: 0.22 + Math.random() * 0.58,
        phase: Math.random() * Math.PI * 2,
        side,
      };
    });

    const render = (now: number) => {
      if (completedRef.current) return;
      const elapsed = now - startTs;
      const t = elapsed / 1000;

      ctx.clearRect(0, 0, width, height);

      const cx = width * 0.5;
      const cy = height * 0.47;
      const minDim = Math.min(width, height);

      // 1) Beam intensity envelope: surge from sides -> collide at ~0.45s -> soft ambient glow -> fade out
      const beamIn = easeOutCubic(t / 0.58);
      const beamPeak = Math.exp(-Math.pow((t - 0.52) / 0.55, 2));
      const beamOut = t > 1.75 ? 1 - easeInOutQuad((t - 1.75) / 0.85) : 1;
      const beamStrength = Math.max(0, (beamIn * 0.68 + beamPeak * 0.55) * beamOut);

      ctx.save();
      ctx.globalCompositeOperation = 'screen';

      // Converging angled light beams from left and right edges
      const reach = easeOutCubic(Math.min(1, t / 0.62));
      const beamHalfH = Math.max(26, minDim * 0.14) * (1 - 0.35 * reach);
      const leftFront = cx * reach;
      const rightFront = width - cx * reach;

      // Left main volumetric cone
      if (beamStrength > 0.01) {
        const leftGrad = ctx.createLinearGradient(0, cy, Math.max(cx + 80, leftFront + 40), cy);
        leftGrad.addColorStop(0, `rgba(${accentRgb}, 0)`);
        leftGrad.addColorStop(0.28, `rgba(${accentRgb}, ${(0.22 * beamStrength).toFixed(3)})`);
        leftGrad.addColorStop(0.75, `rgba(${lightRgb}, ${(0.34 * beamStrength).toFixed(3)})`);
        leftGrad.addColorStop(1, `rgba(255, 255, 255, ${(0.08 * beamStrength).toFixed(3)})`);

        ctx.fillStyle = leftGrad;
        ctx.beginPath();
        ctx.moveTo(0, cy - beamHalfH * 1.9);
        ctx.lineTo(leftFront + 28, cy - 8);
        ctx.lineTo(leftFront + 28, cy + 8);
        ctx.lineTo(0, cy + beamHalfH * 1.9);
        ctx.closePath();
        ctx.fill();

        // Right main volumetric cone
        const rightGrad = ctx.createLinearGradient(width, cy, Math.min(cx - 80, rightFront - 40), cy);
        rightGrad.addColorStop(0, `rgba(${accentRgb}, 0)`);
        rightGrad.addColorStop(0.28, `rgba(${accentRgb}, ${(0.22 * beamStrength).toFixed(3)})`);
        rightGrad.addColorStop(0.75, `rgba(${lightRgb}, ${(0.34 * beamStrength).toFixed(3)})`);
        rightGrad.addColorStop(1, `rgba(255, 255, 255, ${(0.08 * beamStrength).toFixed(3)})`);

        ctx.fillStyle = rightGrad;
        ctx.beginPath();
        ctx.moveTo(width, cy - beamHalfH * 1.9);
        ctx.lineTo(rightFront - 28, cy - 8);
        ctx.lineTo(rightFront - 28, cy + 8);
        ctx.lineTo(width, cy + beamHalfH * 1.9);
        ctx.closePath();
        ctx.fill();
      }

      // 2) Anamorphic horizontal flare streak + central soft lens flare
      const flareEnv =
        t < 0.24
          ? 0
          : t < 0.56
            ? easeOutCubic((t - 0.24) / 0.32)
            : Math.max(0, 1 - easeInOutQuad((t - 0.56) / 1.55));

      if (flareEnv > 0.01) {
        const streakW = width * (0.48 + 0.44 * flareEnv);
        const streakGrad = ctx.createLinearGradient(cx - streakW * 0.5, cy, cx + streakW * 0.5, cy);
        streakGrad.addColorStop(0, `rgba(${accentRgb}, 0)`);
        streakGrad.addColorStop(0.32, `rgba(${accentRgb}, ${(0.22 * flareEnv).toFixed(3)})`);
        streakGrad.addColorStop(0.5, `rgba(245, 255, 248, ${(0.52 * flareEnv).toFixed(3)})`);
        streakGrad.addColorStop(0.68, `rgba(${accentRgb}, ${(0.22 * flareEnv).toFixed(3)})`);
        streakGrad.addColorStop(1, `rgba(${accentRgb}, 0)`);

        ctx.fillStyle = streakGrad;
        ctx.fillRect(cx - streakW * 0.5, cy - 2.2, streakW, 4.4);

        const haloR = minDim * (0.36 + 0.14 * flareEnv);
        const halo = ctx.createRadialGradient(cx, cy, 2, cx, cy, haloR);
        halo.addColorStop(0, `rgba(245, 255, 248, ${(0.34 * flareEnv).toFixed(3)})`);
        halo.addColorStop(0.18, `rgba(${lightRgb}, ${(0.3 * flareEnv).toFixed(3)})`);
        halo.addColorStop(0.5, `rgba(${accentRgb}, ${(0.1 * flareEnv).toFixed(3)})`);
        halo.addColorStop(1, `rgba(${accentRgb}, 0)`);
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(cx, cy, haloR, 0, Math.PI * 2);
        ctx.fill();
      }

      // Soft lingering ambient aura behind emblem
      const auraEnv =
        t < 0.35
          ? 0
          : t < 1.0
            ? easeOutCubic((t - 0.35) / 0.65)
            : Math.max(0.15, 1 - easeInOutQuad((t - 1.55) / 1.15));
      const auraR = minDim * 0.42;
      const aura = ctx.createRadialGradient(cx, cy, 10, cx, cy, auraR);
      aura.addColorStop(0, `rgba(${accentRgb}, ${(0.19 * auraEnv).toFixed(3)})`);
      aura.addColorStop(0.55, `rgba(${accentRgb}, ${(0.06 * auraEnv).toFixed(3)})`);
      aura.addColorStop(1, `rgba(${accentRgb}, 0)`);
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(cx, cy, auraR, 0, Math.PI * 2);
      ctx.fill();

      // 3) Luminous dust particles drifting inward with subtle twinkle
      const dustFade =
        t < 0.15
          ? t / 0.15
          : t > 2.0
            ? Math.max(0, 1 - (t - 2.0) / 0.75)
            : 1;

      for (const p of particles) {
        const px = (p.x + p.vx * t) * width;
        const py = (p.y + p.vy * t + Math.sin(t * 2.2 + p.phase) * 0.008) * height;
        const distCenter = Math.hypot(px - cx, py - cy);
        const twinkle = 0.55 + 0.45 * Math.sin(t * 5.2 + p.phase);
        const nearBoost = distCenter < minDim * 0.32 ? 1.35 : 0.85;
        const alpha = Math.min(1, p.alpha * twinkle * nearBoost * dustFade);
        if (alpha <= 0.02 || px < -10 || px > width + 10) continue;

        ctx.fillStyle =
          distCenter < minDim * 0.22
            ? `rgba(245, 255, 248, ${(alpha * 0.9).toFixed(3)})`
            : `rgba(${lightRgb}, ${(alpha * 0.75).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(px, py, p.size, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
      rafId = window.requestAnimationFrame(render);
    };

    rafId = window.requestAnimationFrame(render);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, [reducedMotion]);

  const emblemSvg = (
    <svg
      viewBox="0 0 40 40"
      fill="none"
      className="w-full h-full"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="cineva-intro-bg" x1="0" y1="0" x2="40" y2="40" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#161E19" />
          <stop offset="100%" stopColor="#070A08" />
        </linearGradient>
        <linearGradient id="cineva-intro-ring" x1="6" y1="8" x2="29" y2="33" gradientUnits="userSpaceOnUse">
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
        fill="url(#cineva-intro-bg)"
        style={{stroke: 'var(--cineva-accent-light)'}}
        strokeOpacity="0.55"
        strokeWidth="1.25"
      />
      <path
        d="M27.6 11.7C25.3 9.3 22 7.8 18.4 7.8C11.4 7.8 5.8 13.4 5.8 20.4C5.8 27.4 11.4 33 18.4 33C22 33 25.3 31.5 27.6 29.1L24.2 25.8C22.8 27.3 20.7 28.2 18.4 28.2C14.1 28.2 10.6 24.7 10.6 20.4C10.6 16.1 14.1 12.6 18.4 12.6C20.7 12.6 22.8 13.5 24.2 15L27.6 11.7Z"
        fill="url(#cineva-intro-ring)"
      />
      <path d="M13.5 9.1L18.4 12.8" stroke="#080C0A" strokeWidth="1.2" strokeLinecap="round" />
      <path d="M7 16.5L11.6 15.8" stroke="#080C0A" strokeWidth="1.2" strokeLinecap="round" />
      <path d="M7.2 24.8L11.4 22.8" stroke="#080C0A" strokeWidth="1.2" strokeLinecap="round" />
      <path
        d="M17.8 15.6C17.8 14.8 18.7 14.3 19.4 14.7L27.4 19.5C28.1 19.9 28.1 20.9 27.4 21.3L19.4 26.1C18.7 26.5 17.8 26 17.8 25.2V15.6Z"
        style={{fill: 'var(--cineva-accent-light)'}}
      />
    </svg>
  );

  if (reducedMotion) {
    return (
      <div
        onClick={finishIntro}
        role="button"
        tabIndex={0}
        aria-label="Abertura Cineva — toque para pular"
        className="fixed inset-0 z-[100] bg-[#000000] flex flex-col items-center justify-center px-6 select-none cursor-pointer focus:outline-none"
      >
        <div className="w-20 h-20 sm:w-24 sm:h-24 mb-5">
          {emblemSvg}
        </div>
        <div className="font-display font-bold text-3xl sm:text-4xl tracking-[0.28em] pl-[0.28em] leading-none">
          <span className="text-[#F5F7F5]">CINE</span>
          <span className="text-[var(--cineva-accent-light)]">VA</span>
        </div>
        <p className="mt-3 text-xs sm:text-sm tracking-[0.08em] text-[#A7B3AB] text-center">
          Seu entretenimento em um só lugar
        </p>
      </div>
    );
  }

  return (
    <div
      onClick={finishIntro}
      role="button"
      tabIndex={0}
      aria-label="Abertura Cineva — toque para pular"
      className="cineva-intro-overlay fixed inset-0 z-[100] bg-[#000000] flex items-center justify-center overflow-hidden select-none cursor-pointer focus:outline-none"
    >
      {/* Subtle volumetric light beams, dust & lens flare canvas */}
      <canvas
        ref={canvasRef}
        className="pointer-events-none absolute inset-0 w-full h-full"
        aria-hidden="true"
      />

      {/* Soft cinema letterbox bars */}
      <div
        className="cineva-intro-bar-top pointer-events-none fixed inset-x-0 top-0 bg-gradient-to-b from-[#000000] via-[#000000] to-transparent z-20"
        aria-hidden="true"
      />
      <div
        className="cineva-intro-bar-bottom pointer-events-none fixed inset-x-0 bottom-0 bg-gradient-to-t from-[#000000] via-[#000000] to-transparent z-20"
        aria-hidden="true"
      />

      {/* Subtle vignette to anchor focus toward the center */}
      <div
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_38%,rgba(0,0,0,0.82)_100%)]"
        aria-hidden="true"
      />

      {/* Center Emblem + Letter-by-letter Wordmark + Tagline */}
      <div className="cineva-intro-stage relative z-10 flex flex-col items-center justify-center px-6 text-center">
        <div className="cineva-intro-emblem relative w-[clamp(76px,16vw,124px)] h-[clamp(76px,16vw,124px)] mb-[clamp(14px,2.8vh,24px)]">
          <div
            className="pointer-events-none absolute -inset-5 rounded-full blur-2xl opacity-60"
            style={{
              background:
                'radial-gradient(circle, rgba(var(--cineva-accent-rgb), 0.55) 0%, transparent 72%)',
            }}
            aria-hidden="true"
          />
          <div className="relative w-full h-full drop-shadow-[0_14px_40px_rgba(var(--cineva-accent-rgb),0.45)]">
            {emblemSvg}
            <div
              className="pointer-events-none absolute inset-[3.75%] rounded-[27.5%] overflow-hidden"
              aria-hidden="true"
            >
              <div className="cineva-intro-sheen absolute -inset-y-4 w-[56%]" />
            </div>
          </div>
        </div>

        <div
          className="font-display font-bold leading-none text-[clamp(1.75rem,6.4vw,3.75rem)] tracking-[0.38em] pl-[0.38em] inline-flex items-center"
          aria-label="CINEVA"
        >
          {CINEVA_LETTERS.map((letter, idx) => (
            <span
              key={letter + idx}
              className={`cineva-intro-letter inline-block ${
                idx >= 4
                  ? 'text-[var(--cineva-accent-light)] drop-shadow-[0_0_22px_rgba(var(--cineva-accent-rgb),0.5)]'
                  : 'text-[#F5F7F5] drop-shadow-[0_0_18px_rgba(255,255,255,0.16)]'
              }`}
              style={{animationDelay: `${920 + idx * 80}ms`}}
              aria-hidden="true"
            >
              {letter}
            </span>
          ))}
        </div>

        <p className="cineva-intro-tagline mt-[clamp(10px,2vh,16px)] text-[clamp(0.72rem,2.1vw,0.95rem)] font-medium tracking-[0.14em] text-[#B9C5BD]">
          Seu entretenimento em um só lugar
        </p>
      </div>
    </div>
  );
};
