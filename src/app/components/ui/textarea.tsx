import type { ComponentProps } from 'react';
import { cn } from '../../lib/cn';
export function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  return <textarea data-slot="textarea" className={cn('flex min-h-16 w-full rounded-sm border border-input bg-transparent px-2.5 py-2 text-[13px] placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-danger', className)} {...props} />;
}
