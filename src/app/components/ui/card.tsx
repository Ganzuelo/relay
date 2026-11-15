import type { ComponentProps } from 'react';
import { cn } from '../../lib/cn';
export function Card({ className, ...props }: ComponentProps<'section'>) { return <section data-slot="card" className={cn('rounded-md border bg-card text-foreground', className)} {...props} />; }
export function CardHeader({ className, ...props }: ComponentProps<'div'>) { return <div data-slot="card-header" className={cn('flex min-h-12 items-center justify-between border-b px-4 py-2', className)} {...props} />; }
export function CardTitle({ className, ...props }: ComponentProps<'h2'>) { return <h2 data-slot="card-title" className={cn('text-sm font-semibold', className)} {...props} />; }
