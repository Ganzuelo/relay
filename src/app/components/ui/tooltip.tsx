import * as React from 'react';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import { cn } from '../../lib/cn';

export function TooltipProvider({ delayDuration = 300, ...props }: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return <TooltipPrimitive.Provider delayDuration={delayDuration} {...props} />;
}

export const Tooltip = TooltipPrimitive.Root;
export const TooltipTrigger = TooltipPrimitive.Trigger;

export function TooltipContent({ className, sideOffset = 6, ...props }: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content sideOffset={sideOffset}
        className={cn('z-50 rounded-sm bg-primary px-2.5 py-1.5 text-xs font-medium leading-none text-primary-foreground animate-in fade-in-0 zoom-in-95', className)} {...props} />
    </TooltipPrimitive.Portal>
  );
}

/** A tooltip that only appears when `show` is true (labels for icon-only buttons). */
export function Hint({ label, show = true, side = 'right', children }: { label: string; show?: boolean; side?: 'right' | 'top' | 'bottom'; children: React.ReactElement }) {
  if (!show) return children;
  return <Tooltip><TooltipTrigger asChild>{children}</TooltipTrigger><TooltipContent side={side}>{label}</TooltipContent></Tooltip>;
}
