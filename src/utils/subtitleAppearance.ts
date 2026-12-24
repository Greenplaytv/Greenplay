import type {CSSProperties} from 'react';
import type {ParsedWebVttCue} from './subtitleParsing';

export type SubtitleSize = 'small' | 'medium' | 'large' | 'xlarge';
export type SubtitleColor = 'white' | 'yellow' | 'green' | 'cyan';
export type SubtitleBackground = 'none' | 'light' | 'strong';

export interface SubtitleAppearance {
  size: SubtitleSize;
  color: SubtitleColor;
  background: SubtitleBackground;
  outline: boolean;
  heightLevel: number;
}

export const SUBTITLE_APPEARANCE_STORAGE_KEY = 'cineva_subtitle_appearance_v1';
export const SUBTITLE_HEIGHT_MIN = -3;
export const SUBTITLE_HEIGHT_MAX = 6;

export const DEFAULT_SUBTITLE_APPEARANCE: SubtitleAppearance = {
  size: 'medium',
  color: 'white',
  background: 'light',
  outline: true,
  heightLevel: 0,
};

export const SUBTITLE_SIZE_OPTIONS: ReadonlyArray<{value: SubtitleSize; label: string; shortLabel: string}> = [
  {value: 'small', label: 'Pequeno', shortLabel: 'P'},
  {value: 'medium', label: 'Médio', shortLabel: 'M'},
  {value: 'large', label: 'Grande', shortLabel: 'G'},
  {value: 'xlarge', label: 'Extra grande', shortLabel: 'EG'},
];

export const SUBTITLE_COLOR_OPTIONS: ReadonlyArray<{value: SubtitleColor; label: string; hex: string}> = [
  {value: 'white', label: 'Branco', hex: '#FFFFFF'},
  {value: 'yellow', label: 'Amarelo', hex: '#FFE14D'},
  {value: 'green', label: 'Verde', hex: '#4ADE80'},
  {value: 'cyan', label: 'Ciano', hex: '#38BDF8'},
];

export const SUBTITLE_BACKGROUND_OPTIONS: ReadonlyArray<{value: SubtitleBackground; label: string}> = [
  {value: 'none', label: 'Sem fundo'},
  {value: 'light', label: 'Leve'},
  {value: 'strong', label: 'Forte'},
];

const COLOR_HEX_MAP: Record<SubtitleColor, string> = {
  white: '#FFFFFF',
  yellow: '#FFE14D',
  green: '#4ADE80',
  cyan: '#38BDF8',
};

const BG_RGBA_MAP: Record<SubtitleBackground, string> = {
  none: 'transparent',
  light: 'rgba(0, 0, 0, 0.5)',
  strong: 'rgba(0, 0, 0, 0.85)',
};

const FONT_SIZE_VIDEO_MAP: Record<SubtitleSize, string> = {
  small: 'clamp(14px, 2.2vw, 22px)',
  medium: 'clamp(18px, 3vw, 30px)',
  large: 'clamp(22px, 3.8vw, 38px)',
  xlarge: 'clamp(26px, 4.6vw, 46px)',
};

const FONT_SIZE_PREVIEW_MAP: Record<SubtitleSize, string> = {
  small: '11px',
  medium: '13.5px',
  large: '16px',
  xlarge: '18.5px',
};

const OUTLINE_TEXT_SHADOW =
  '0 0 3px rgba(0,0,0,0.98), -1.5px -1.5px 0 rgba(0,0,0,0.95), 1.5px -1.5px 0 rgba(0,0,0,0.95), -1.5px 1.5px 0 rgba(0,0,0,0.95), 1.5px 1.5px 0 rgba(0,0,0,0.95), 0 2px 8px rgba(0,0,0,0.85)';

export function clampSubtitleHeightLevel(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_SUBTITLE_APPEARANCE.heightLevel;
  return Math.min(SUBTITLE_HEIGHT_MAX, Math.max(SUBTITLE_HEIGHT_MIN, Math.round(num)));
}

export function sanitizeSubtitleAppearance(raw: unknown): SubtitleAppearance {
  if (!raw || typeof raw !== 'object') {
    return {...DEFAULT_SUBTITLE_APPEARANCE};
  }
  const obj = raw as Record<string, unknown>;
  const size: SubtitleSize =
    obj.size === 'small' || obj.size === 'medium' || obj.size === 'large' || obj.size === 'xlarge'
      ? obj.size
      : DEFAULT_SUBTITLE_APPEARANCE.size;
  const color: SubtitleColor =
    obj.color === 'white' || obj.color === 'yellow' || obj.color === 'green' || obj.color === 'cyan'
      ? obj.color
      : DEFAULT_SUBTITLE_APPEARANCE.color;
  const background: SubtitleBackground =
    obj.background === 'none' || obj.background === 'light' || obj.background === 'strong'
      ? obj.background
      : DEFAULT_SUBTITLE_APPEARANCE.background;
  const outline =
    typeof obj.outline === 'boolean' ? obj.outline : DEFAULT_SUBTITLE_APPEARANCE.outline;
  const heightLevel = clampSubtitleHeightLevel(obj.heightLevel);

  return {size, color, background, outline, heightLevel};
}

export function loadSubtitleAppearance(): SubtitleAppearance {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return {...DEFAULT_SUBTITLE_APPEARANCE};
    }
    const raw = window.localStorage.getItem(SUBTITLE_APPEARANCE_STORAGE_KEY);
    if (!raw) return {...DEFAULT_SUBTITLE_APPEARANCE};
    return sanitizeSubtitleAppearance(JSON.parse(raw));
  } catch {
    return {...DEFAULT_SUBTITLE_APPEARANCE};
  }
}

export function saveSubtitleAppearance(appearance: SubtitleAppearance): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const clean = sanitizeSubtitleAppearance(appearance);
    window.localStorage.setItem(SUBTITLE_APPEARANCE_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage quota/privacy failures
  }
}

export type SubtitlePreference = 'pt-BR' | 'off';
export const SUBTITLE_PREF_STORAGE_KEY = 'cineva_subtitle_pref_v1';

export function loadSubtitlePreference(): SubtitlePreference {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'off';
    const raw = window.localStorage.getItem(SUBTITLE_PREF_STORAGE_KEY);
    return raw === 'pt-BR' ? 'pt-BR' : 'off';
  } catch {
    return 'off';
  }
}

export function saveSubtitlePreference(pref: SubtitlePreference): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(SUBTITLE_PREF_STORAGE_KEY, pref);
  } catch {
    // Ignore storage quota/privacy failures
  }
}

export function getSubtitleBoxStyle(
  appearance: SubtitleAppearance,
  isPreview = false,
): CSSProperties {
  return {
    color: COLOR_HEX_MAP[appearance.color],
    backgroundColor: BG_RGBA_MAP[appearance.background],
    fontSize: isPreview ? FONT_SIZE_PREVIEW_MAP[appearance.size] : FONT_SIZE_VIDEO_MAP[appearance.size],
    textShadow: appearance.outline ? OUTLINE_TEXT_SHADOW : 'none',
    lineHeight: isPreview ? 1.3 : 1.32,
    padding:
      appearance.background === 'none'
        ? isPreview
          ? '2px 4px'
          : '2px 6px'
        : isPreview
          ? '3px 8px'
          : '4px 12px',
    borderRadius: isPreview ? '6px' : '8px',
  };
}

export function getSubtitleOverlayBottomStyle(
  heightLevel: number,
  controlsVisible: boolean,
  isFullscreen: boolean,
): string {
  const safeLevel = clampSubtitleHeightLevel(heightLevel);
  // Base bottom clearance always keeps subtitles cleanly above bottom controls when visible
  const basePx = controlsVisible ? (isFullscreen ? 124 : 112) : isFullscreen ? 42 : 34;
  const stepPx = isFullscreen ? 18 : 15;
  const computed = Math.max(12, basePx + safeLevel * stepPx);
  return `clamp(12px, calc(${computed}px + env(safe-area-inset-bottom, 0px)), 68%)`;
}

export function findActiveSubtitleCues(
  cues: ParsedWebVttCue[],
  currentTimeSec: number,
  offsetSec = 0,
): string[] {
  if (!cues || cues.length === 0 || !Number.isFinite(currentTimeSec)) {
    return [];
  }
  const adjustedMs = Math.round((currentTimeSec - (Number.isFinite(offsetSec) ? offsetSec : 0)) * 1000);
  const active: string[] = [];
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    if (cue.startMs > adjustedMs) {
      break;
    }
    if (adjustedMs >= cue.startMs && adjustedMs < cue.endMs) {
      active.push(cue.text);
    }
  }
  return active;
}

export interface SafeCueRun {
  text: string;
  italic?: boolean;
  bold?: boolean;
  underline?: boolean;
  br?: boolean;
}

/**
 * Safely tokenizes WebVTT cue text into React-renderable runs supporting
 * <i>, <b>, <u>, and line breaks without using dangerouslySetInnerHTML.
 */
export function parseSafeCueRuns(rawText: string): SafeCueRun[] {
  const runs: SafeCueRun[] = [];
  const tokenRe = /(<\/?(?:i|b|u)>|\n)/gi;
  let italic = false;
  let bold = false;
  let underline = false;
  let lastIndex = 0;

  for (const match of rawText.matchAll(tokenRe)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      runs.push({
        text: rawText.slice(lastIndex, idx),
        italic,
        bold,
        underline,
      });
    }
    const token = match[0].toLowerCase();
    if (token === '\n') {
      runs.push({text: '', br: true});
    } else if (token === '<i>') {
      italic = true;
    } else if (token === '</i>') {
      italic = false;
    } else if (token === '<b>') {
      bold = true;
    } else if (token === '</b>') {
      bold = false;
    } else if (token === '<u>') {
      underline = true;
    } else if (token === '</u>') {
      underline = false;
    }
    lastIndex = idx + match[0].length;
  }

  if (lastIndex < rawText.length) {
    runs.push({
      text: rawText.slice(lastIndex),
      italic,
      bold,
      underline,
    });
  }

  return runs;
}
