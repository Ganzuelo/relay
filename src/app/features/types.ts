// What a feature gives the shell. Adding a feature means writing one of these and listing it in features/index.tsx;
// the rail, the panel beside it and the page area pick it up from there.
import type { ComponentType } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { Route } from '../state/ui';

export interface Feature {
  /** Also the `feature` part of its routes. */
  id: string;
  title: string;
  /** Shown on the rail. */
  icon: LucideIcon;
  /** The list in the panel beside the rail: items or filters. Read the search box with useQuery(). Features without one show no panel. */
  Panel?: ComponentType;
  /** The "+" in the panel header: goes to `route`, or calls `run` (to open a modal, for example). */
  create?: { label: string; route?: Route; run?(): void };
  /** Renders every route whose `feature` is this id. */
  Page: ComponentType<{ route: Route }>;
}
