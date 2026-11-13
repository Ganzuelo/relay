import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

/** One clickable row in the panel beside the rail. */
export function PanelRow({ active, onClick, className, children }: { active?: boolean; onClick(): void; className?: string; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-current={active ? 'page' : undefined}
      className={cn('flex min-h-11 w-full shrink-0 items-center gap-2.5 rounded-sm px-2.5 py-1.5 text-left text-[13px] hover:bg-accent', active && 'bg-accent font-medium', className)}>
      {children}
    </button>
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
