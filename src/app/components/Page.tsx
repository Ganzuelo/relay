import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

/**
 * A page in the main area. The header doubles as the window's drag strip; on Windows the native
 * minimize/maximize/close buttons float over its right end, so it keeps that corner clear.
 */
export function Page({ title, subtitle, leading, actions, flush, children }: {
  title: string; subtitle?: ReactNode; leading?: ReactNode; actions?: ReactNode; /** No padding around the body. */ flush?: boolean; children?: ReactNode;
}) {
  return (
    <div className="flex h-full min-w-0 flex-col">
      <header className="drag flex h-(--header) shrink-0 items-center gap-3 border-b pl-6 pr-36">
        {leading}
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[15px] font-semibold leading-tight">{title}</h1>
          {subtitle && <div className="truncate text-xs text-muted-foreground">{subtitle}</div>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </header>
      <div className={cn('min-h-0 flex-1 overflow-y-auto', !flush && 'p-6')}>{children}</div>
    </div>
  );
}

/** Says plainly that a screen is not built yet and which milestone brings it. */
export function Pending({ what, milestone, className }: { what: string; milestone: number; className?: string }) {
  return <p className={cn('max-w-prose rounded-md border border-dashed p-4 text-[13px] text-muted-foreground', className)}>{what} arrives in milestone {milestone}. Use the current app for this until then.</p>;
}
