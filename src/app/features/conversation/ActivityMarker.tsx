import { useState, type ReactNode } from 'react';
import { ChevronRight, type LucideIcon } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../components/ui/collapsible';
import { cn } from '../../lib/cn';

export const markerRow = 'flex min-h-4 w-full items-center justify-start gap-2 text-left text-sm font-normal text-muted-foreground';
export const markerButton = cn(markerRow, 'h-auto rounded-sm p-0 hover:bg-transparent hover:text-foreground');

/** A compact activity line. Optional details use the same disclosure and spacing for every event. */
export function ActivityMarker({ icon: Icon, label, running, failed, children }: {
  icon: LucideIcon; label: ReactNode; running?: boolean; failed?: boolean; children?: ReactNode;
}) {
  const [open, setOpen] = useState(!!failed);
  const summary = <>
    <Icon aria-hidden className={cn('size-4 shrink-0', running && 'motion-safe:animate-spin', failed && 'text-danger')} />
    <span className={cn('relative min-w-0 flex-1 truncate', running && 'shimmer')}>{label}</span>
  </>;
  if (!children) return <div data-slot="activity-marker" className={markerRow}>{summary}</div>;
  return <Collapsible data-slot="activity-marker" open={open} onOpenChange={setOpen} className="flex min-w-0 flex-col gap-2.5">
    <CollapsibleTrigger asChild>
      <Button variant="ghost" className={markerButton}>
        {summary}
        <ChevronRight aria-hidden className={cn('size-3.5 shrink-0 transition-transform motion-reduce:transition-none', open && 'rotate-90')} />
      </Button>
    </CollapsibleTrigger>
    <CollapsibleContent>{children}</CollapsibleContent>
  </Collapsible>;
}
