import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './collapsible';
import { cn } from '../../lib/cn';

/** shadcn-style accordion built on the shared Collapsible (Radix) already in the dependency set. */
export function Accordion({ children, className }: { children: ReactNode; className?: string }) {
  return <div data-slot="accordion" className={cn('flex flex-col', className)}>{children}</div>;
}
export function AccordionItem({ title, children, defaultOpen, className }: { title: string; children: ReactNode; defaultOpen?: boolean; className?: string }) {
  return (
    <Collapsible defaultOpen={defaultOpen} className={cn('border-b last:border-b-0', className)}>
      <CollapsibleTrigger className="group flex w-full items-center gap-2 py-3 text-left text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none" />
        <span className="min-w-0 flex-1">{title}</span>
      </CollapsibleTrigger>
      <CollapsibleContent><div className="pb-3 pl-6 text-sm">{children}</div></CollapsibleContent>
    </Collapsible>
  );
}
