import { Plus, Search } from 'lucide-react';
import { ghostButton } from '../components/controls';
import { Hint } from '../components/ui/tooltip';
import type { Feature } from '../features/types';
import { navigate, setQuery, useRawQuery } from '../state/ui';

/** The panel beside the rail: the current feature's title, its "+" action, a search box and its list. */
export function Panel({ feature }: { feature: Feature }) {
  const query = useRawQuery();
  const List = feature.Panel!;
  return (
    <aside aria-label={feature.title} className="flex w-70 shrink-0 flex-col border-r bg-sidebar">
      <div className="drag flex h-(--header) shrink-0 items-center justify-between gap-2 border-b pl-4 pr-3">
        <h2 className="text-[15px] font-semibold">{feature.title}</h2>
        {feature.create && (
          <Hint label={feature.create.label} side="bottom">
            <button type="button" aria-label={feature.create.label} onClick={() => navigate(feature.create!.route)} className={ghostButton}><Plus aria-hidden className="size-4" /></button>
          </Hint>
        )}
      </div>
      <div className="px-3 pb-1 pt-3">
        <label className="flex h-9 items-center gap-2 rounded-sm border border-input bg-background px-2.5 text-muted-foreground focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring">
          <Search aria-hidden className="size-3.75 shrink-0" />
          <span className="sr-only">Search {feature.title.toLowerCase()}</span>
          <input type="search" placeholder="Search…" value={query} onChange={e => setQuery(e.target.value)}
            className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground" />
        </label>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2"><List /></div>
    </aside>
  );
}
