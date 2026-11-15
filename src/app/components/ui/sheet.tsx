import type { ComponentProps } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from '../../lib/cn';
import { Button } from './button';

export const Sheet = DialogPrimitive.Root;
export const SheetTrigger = DialogPrimitive.Trigger;
export const SheetTitle = DialogPrimitive.Title;
export const SheetDescription = DialogPrimitive.Description;

export function SheetFooter({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="sheet-footer" className={cn('mt-auto flex shrink-0 flex-wrap items-center justify-end gap-2 border-t bg-background p-6', className)} {...props} />;
}

/** Shadcn's right-side sheet, using the same Radix dialog primitives as the app's modals. */
export function SheetContent({ className, children, ...props }: ComponentProps<typeof DialogPrimitive.Content>) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="no-drag fixed inset-0 z-40 bg-black/50 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0 duration-200 motion-reduce:animate-none" />
      <DialogPrimitive.Content data-slot="sheet-content"
        className={cn('no-drag fixed inset-y-0 right-0 z-50 flex h-full min-w-0 w-full max-w-full flex-col overflow-hidden border-l bg-background sm:max-w-xl data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:slide-in-from-right data-[state=closed]:slide-out-to-right duration-200 motion-reduce:animate-none', className)} {...props}>
        {children}
        <DialogPrimitive.Close asChild><Button variant="ghost" size="icon" aria-label="Close details" className="absolute right-4 top-4 size-8 text-muted-foreground">
          <X aria-hidden className="size-4" />
        </Button></DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}
