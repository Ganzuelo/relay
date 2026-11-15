import type { ComponentProps } from 'react';
import * as RadioGroupPrimitive from '@radix-ui/react-radio-group';
import { Circle } from 'lucide-react';
import { cn } from '../../lib/cn';
export function RadioGroup({ className, ...props }: ComponentProps<typeof RadioGroupPrimitive.Root>) {
  return <RadioGroupPrimitive.Root data-slot="radio-group" className={cn('grid gap-2', className)} {...props} />;
}
export function RadioGroupItem({ className, ...props }: ComponentProps<typeof RadioGroupPrimitive.Item>) {
  return <RadioGroupPrimitive.Item data-slot="radio-group-item" className={cn('aspect-square size-4 shrink-0 rounded-full border border-input text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50', className)} {...props}>
    <RadioGroupPrimitive.Indicator className="flex items-center justify-center"><Circle className="size-2 fill-current" /></RadioGroupPrimitive.Indicator>
  </RadioGroupPrimitive.Item>;
}

/** A labelled tile composed from the same shadcn RadioGroup item. */
export function RadioChoice({ className, children, ...props }: ComponentProps<typeof RadioGroupPrimitive.Item>) {
  return <RadioGroupPrimitive.Item data-slot="radio-group-item" className={cn('relative text-left outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring', className)} {...props}>{children}</RadioGroupPrimitive.Item>;
}
