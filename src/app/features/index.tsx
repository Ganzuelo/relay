// The feature list. To add a feature: create features/<name>/index.tsx exporting a Feature, then add it here.
// `sections` sets the rail order; `settings` is reachable from the user's avatar and has no rail button.
import { Settings } from 'lucide-react';
import { Page, Pending } from '../components/Page';
import { agents } from './agents';
import { plugins } from './plugins';
import { projects } from './projects';
import { tasks } from './tasks';
import type { Feature } from './types';

function SettingsPage() {
  return <Page title="Settings"><Pending what="Settings" milestone={5} /></Page>;
}

export const settings: Feature = { id: 'settings', title: 'Settings', icon: Settings, Page: SettingsPage };

export const sections: Feature[] = [agents, projects, tasks, plugins];
const pages: Feature[] = [...sections, settings];
export const featureFor = (id: string): Feature => pages.find(f => f.id === id) ?? agents;
