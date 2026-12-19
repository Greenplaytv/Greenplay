export type PresetThemeId =
  | 'green'
  | 'blue'
  | 'red'
  | 'purple'
  | 'orange'
  | 'pink'
  | 'yellow';

export type ThemeId = PresetThemeId | 'custom';

export interface ThemePalette {
  id: ThemeId;
  name: string;
  accent: string;
  accentStrong: string;
  accentLight: string;
  accentSoft: string;
  accentRgb: string;
  onAccent: string;
  swatch: string;
  wasAdjusted?: boolean;
  rawCustomHex?: string;
}

export interface StoredThemePreference {
  id: ThemeId;
  customHex?: string;
}

export const THEME_STORAGE_KEY = 'cineva_theme_preference_v1';

export interface PresetThemePalette extends ThemePalette {
  id: PresetThemeId;
}

export const PRESET_THEMES: Record<PresetThemeId, PresetThemePalette> = {
  green: {
    id: 'green',
    name: 'Verde',
    accent: '#22c55e',
    accentStrong: '#16a34a',
    accentLight: '#4ade80',
    accentSoft: '#86efac',
    accentRgb: '34, 197, 94',
    onAccent: '#04120b',
    swatch: '#22c55e',
  },
  blue: {
    id: 'blue',
    name: 'Azul',
    accent: '#2563eb',
    accentStrong: '#1d4ed8',
    accentLight: '#60a5fa',
    accentSoft: '#93c5fd',
    accentRgb: '37, 99, 235',
    onAccent: '#ffffff',
    swatch: '#3b82f6',
  },
  red: {
    id: 'red',
    name: 'Vermelho',
    accent: '#dc2626',
    accentStrong: '#b91c1c',
    accentLight: '#f87171',
    accentSoft: '#fca5a5',
    accentRgb: '220, 38, 38',
    onAccent: '#ffffff',
    swatch: '#ef4444',
  },
  purple: {
    id: 'purple',
    name: 'Roxo',
    accent: '#7c3aed',
    accentStrong: '#6d28d9',
    accentLight: '#a78bfa',
    accentSoft: '#c4b5fd',
    accentRgb: '124, 58, 237',
    onAccent: '#ffffff',
    swatch: '#8b5cf6',
  },
  orange: {
    id: 'orange',
    name: 'Laranja',
    accent: '#f97316',
    accentStrong: '#ea580c',
    accentLight: '#fb923c',
    accentSoft: '#fdba74',
    accentRgb: '249, 115, 22',
    onAccent: '#140802',
    swatch: '#f97316',
  },
  pink: {
    id: 'pink',
    name: 'Rosa',
    accent: '#db2777',
    accentStrong: '#be185d',
    accentLight: '#f472b6',
    accentSoft: '#f9a8d4',
    accentRgb: '219, 39, 119',
    onAccent: '#ffffff',
    swatch: '#ec4899',
  },
  yellow: {
    id: 'yellow',
    name: 'Amarelo',
    accent: '#eab308',
    accentStrong: '#ca8a04',
    accentLight: '#facc15',
    accentSoft: '#fde047',
    accentRgb: '234, 179, 8',
    onAccent: '#140f02',
    swatch: '#eab308',
  },
};

export const PRESET_THEME_LIST: PresetThemePalette[] = [
  PRESET_THEMES.green,
  PRESET_THEMES.blue,
  PRESET_THEMES.red,
  PRESET_THEMES.purple,
  PRESET_THEMES.orange,
  PRESET_THEMES.pink,
  PRESET_THEMES.yellow,
];

interface Rgb {
  r: number;
  g: number;
  b: number;
}

interface Hsl {
  h: number;
  s: number;
  l: number;
}

const DARK_SURFACE_RGB: Rgb = {r: 18, g: 26, b: 22}; // #121a16
const LIGHT_TEXT_RGB: Rgb = {r: 255, g: 255, b: 255};
const DARK_TEXT_RGB: Rgb = {r: 6, g: 10, b: 8}; // #060a08

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeHex(raw: string): string | null {
  const cleaned = raw.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    const [r, g, b] = cleaned.split('');
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return `#${cleaned}`.toLowerCase();
  }
  return null;
}

function hexToRgb(hex: string): Rgb {
  const clean = hex.replace('#', '');
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

function rgbToHex({r, g, b}: Rgb): string {
  const toHex = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function rgbToHsl({r, g, b}: Rgb): Hsl {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  const l = (max + min) / 2;

  if (delta === 0) {
    return {h: 0, s: 0, l};
  }

  const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let h = 0;
  if (max === rn) {
    h = ((gn - bn) / delta + (gn < bn ? 6 : 0)) / 6;
  } else if (max === gn) {
    h = ((bn - rn) / delta + 2) / 6;
  } else {
    h = ((rn - gn) / delta + 4) / 6;
  }
  return {h, s, l};
}

function hueToRgb(p: number, q: number, t: number): number {
  let tn = t;
  if (tn < 0) tn += 1;
  if (tn > 1) tn -= 1;
  if (tn < 1 / 6) return p + (q - p) * 6 * tn;
  if (tn < 1 / 2) return q;
  if (tn < 2 / 3) return p + (q - p) * (2 / 3 - tn) * 6;
  return p;
}

function hslToRgb({h, s, l}: Hsl): Rgb {
  if (s === 0) {
    const v = Math.round(l * 255);
    return {r: v, g: v, b: v};
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return {
    r: Math.round(hueToRgb(p, q, h + 1 / 3) * 255),
    g: Math.round(hueToRgb(p, q, h) * 255),
    b: Math.round(hueToRgb(p, q, h - 1 / 3) * 255),
  };
}

function linearizeChannel(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function getRelativeLuminance(rgb: Rgb): number {
  return (
    0.2126 * linearizeChannel(rgb.r) +
    0.7152 * linearizeChannel(rgb.g) +
    0.0722 * linearizeChannel(rgb.b)
  );
}

function getContrastRatio(a: Rgb, b: Rgb): number {
  const la = getRelativeLuminance(a);
  const lb = getRelativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

function pickOnAccentColor(accentRgb: Rgb, _strongRgb: Rgb): string {
  const darkContrast = getContrastRatio(accentRgb, DARK_TEXT_RGB);
  const lightContrast = getContrastRatio(accentRgb, LIGHT_TEXT_RGB);
  return darkContrast >= lightContrast ? '#060a08' : '#ffffff';
}

export function buildCustomTheme(rawHex: string): ThemePalette {
  const normalized = normalizeHex(rawHex) ?? PRESET_THEMES.green.accent;
  const rawRgb = hexToRgb(normalized);
  const baseHsl = rgbToHsl(rawRgb);

  let accentHsl: Hsl = {...baseHsl};
  let wasAdjusted = false;

  // Ensure the color is bright enough to remain readable on dark backgrounds (#050807 / #121a16)
  const contrastOnSurface = getContrastRatio(rawRgb, DARK_SURFACE_RGB);
  if (contrastOnSurface < 3.6) {
    wasAdjusted = true;
    // Lift lightness incrementally while keeping the user's hue intact
    for (let step = 0; step < 30; step++) {
      accentHsl = {
        ...accentHsl,
        l: clamp(accentHsl.l + 0.03, 0, 0.72),
      };
      if (getContrastRatio(hslToRgb(accentHsl), DARK_SURFACE_RGB) >= 4.2) {
        break;
      }
    }
  }

  // Softly tame near-white colors so gradients, borders and glow states remain distinct
  if (getRelativeLuminance(hslToRgb(accentHsl)) > 0.76) {
    wasAdjusted = true;
    for (let step = 0; step < 20; step++) {
      accentHsl = {
        ...accentHsl,
        l: clamp(accentHsl.l - 0.03, 0.4, 0.9),
      };
      if (getRelativeLuminance(hslToRgb(accentHsl)) <= 0.72) {
        break;
      }
    }
  }

  const accentRgb = hslToRgb(accentHsl);
  const strongHsl: Hsl = {
    h: accentHsl.h,
    s: clamp(accentHsl.s * 1.04, 0, 1),
    l: clamp(accentHsl.l - 0.09, 0.24, 0.72),
  };
  const strongRgb = hslToRgb(strongHsl);

  // Ensure accent-light text has strong contrast (>= 4.5:1) against dark surface (#121a16)
  let lightHsl: Hsl = {
    h: accentHsl.h,
    s: clamp(accentHsl.s, 0, 0.95),
    l: clamp(accentHsl.l + 0.12, 0.52, 0.84),
  };
  for (let step = 0; step < 12; step++) {
    if (getContrastRatio(hslToRgb(lightHsl), DARK_SURFACE_RGB) >= 4.8) break;
    lightHsl = {...lightHsl, l: clamp(lightHsl.l + 0.03, 0, 0.88)};
  }
  const lightRgb = hslToRgb(lightHsl);

  const softHsl: Hsl = {
    h: lightHsl.h,
    s: clamp(lightHsl.s * 0.95, 0, 0.92),
    l: clamp(lightHsl.l + 0.12, 0.68, 0.92),
  };
  const softRgb = hslToRgb(softHsl);

  const onAccent = pickOnAccentColor(accentRgb, strongRgb);

  return {
    id: 'custom',
    name: 'Personalizada',
    accent: rgbToHex(accentRgb),
    accentStrong: rgbToHex(strongRgb),
    accentLight: rgbToHex(lightRgb),
    accentSoft: rgbToHex(softRgb),
    accentRgb: `${accentRgb.r}, ${accentRgb.g}, ${accentRgb.b}`,
    onAccent,
    swatch: normalized,
    wasAdjusted,
    rawCustomHex: normalized,
  };
}

export function resolveThemePalette(pref: StoredThemePreference | null | undefined): ThemePalette {
  if (!pref) return PRESET_THEMES.green;
  if (pref.id === 'custom' && pref.customHex) {
    return buildCustomTheme(pref.customHex);
  }
  if (pref.id !== 'custom' && pref.id in PRESET_THEMES) {
    return PRESET_THEMES[pref.id];
  }
  return PRESET_THEMES.green;
}

export function loadStoredThemePreference(): StoredThemePreference {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (!raw) return {id: 'green'};
    const parsed = JSON.parse(raw) as Partial<StoredThemePreference>;
    if (parsed.id === 'custom' && typeof parsed.customHex === 'string') {
      const normalized = normalizeHex(parsed.customHex);
      if (normalized) return {id: 'custom', customHex: normalized};
    }
    if (parsed.id && parsed.id !== 'custom' && parsed.id in PRESET_THEMES) {
      return {id: parsed.id};
    }
  } catch {
    // Ignore storage errors
  }
  return {id: 'green'};
}

export function saveThemePreference(pref: StoredThemePreference): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(pref));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function applyThemePalette(palette: ThemePalette): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.style.setProperty('--cineva-accent', palette.accent);
  root.style.setProperty('--cineva-accent-strong', palette.accentStrong);
  root.style.setProperty('--cineva-accent-light', palette.accentLight);
  root.style.setProperty('--cineva-accent-soft', palette.accentSoft);
  root.style.setProperty('--cineva-accent-rgb', palette.accentRgb);
  root.style.setProperty('--cineva-on-accent', palette.onAccent);
  // Keep legacy variable aligned with active accent
  root.style.setProperty('--cineva-green', palette.accent);
  root.style.setProperty('--cineva-green-accent', palette.accentLight);
  root.dataset.cinevaTheme = palette.id;
}

export function initializeTheme(): ThemePalette {
  const pref = loadStoredThemePreference();
  const palette = resolveThemePalette(pref);
  applyThemePalette(palette);
  return palette;
}
