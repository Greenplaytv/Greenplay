import React, {useMemo} from 'react';
import {ArrowDown, ArrowUp, RotateCcw} from 'lucide-react';
import {
  DEFAULT_SUBTITLE_APPEARANCE,
  SUBTITLE_BACKGROUND_OPTIONS,
  SUBTITLE_COLOR_OPTIONS,
  SUBTITLE_HEIGHT_MAX,
  SUBTITLE_HEIGHT_MIN,
  SUBTITLE_SIZE_OPTIONS,
  clampSubtitleHeightLevel,
  getSubtitleBoxStyle,
  getSubtitleOverlayBottomStyle,
  parseSafeCueRuns,
  type SubtitleAppearance,
} from '../utils/subtitleAppearance';

interface SubtitleAppearanceSectionProps {
  appearance: SubtitleAppearance;
  onChange: (next: SubtitleAppearance) => void;
  onReset: () => void;
}

export const SubtitleAppearanceSection: React.FC<SubtitleAppearanceSectionProps> = ({
  appearance,
  onChange,
  onReset,
}) => {
  const previewStyle = useMemo(() => getSubtitleBoxStyle(appearance, true), [appearance]);
  const isDefault =
    appearance.size === DEFAULT_SUBTITLE_APPEARANCE.size &&
    appearance.color === DEFAULT_SUBTITLE_APPEARANCE.color &&
    appearance.background === DEFAULT_SUBTITLE_APPEARANCE.background &&
    appearance.outline === DEFAULT_SUBTITLE_APPEARANCE.outline &&
    appearance.heightLevel === DEFAULT_SUBTITLE_APPEARANCE.heightLevel;

  const heightLabel =
    appearance.heightLevel === 0
      ? 'Padrão'
      : appearance.heightLevel > 0
        ? `+${appearance.heightLevel}`
        : String(appearance.heightLevel);

  return (
    <div className="mt-1.5 pt-2 border-t border-white/[0.08] px-2 pb-1.5 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-[#A7B3AB]">
          Aparência da legenda
        </span>
        <button
          type="button"
          onClick={onReset}
          disabled={isDefault}
          className="inline-flex items-center gap-1 text-[10px] font-medium text-[#A7B3AB] hover:text-[var(--cineva-accent-light)] disabled:opacity-40 disabled:hover:text-[#A7B3AB] transition-colors cursor-pointer disabled:cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] rounded px-1 py-0.5"
        >
          <RotateCcw className="h-3 w-3" />
          <span>Voltar ao padrão</span>
        </button>
      </div>

      {/* Live Preview */}
      <div
        className="min-h-[52px] w-full rounded-[12px] border border-white/[0.08] bg-gradient-to-b from-[#17211C] via-[#0F1613] to-[#080B09] flex items-center justify-center px-2.5 py-2 text-center overflow-hidden"
        aria-live="polite"
      >
        <span
          className="font-semibold tracking-[0.01em] transition-all duration-150 leading-snug"
          style={previewStyle}
        >
          Assim vai ficar sua legenda
        </span>
      </div>

      {/* Tamanho */}
      <div className="space-y-1">
        <div className="text-[10px] font-medium text-[#A7B3AB]">Tamanho</div>
        <div className="grid grid-cols-2 gap-1" role="group" aria-label="Tamanho da legenda">
          {SUBTITLE_SIZE_OPTIONS.map((opt) => {
            const active = appearance.size === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                onClick={() => onChange({...appearance, size: opt.value})}
                className={`min-h-[34px] px-2 rounded-[9px] border text-[11px] font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] ${
                  active
                    ? 'border-[rgba(var(--cineva-accent-rgb),0.55)] bg-[rgba(var(--cineva-accent-rgb),0.18)] text-[var(--cineva-accent-light)]'
                    : 'border-white/[0.08] bg-white/[0.05] hover:bg-white/[0.12] text-[#F5F7F5]'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Cor da letra */}
      <div className="space-y-1">
        <div className="text-[10px] font-medium text-[#A7B3AB]">Cor da letra</div>
        <div className="grid grid-cols-2 gap-1" role="group" aria-label="Cor da legenda">
          {SUBTITLE_COLOR_OPTIONS.map((opt) => {
            const active = appearance.color === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                onClick={() => onChange({...appearance, color: opt.value})}
                className={`min-h-[34px] px-2 rounded-[9px] border flex items-center justify-center gap-1.5 text-[11px] font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] ${
                  active
                    ? 'border-[rgba(var(--cineva-accent-rgb),0.6)] bg-[rgba(var(--cineva-accent-rgb),0.18)] text-[#F5F7F5]'
                    : 'border-white/[0.08] bg-white/[0.05] hover:bg-white/[0.12] text-[#F5F7F5]'
                }`}
              >
                <span
                  className="h-3 w-3 rounded-full border border-black/40 shrink-0"
                  style={{backgroundColor: opt.hex}}
                />
                <span>{opt.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Fundo */}
      <div className="space-y-1">
        <div className="text-[10px] font-medium text-[#A7B3AB]">Fundo</div>
        <div className="grid grid-cols-3 gap-1" role="group" aria-label="Fundo da legenda">
          {SUBTITLE_BACKGROUND_OPTIONS.map((opt) => {
            const active = appearance.background === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                onClick={() => onChange({...appearance, background: opt.value})}
                className={`min-h-[34px] px-1 rounded-[9px] border text-[10px] font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] ${
                  active
                    ? 'border-[rgba(var(--cineva-accent-rgb),0.55)] bg-[rgba(var(--cineva-accent-rgb),0.18)] text-[var(--cineva-accent-light)]'
                    : 'border-white/[0.08] bg-white/[0.05] hover:bg-white/[0.12] text-[#F5F7F5]'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Contorno / sombra */}
      <div className="space-y-1">
        <div className="text-[10px] font-medium text-[#A7B3AB]">Contorno / sombra</div>
        <div className="grid grid-cols-2 gap-1" role="group" aria-label="Contorno e sombra da legenda">
          <button
            type="button"
            aria-pressed={appearance.outline}
            onClick={() => onChange({...appearance, outline: true})}
            className={`min-h-[34px] rounded-[9px] border text-[11px] font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] ${
              appearance.outline
                ? 'border-[rgba(var(--cineva-accent-rgb),0.55)] bg-[rgba(var(--cineva-accent-rgb),0.18)] text-[var(--cineva-accent-light)]'
                : 'border-white/[0.08] bg-white/[0.05] hover:bg-white/[0.12] text-[#F5F7F5]'
            }`}
          >
            Ligado
          </button>
          <button
            type="button"
            aria-pressed={!appearance.outline}
            onClick={() => onChange({...appearance, outline: false})}
            className={`min-h-[34px] rounded-[9px] border text-[11px] font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)] ${
              !appearance.outline
                ? 'border-[rgba(var(--cineva-accent-rgb),0.55)] bg-[rgba(var(--cineva-accent-rgb),0.18)] text-[var(--cineva-accent-light)]'
                : 'border-white/[0.08] bg-white/[0.05] hover:bg-white/[0.12] text-[#F5F7F5]'
            }`}
          >
            Desligado
          </button>
        </div>
      </div>

      {/* Altura */}
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-medium text-[#A7B3AB]">Altura</span>
          <span className="font-mono text-[10px] tabular-nums text-[#F5F7F5]">{heightLabel}</span>
        </div>
        <div className="grid grid-cols-2 gap-1" role="group" aria-label="Altura da legenda">
          <button
            type="button"
            disabled={appearance.heightLevel <= SUBTITLE_HEIGHT_MIN}
            onClick={() =>
              onChange({
                ...appearance,
                heightLevel: clampSubtitleHeightLevel(appearance.heightLevel - 1),
              })
            }
            className="min-h-[34px] inline-flex items-center justify-center gap-1 rounded-[9px] border border-white/[0.08] bg-white/[0.05] hover:bg-white/[0.12] text-[#F5F7F5] text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
          >
            <ArrowDown className="h-3.5 w-3.5" />
            <span>Descer</span>
          </button>
          <button
            type="button"
            disabled={appearance.heightLevel >= SUBTITLE_HEIGHT_MAX}
            onClick={() =>
              onChange({
                ...appearance,
                heightLevel: clampSubtitleHeightLevel(appearance.heightLevel + 1),
              })
            }
            className="min-h-[34px] inline-flex items-center justify-center gap-1 rounded-[9px] border border-white/[0.08] bg-white/[0.05] hover:bg-white/[0.12] text-[#F5F7F5] text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cineva-accent-light)]"
          >
            <ArrowUp className="h-3.5 w-3.5" />
            <span>Subir</span>
          </button>
        </div>
      </div>
    </div>
  );
};

interface SubtitleOverlayProps {
  cueTexts: string[];
  appearance: SubtitleAppearance;
  controlsVisible: boolean;
  isFullscreen: boolean;
}

const SafeCueContent: React.FC<{text: string}> = ({text}) => {
  const runs = useMemo(() => parseSafeCueRuns(text), [text]);
  return (
    <>
      {runs.map((run, idx) => {
        if (run.br) {
          return <br key={idx} />;
        }
        let node: React.ReactNode = run.text;
        if (run.underline) node = <u>{node}</u>;
        if (run.bold) node = <strong>{node}</strong>;
        if (run.italic) node = <em>{node}</em>;
        return <React.Fragment key={idx}>{node}</React.Fragment>;
      })}
    </>
  );
};

export const SubtitleOverlay: React.FC<SubtitleOverlayProps> = ({
  cueTexts,
  appearance,
  controlsVisible,
  isFullscreen,
}) => {
  const boxStyle = useMemo(() => getSubtitleBoxStyle(appearance, false), [appearance]);
  const bottomStyle = useMemo(
    () => getSubtitleOverlayBottomStyle(appearance.heightLevel, controlsVisible, isFullscreen),
    [appearance.heightLevel, controlsVisible, isFullscreen],
  );

  if (cueTexts.length === 0) return null;

  return (
    <div
      aria-live="off"
      className="pointer-events-none absolute inset-x-0 z-[15] flex flex-col items-center gap-1.5 px-4 sm:px-8 md:px-12 text-center transition-[bottom] duration-200"
      style={{bottom: bottomStyle}}
    >
      {cueTexts.map((text, idx) => (
        <div
          key={`${idx}-${text.slice(0, 16)}`}
          className="max-w-[92%] sm:max-w-[82%] font-semibold tracking-[0.01em] break-words"
          style={boxStyle}
        >
          <SafeCueContent text={text} />
        </div>
      ))}
    </div>
  );
};
