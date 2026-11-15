// The feature list. To add a feature: create features/<name>/index.tsx exporting a Feature, then add it here.
// `sections` sets the rail order; Settings opens separately as a dialog over the workspace.
import { agents } from './agents';
import { plugins } from './plugins';
import { projects } from './projects';
import { routines } from './routines';
import { skills } from './skills';
import { tasks } from './tasks';
import type { Feature } from './types';

export const sections: Feature[] = [agents, projects, tasks, routines, plugins, skills];
export const featureFor = (id: string): Feature => sections.find(f => f.id === id) ?? agents;
