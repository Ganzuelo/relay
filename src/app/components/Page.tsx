import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

/**
 * A page in the main area. The header doubles as the window's drag strip. Window controls live in a
 * bar that slides down from the top edge on hover, so the header's actions sit flush right.
 */
export function Page({ title, titleBadge, subtitle, leading, actions, breadcrumb, flush, children }: {
  title: string; titleBadge?: ReactNode; subtitle?: ReactNode; leading?: ReactNode; actions?: ReactNode; breadcrumb?: ReactNode; /** No padding around the body. */ flush?: boolean; children?: ReactNode;
}) {
  return (
    <div className="@container/page flex h-full min-h-0 min-w-0 flex-col">
      <header className="drag flex h-(--header) shrink-0 items-center gap-3 border-b px-6 @max-[32rem]/page:h-auto @max-[32rem]/page:min-h-(--header) @max-[32rem]/page:flex-wrap @max-[32rem]/page:py-3">
        {leading}
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            {breadcrumb ?? <h1 className={cn('min-w-0 truncate text-[15px] font-semibold leading-tight', titleBadge && 'max-w-1/2 shrink-0')}>{title}</h1>}
            {titleBadge}
          </div>
          {subtitle && <div className="truncate text-xs text-muted-foreground">{subtitle}</div>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2 @max-[32rem]/page:basis-full @max-[32rem]/page:flex-wrap @max-[32rem]/page:justify-end">{actions}</div>}
      </header>
      <div className={cn('min-h-0 flex-1', flush ? 'overflow-hidden' : 'overflow-y-auto p-6 [scrollbar-gutter:stable]')}>{children}</div>
    </div>
  );
}

/** Says plainly that a screen is not built yet and which milestone brings it. */
export function Pending({ what, milestone, className }: { what: string; milestone: number; className?: string }) {
  return <p className={cn('max-w-prose rounded-md border border-dashed p-4 text-[13px] text-muted-foreground', className)}>{what} arrives in milestone {milestone}. Use the current app for this until then.</p>;
}
