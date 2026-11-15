import type { ComponentProps } from 'react';
import { cn } from '../../lib/cn';
export function Badge({ className, ...props }: ComponentProps<'span'>) {
  return <span data-slot="badge" className={cn('inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-px text-[11px] font-medium', className)} {...props} />;
}
