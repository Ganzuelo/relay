import type { ComponentProps } from 'react';
import { cn } from '../../lib/cn';

/** The raised content surface from shadcn's inset sidebar layout. */
export function SidebarInset({ className, ...props }: ComponentProps<'main'>) {
  return <main data-slot="sidebar-inset" className={cn('relative ml-2 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl bg-background shadow-[0_2px_12px_rgb(0_0_0/0.14)] dark:shadow-[0_2px_16px_rgb(0_0_0/0.35)]', className)} {...props} />;
}
