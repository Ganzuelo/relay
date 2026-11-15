import type { ComponentProps } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/cn';

const alertVariants = cva('flex flex-col gap-1 rounded-md border px-3.5 py-3 text-sm', {
  variants: { variant: {
    default: 'bg-card text-foreground',
    info: 'border-info/40 bg-info/10 text-foreground',
    good: 'border-primary/40 bg-primary/10 text-foreground',
    warn: 'border-warn/40 bg-warn/10 text-foreground',
    destructive: 'border-danger/40 bg-danger/10 text-foreground',
  } },
  defaultVariants: { variant: 'default' },
});

export function Alert({ className, variant, role, ...props }: ComponentProps<'div'> & VariantProps<typeof alertVariants>) {
  return <div data-slot="alert" role={role ?? (variant === 'destructive' ? 'alert' : 'note')} className={cn(alertVariants({ variant }), className)} {...props} />;
}
export function AlertTitle({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="alert-title" className={cn('font-medium leading-tight', className)} {...props} />;
}
export function AlertDescription({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="alert-description" className={cn('text-[13px] leading-relaxed text-muted-foreground', className)} {...props} />;
}
