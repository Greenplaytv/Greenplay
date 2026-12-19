import {useCallback, useEffect, useState} from 'react';
import {
  applyThemePalette,
  loadStoredThemePreference,
  resolveThemePalette,
  saveThemePreference,
  THEME_STORAGE_KEY,
  type PresetThemeId,
  type StoredThemePreference,
  type ThemePalette,
} from '../utils/theme';

export function useTheme() {
  const [preference, setPreference] = useState<StoredThemePreference>(() =>
    loadStoredThemePreference(),
  );
  const [palette, setPalette] = useState<ThemePalette>(() =>
    resolveThemePalette(loadStoredThemePreference()),
  );

  const commitPreference = useCallback((next: StoredThemePreference) => {
    const nextPalette = resolveThemePalette(next);
    setPreference(next);
    setPalette(nextPalette);
    applyThemePalette(nextPalette);
    saveThemePreference(next);
  }, []);

  const selectPresetTheme = useCallback(
    (id: PresetThemeId) => {
      commitPreference({id});
    },
    [commitPreference],
  );

  const selectCustomTheme = useCallback(
    (customHex: string) => {
      commitPreference({id: 'custom', customHex});
    },
    [commitPreference],
  );

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY) return;
      const loaded = loadStoredThemePreference();
      const resolved = resolveThemePalette(loaded);
      setPreference(loaded);
      setPalette(resolved);
      applyThemePalette(resolved);
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  return {
    preference,
    palette,
    selectPresetTheme,
    selectCustomTheme,
  };
}
