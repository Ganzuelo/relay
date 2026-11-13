import { useEffect, useLayoutEffect } from 'react';
import { APPEARANCE_STORAGE_KEY, resolveTheme } from '../../shared/launchTheme';
import { isPreview } from '../bridge';
import { TooltipProvider } from '../components/ui/tooltip';
import { featureFor } from '../features';
import { onSignal, useApp, useReady } from '../state/store';
import { goBack, goForward, navigate, togglePanel, usePanelHidden, useRoute } from '../state/ui';
import { Panel } from './Panel';
import { Rail } from './Rail';

/** Keeps <html data-theme> and the saved launch theme in step with Settings. */
function useTheme() {
  const theme = useApp(s => s.settings.theme);
  const font = useApp(s => s.settings.fontFamily);
  useLayoutEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => { document.documentElement.dataset.theme = resolveTheme(theme, media.matches); };
    apply();
    if (font?.trim()) document.documentElement.style.setProperty('--font', `${JSON.stringify(font.trim())}, "Segoe UI", sans-serif`);
    else document.documentElement.style.removeProperty('--font');
    try { localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify({ theme: theme ?? 'dark', fontFamily: font ?? '' })); } catch { /* Settings stay authoritative. */ }
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [theme, font]);
}

function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.shiftKey && e.key.toLowerCase() === 'b') { e.preventDefault(); togglePanel(); }
      if (mod && e.key === ',') { e.preventDefault(); navigate({ feature: 'settings' }); }
      if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); goBack(); }
      if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); goForward(); }
    };
    window.addEventListener('keydown', onKey);
    // The main process asks the window to open an agent, for example when a notification is clicked.
    const off = onSignal(event => { if (event.type === 'open-bot') navigate({ feature: 'agents', id: event.botId }); });
    return () => { window.removeEventListener('keydown', onKey); off(); };
  }, []);
}

function Ready() {
  useTheme();
  useShortcuts();
  const route = useRoute();
  const panelHidden = usePanelHidden();
  const feature = featureFor(route.feature);
  const { Page } = feature;
  return (
    <TooltipProvider>
      <div className="flex h-full">
        <Rail />
        {feature.Panel && !panelHidden && <Panel feature={feature} />}
        <main className="relative min-w-0 flex-1">
          <Page route={route} />
          {isPreview && <span className="pointer-events-none absolute bottom-3 right-3 rounded-full border bg-card px-2.5 py-1 text-xs text-muted-foreground">Browser preview · sample data</span>}
        </main>
      </div>
    </TooltipProvider>
  );
}

export function Shell() {
  // Until the first snapshot arrives the window shows its background color only.
  return useReady() ? <Ready /> : <div className="drag h-full" />;
}
