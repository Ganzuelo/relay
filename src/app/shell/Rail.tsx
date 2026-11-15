import { Notifications } from '../features/notifications/Notifications';
import { Button } from '../components/ui/button';
import { Moon, Settings, Sun, Workflow } from 'lucide-react';
import type { ReactNode } from 'react';
import { resolveTheme } from '../../shared/launchTheme';
import { relay } from '../bridge';
import { UserAvatar } from '../components/identity';
import { Hint } from '../components/ui/tooltip';
import { sections } from '../features';
import { cn } from '../lib/cn';
import { useApp } from '../state/store';
import { isActive, navigate, openSettings, showPanel, togglePanel, useRoute } from '../state/ui';

function RailButton({ label, active, onClick, children }: { label: string; active?: boolean; onClick(): void; children: ReactNode }) {
  return (
    <Hint label={label}>
      <Button variant="ghost" size="icon" type="button" aria-label={label} aria-current={active ? 'page' : undefined} onClick={onClick}
        className={cn('grid size-9 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground', active && 'bg-accent text-foreground')}>
        {children}
      </Button>
    </Hint>
  );
}

function ThemeToggle() {
  const theme = useApp(s => s.settings.theme);
  const dark = resolveTheme(theme, matchMedia('(prefers-color-scheme: dark)').matches) === 'dark';
  const Icon = dark ? Sun : Moon;
  return (
    <RailButton label={dark ? 'Switch to light mode' : 'Switch to dark mode'} onClick={() => { void relay().updateSettings({ theme: dark ? 'light' : 'dark' }); }}>
      <Icon className="size-4.5" />
    </RailButton>
  );
}

/** The icon rail: features, then theme, Settings, and the user's profile. Always visible. */
export function Rail() {
  const route = useRoute();
  const name = useApp(s => s.settings.userName);
  const avatar = useApp(s => s.settings.userAvatar);
  return (
    <nav aria-label="Primary" className="flex w-12 shrink-0 flex-col items-center gap-1.5 border-r bg-sidebar px-1 pb-3">
      <div role="img" aria-label="Relay" className="drag -mx-1 mb-1.5 grid h-(--header) shrink-0 place-items-center self-stretch"><Workflow aria-hidden className="size-6" /></div>
      {sections.map(feature => {
        const Icon = feature.icon;
        const active = isActive(route, feature.id);
        // Choosing the feature you are already on folds its panel away, and choosing it again brings it back.
        return (
          <RailButton key={feature.id} label={feature.title} active={active} onClick={() => { if (active) togglePanel(); else { navigate({ feature: feature.id }); showPanel(); } }}>
            <Icon className="size-4.5" />
          </RailButton>
        );
      })}
      <div className="flex-1" />
      <Notifications />
      <ThemeToggle />
      <RailButton label="Settings" onClick={() => openSettings()}><Settings aria-hidden className="size-4.5" /></RailButton>
      <div role="img" aria-label={name || 'You'} className="mt-2 grid size-9 shrink-0 place-items-center" title={name || 'You'}>
        <UserAvatar name={name} avatar={avatar} size={28} />
      </div>
    </nav>
  );
}
