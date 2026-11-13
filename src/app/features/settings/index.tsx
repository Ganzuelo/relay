// Settings: off the rail (the user's avatar and Ctrl+, open it). The panel lists the sections; `settings/<section>`
// shows one, and `settings` alone shows the first. Every control saves as it changes, so there is no Save button.
// Not carried over from the old Settings: Extensions and Roles (elsewhere in the new app), the skills library,
// Computer (sandbox), SSH and routines.
import type { ComponentType } from 'react';
import { Bell, Bot, Info, KeyRound, Palette, Settings as SettingsIcon, UserRound, type LucideIcon } from 'lucide-react';
import { Page } from '../../components/Page';
import { PanelEmpty, PanelRow } from '../../components/PanelRow';
import { navigate, useQuery, useRoute, type Route } from '../../state/ui';
import type { Feature } from '../types';
import { About } from './About';
import { AgentsSettings } from './Agents';
import { Appearance } from './Appearance';
import { Models } from './Models';
import { Notifications } from './Notifications';
import { You } from './You';

interface Section { id: string; title: string; icon: LucideIcon; Body: ComponentType }

const SECTIONS: Section[] = [
  { id: 'you', title: 'You', icon: UserRound, Body: You },
  { id: 'appearance', title: 'Appearance', icon: Palette, Body: Appearance },
  { id: 'models', title: 'Models and accounts', icon: KeyRound, Body: Models },
  { id: 'agents', title: 'Agents', icon: Bot, Body: AgentsSettings },
  { id: 'notifications', title: 'Notifications and shortcuts', icon: Bell, Body: Notifications },
  { id: 'about', title: 'About', icon: Info, Body: About },
];

const sectionFor = (id?: string) => SECTIONS.find(s => s.id === id) ?? SECTIONS[0];

function SettingsPanel() {
  const current = sectionFor(useRoute().id).id;
  const query = useQuery();
  const shown = SECTIONS.filter(s => s.title.toLowerCase().includes(query));
  if (!shown.length) return <PanelEmpty>No section matches that search.</PanelEmpty>;
  return <>{shown.map(({ id, title, icon: Icon }) => (
    <PanelRow key={id} active={id === current} onClick={() => navigate({ feature: 'settings', id })}>
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{title}</span>
    </PanelRow>
  ))}</>;
}

function SettingsPage({ route }: { route: Route }) {
  const { id, title, Body } = sectionFor(route.id);
  return (
    <Page title={title} subtitle="Settings">
      {/* Keyed by section so a half-typed field or an open confirmation doesn't carry into the next one. */}
      <div key={id} className="flex max-w-160 flex-col gap-5"><Body /></div>
    </Page>
  );
}

export const settings: Feature = { id: 'settings', title: 'Settings', icon: SettingsIcon, Panel: SettingsPanel, Page: SettingsPage };
