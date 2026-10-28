/** Theme choice saved by the renderer and read again before the first paint. */
export const APPEARANCE_STORAGE_KEY = 'relay.appearance';

/** Window and launch-screen chrome. The splash CSS in index.html uses these same values. */
export const LAUNCH_CHROME = { dark: '#121212', light: '#ffffff' } as const;

export function resolveTheme(choice: unknown, prefersDark: boolean): 'dark' | 'light' {
  if (choice === 'light') return 'light';
  if (choice === 'system') return prefersDark ? 'dark' : 'light';
  return 'dark';
}

export function themeFromAppearanceJson(raw: string | null, prefersDark: boolean): 'dark' | 'light' {
  try {
    const choice = (JSON.parse(raw ?? '{}') as { theme?: unknown }).theme;
    return resolveTheme(choice, prefersDark);
  } catch {
    return 'dark';
  }
}
