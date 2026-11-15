// A centred dialog over the app, for short create flows. Focus is trapped inside and Escape closes it.
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog';
import type { ComponentProps, ReactNode } from 'react';

/** `footer` stays pinned under the scrolling body; `className` sizes the dialog. */
export function Modal({ title, subtitle, footer, className, onClose, onCloseAutoFocus, children }: {
  title: string; subtitle?: string; footer?: ReactNode; className?: string; onClose(): void; onCloseAutoFocus?: ComponentProps<typeof DialogContent>['onCloseAutoFocus']; children: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
        <DialogContent className={className} onCloseAutoFocus={onCloseAutoFocus}>
          <div className="flex shrink-0 items-start gap-3 border-b px-6 py-4">
            <div className="min-w-0 flex-1">
              <DialogTitle className="pr-8 text-[15px] font-semibold leading-tight">{title}</DialogTitle>
              <DialogDescription className={subtitle ? 'mt-0.5 text-xs text-muted-foreground' : 'sr-only'}>{subtitle ?? title}</DialogDescription>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-6 [scrollbar-gutter:stable]">{children}</div>
          {footer && <div className="flex shrink-0 items-center gap-2 border-t px-6 py-4">{footer}</div>}
        </DialogContent>
    </Dialog>
  );
}
