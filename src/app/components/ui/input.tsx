import type { ComponentProps } from 'react';
import { cn } from '../../lib/cn';
export const inputStyles = 'flex h-9 w-full min-w-0 rounded-sm border border-input bg-background px-2.5 py-2 text-[13px] placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-danger';
export function Input({ className, ...props }: ComponentProps<'input'>) {
  return <input data-slot="input" className={cn(inputStyles, className)} {...props} />;
}
