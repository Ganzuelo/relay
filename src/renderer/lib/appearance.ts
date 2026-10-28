import { useLayoutEffect } from 'react';
import { APPEARANCE_STORAGE_KEY, resolveTheme } from '../../shared/launchTheme';
import type { Settings } from '../../shared/types';

export const SYSTEM_FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
export const FONT_OPTIONS = [
  { value: '', label: 'System default' },
  { value: 'Arial', label: 'Arial' },
  { value: 'Georgia', label: 'Georgia' },
  { value: 'Verdana', label: 'Verdana' },
  { value: 'Consolas', label: 'Consolas' },
];

function applyAppearance(settings: Pick<Settings, 'theme' | 'fontFamily'>) {
  document.documentElement.dataset.theme = resolveTheme(settings.theme, matchMedia('(prefers-color-scheme: dark)').matches);
  const family = settings.fontFamily?.trim();
  document.documentElement.style.setProperty('--font', family ? `${JSON.stringify(family)}, ${SYSTEM_FONT}` : SYSTEM_FONT);
}

// Restore before React mounts so opening the window keeps the user's palette.
export function restoreAppearance() {
  try { applyAppearance(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY) ?? '{}')); }
  catch { applyAppearance({}); }
}

export function useAppearance(settings: Settings | undefined) {
  useLayoutEffect(() => {
    if (!settings) return;
    const appearance = { theme: settings.theme ?? 'dark', fontFamily: settings.fontFamily ?? '' };
    const update = () => applyAppearance(appearance);
    update();
    try { localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(appearance)); } catch { /* Profile state remains authoritative. */ }
    const media = matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [settings?.theme, settings?.fontFamily, !!settings]);
}
