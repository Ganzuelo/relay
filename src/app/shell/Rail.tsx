import { Moon, Sun, Workflow } from 'lucide-react';
import type { ReactNode } from 'react';
import { resolveTheme } from '../../shared/launchTheme';
import { relay } from '../bridge';
import { UserAvatar } from '../components/identity';
import { Hint } from '../components/ui/tooltip';
import { sections } from '../features';
import { cn } from '../lib/cn';
import { useApp } from '../state/store';
import { isActive, navigate, showPanel, togglePanel, useRoute } from '../state/ui';

function RailButton({ label, active, onClick, children }: { label: string; active?: boolean; onClick(): void; children: ReactNode }) {
  return (
    <Hint label={label}>
      <button type="button" aria-label={label} aria-current={active ? 'page' : undefined} onClick={onClick}
        className={cn('grid size-11 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground', active && 'bg-accent text-foreground')}>
        {children}
      </button>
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

/** The icon rail: one button per feature, then the theme toggle and the user. Always visible. */
export function Rail() {
  const route = useRoute();
  const name = useApp(s => s.settings.userName);
  const avatar = useApp(s => s.settings.userAvatar);
  return (
    <nav aria-label="Primary" className="flex w-15 shrink-0 flex-col items-center gap-1.5 border-r bg-sidebar px-2 pb-3">
      <div role="img" aria-label="Relay" className="drag -mx-2 mb-1.5 grid h-(--header) shrink-0 place-items-center self-stretch border-b"><Workflow aria-hidden className="size-6.5" /></div>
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
      <ThemeToggle />
      <Hint label={`${name || 'You'} · Settings`}>
        <button type="button" aria-label="Settings" aria-current={isActive(route, 'settings') ? 'page' : undefined} onClick={() => { navigate({ feature: 'settings' }); showPanel(); }} className="mt-2 rounded-full">
          <UserAvatar name={name} avatar={avatar} />
        </button>
      </Hint>
    </nav>
  );
}
