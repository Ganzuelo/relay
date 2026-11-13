// The feature list. To add a feature: create features/<name>/index.tsx exporting a Feature, then add it here.
// `sections` sets the rail order; `settings` is reachable from the user's avatar and has no rail button.
import { agents } from './agents';
import { plugins } from './plugins';
import { projects } from './projects';
import { settings } from './settings';
import { tasks } from './tasks';
import type { Feature } from './types';

export const sections: Feature[] = [agents, projects, tasks, plugins];
const pages: Feature[] = [...sections, settings];
export const featureFor = (id: string): Feature => pages.find(f => f.id === id) ?? agents;
