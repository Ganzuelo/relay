import { cn } from '../../lib/cn';

export function Progress({ value, max = 100, className, 'aria-label': ariaLabel }: { value: number; max?: number; className?: string; 'aria-label'?: string }) {
  const pct = Math.max(0, Math.min(100, max > 0 ? (value / max) * 100 : 0));
  return (
    <div data-slot="progress" role="progressbar" aria-label={ariaLabel} aria-valuemin={0} aria-valuemax={max} aria-valuenow={Math.round(value)} className={cn('h-2 w-full overflow-hidden rounded-full bg-input', className)}>
      <div className="h-full rounded-full bg-primary transition-[width] motion-reduce:transition-none" style={{ width: `${pct}%` }} />
    </div>
  );
}
