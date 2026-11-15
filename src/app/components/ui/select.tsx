import type { ComponentProps } from 'react';
import * as SelectPrimitive from '@radix-ui/react-select';
import { Check, ChevronDown, ChevronUp } from 'lucide-react';
import { cn } from '../../lib/cn';

export const Select = SelectPrimitive.Root;
export const SelectValue = SelectPrimitive.Value;
export function SelectTrigger({ className, children, ...props }: ComponentProps<typeof SelectPrimitive.Trigger>) {
  return <SelectPrimitive.Trigger data-slot="select-trigger" className={cn('flex h-9 w-full min-w-0 items-center justify-between gap-2 rounded-sm border border-input bg-background px-2.5 py-2 text-[13px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 [&>span]:truncate', className)} {...props}>
    {children}<SelectPrimitive.Icon asChild><ChevronDown className="size-4 shrink-0 text-muted-foreground" /></SelectPrimitive.Icon>
  </SelectPrimitive.Trigger>;
}
export function SelectContent({ className, children, position = 'popper', ...props }: ComponentProps<typeof SelectPrimitive.Content>) {
  return <SelectPrimitive.Portal><SelectPrimitive.Content data-slot="select-content" position={position} sideOffset={4}
    className={cn('z-50 max-h-(--radix-select-content-available-height) min-w-(--radix-select-trigger-width) overflow-hidden rounded-md border bg-background text-foreground shadow-md data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0 motion-reduce:animate-none', className)} {...props}>
    <SelectPrimitive.ScrollUpButton className="flex justify-center py-1"><ChevronUp className="size-4" /></SelectPrimitive.ScrollUpButton>
    <SelectPrimitive.Viewport className="p-1">{children}</SelectPrimitive.Viewport>
    <SelectPrimitive.ScrollDownButton className="flex justify-center py-1"><ChevronDown className="size-4" /></SelectPrimitive.ScrollDownButton>
  </SelectPrimitive.Content></SelectPrimitive.Portal>;
}
export function SelectItem({ className, children, ...props }: ComponentProps<typeof SelectPrimitive.Item>) {
  return <SelectPrimitive.Item data-slot="select-item" className={cn('relative flex w-full cursor-default select-none items-center rounded-sm py-2 pl-2 pr-8 text-[13px] outline-none focus:bg-accent focus:text-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50', className)} {...props}>
    <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
    <span className="absolute right-2 flex size-4 items-center justify-center"><SelectPrimitive.ItemIndicator><Check className="size-4" /></SelectPrimitive.ItemIndicator></span>
  </SelectPrimitive.Item>;
}

export const SelectGroup = SelectPrimitive.Group;
export function SelectLabel({ className, ...props }: ComponentProps<typeof SelectPrimitive.Label>) {
  return <SelectPrimitive.Label data-slot="select-label" className={cn('px-2 pb-1 pt-2 text-xs text-muted-foreground', className)} {...props} />;
}

/** App adapter for data-driven choices. Maps an empty saved value to a nonempty Radix item value.
 * Options that carry a `group` are shown under that group's heading, in the order the groups first appear. */
const EMPTY = '__relay_empty_select_value__';
type FieldOption = { value: string; label: string; disabled?: boolean; group?: string };
export function SelectField({ value, onValueChange, options, disabled, placeholder, ...props }: ComponentProps<typeof SelectTrigger> & {
  value: string; onValueChange(value: string): void; options: FieldOption[]; placeholder?: string;
}) {
  const item = (o: FieldOption) => <SelectItem key={o.value} value={o.value === '' ? EMPTY : o.value} disabled={o.disabled}>{o.label}</SelectItem>;
  const groups = [...new Set(options.map(o => o.group))];
  return <Select value={value === '' ? EMPTY : value} disabled={disabled} onValueChange={next => onValueChange(next === EMPTY ? '' : next)}>
    <SelectTrigger {...props}><SelectValue placeholder={placeholder} /></SelectTrigger>
    <SelectContent>{groups.length === 1 && groups[0] === undefined ? options.map(item) : groups.map(group => (
      <SelectGroup key={group ?? ''}>
        {group && <SelectLabel>{group}</SelectLabel>}
        {options.filter(o => o.group === group).map(item)}
      </SelectGroup>
    ))}</SelectContent>
  </Select>;
}
