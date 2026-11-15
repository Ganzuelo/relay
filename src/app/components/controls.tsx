// Small shared controls, styled as in the mock. Use these before writing a new button or switch.
import type { ReactNode } from 'react';
import { buttonVariants } from './ui/button';
import { inputStyles } from './ui/input';
import { Switch as SwitchControl } from './ui/switch';
import { Card as CardRoot, CardHeader, CardTitle } from './ui/card';

/** Outline button: secondary actions and icon buttons. */
export const ghostButton = buttonVariants({ variant: 'outline' });
/** Filled button: the one main action of a view. */
export const solidButton = buttonVariants();

/** Single- and multi-line text inputs in forms. Pair each with a visible <label>. */
export const textField = inputStyles;

export function Switch({ on, label, disabled, describedBy, onChange }: { on: boolean; label: string; disabled?: boolean; describedBy?: string; onChange(next: boolean): void }) {
  return (
    <SwitchControl checked={on} aria-label={label} aria-describedby={describedBy} disabled={disabled} onCheckedChange={onChange} />
  );
}

/** A bordered surface with an optional title bar. */
export function Card({ title, action, className, children }: { title?: string; action?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <CardRoot className={className}>
      {title && (
        <CardHeader>
          <CardTitle>{title}</CardTitle>
          {action}
        </CardHeader>
      )}
      {children}
    </CardRoot>
  );
}
