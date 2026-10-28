import { APPEARANCE_STORAGE_KEY, themeFromAppearanceJson } from '../shared/launchTheme';

// Runs from index.html before the bundle, so the launch mark matches the saved theme on the first frame.
const theme = themeFromAppearanceJson(
  localStorage.getItem(APPEARANCE_STORAGE_KEY),
  matchMedia('(prefers-color-scheme: dark)').matches,
);
document.documentElement.dataset.theme = theme;
requestAnimationFrame(() => { window.__relaySplashAt = performance.now(); });

declare global {
  interface Window {
    /** performance.now() when the launch mark was first painted. */
    __relaySplashAt?: number;
  }
}
