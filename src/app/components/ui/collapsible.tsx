import type { ComponentProps } from 'react';
import * as CollapsiblePrimitive from '@radix-ui/react-collapsible';
import { ChevronRight } from 'lucide-react';
import { cn } from '../../lib/cn';

export function Collapsible(props: ComponentProps<typeof CollapsiblePrimitive.Root>) { return <CollapsiblePrimitive.Root data-slot="collapsible" {...props} />; }
export function CollapsibleTrigger(props: ComponentProps<typeof CollapsiblePrimitive.Trigger>) { return <CollapsiblePrimitive.Trigger data-slot="collapsible-trigger" {...props} />; }
export function CollapsibleContent(props: ComponentProps<typeof CollapsiblePrimitive.Content>) { return <CollapsiblePrimitive.Content data-slot="collapsible-content" {...props} />; }

/**
 * A trigger with a leading chevron that turns as it opens, for headings and "more" toggles. The chevron's glyph
 * carries about 6px of empty space on its left, so the right padding is wider to look even on hover; the
 * negative margin keeps the chevron lined up with the text above and below.
 */
export function CollapsibleToggle({ className, children, ...props }: ComponentProps<typeof CollapsiblePrimitive.Trigger>) {
  return (
    <CollapsiblePrimitive.Trigger data-slot="collapsible-trigger"
      className={cn('group -ml-1 inline-flex items-center gap-1.5 rounded-sm py-0.5 pl-1 pr-2.5 hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring', className)} {...props}>
      <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none" />
      {children}
    </CollapsiblePrimitive.Trigger>
  );
}
