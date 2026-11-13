// Small shared controls, styled as in the mock. Use these before writing a new button or switch.
import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

/** Outline button: secondary actions and icon buttons. */
export const ghostButton = 'no-drag inline-flex h-9 min-w-9 items-center justify-center gap-1.5 rounded-sm border bg-background px-2.5 text-[13px] font-medium hover:bg-accent';
/** Filled button: the one main action of a view. */
export const solidButton = 'no-drag inline-flex h-9 items-center justify-center gap-1.5 rounded-sm bg-primary px-3.5 text-[13px] font-medium text-primary-foreground hover:opacity-90';

export function Switch({ on, label, onChange }: { on: boolean; label: string; onChange(next: boolean): void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
      className={cn('relative h-6 w-10 shrink-0 rounded-full', on ? 'bg-primary' : 'bg-input')}>
      <span className={cn('absolute left-0.5 top-0.5 size-5 rounded-full bg-background shadow-sm transition-transform motion-reduce:transition-none', on && 'translate-x-4')} />
    </button>
  );
}

/** A bordered surface with an optional title bar. */
export function Card({ title, action, className, children }: { title?: string; action?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={cn('rounded-md border bg-card', className)}>
      {title && (
        <div className="flex min-h-12 items-center justify-between border-b px-4 py-2">
          <h2 className="text-sm font-semibold">{title}</h2>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}
