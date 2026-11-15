import { Button } from './ui/button';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from '../lib/cn';

/** One clickable row in the panel beside the rail. */
export function PanelRow({ active, onClick, className, children, ...props }: Omit<ComponentProps<typeof Button>, 'onClick' | 'children'> & { active?: boolean; onClick(): void; children: ReactNode }) {
  return (
    <Button {...props} variant="ghost" size="default" type="button" onClick={onClick} aria-current={active ? 'page' : undefined}
      className={cn('flex min-h-11 w-full shrink-0 items-center gap-2.5 rounded-sm px-2.5 py-1.5 text-left text-[13px] hover:bg-accent', active && 'bg-accent font-medium', className)}>
      {children}
    </Button>
  );
}

/** A filter row: optional dot, label, count. */
export function FilterRow({ label, count, leading, active, onClick }: { label: string; count: number; leading?: ReactNode; active: boolean; onClick(): void }) {
  return (
    <PanelRow active={active} onClick={onClick}>
      {leading}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className="text-xs font-normal text-muted-foreground">{count}</span>
    </PanelRow>
  );
}

export function PanelEmpty({ children }: { children: ReactNode }) {
  return <p className="px-2.5 py-2 text-[13px] text-muted-foreground">{children}</p>;
}
