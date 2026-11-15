import { Check } from 'lucide-react';
import { cn } from '../../lib/cn';

/** shadcn-style checkbox. No Radix checkbox package is in the dependency set, so this is a button with checkbox semantics. */
export function Checkbox({ checked, onCheckedChange, disabled, className, id, 'aria-label': ariaLabel }: {
  checked: boolean; onCheckedChange(v: boolean): void; disabled?: boolean; className?: string; id?: string; 'aria-label'?: string;
}) {
  return (
    <button data-slot="checkbox" id={id} type="button" role="checkbox" aria-checked={checked} aria-label={ariaLabel} disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn('inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-input bg-background transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground', className)}
      data-state={checked ? 'checked' : 'unchecked'}>
      {checked && <Check aria-hidden className="size-3" />}
    </button>
  );
}
