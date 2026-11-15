import { createContext, useContext, useState, type ReactNode } from 'react';
import { cn } from '../../lib/cn';

const Ctx = createContext<{ value: string; set(v: string): void }>({ value: '', set: () => {} });

export function Tabs({ defaultValue, children, className }: { defaultValue: string; children: ReactNode; className?: string }) {
  const [value, set] = useState(defaultValue);
  return <Ctx.Provider value={{ value, set }}><div data-slot="tabs" className={cn('flex flex-col gap-3', className)}>{children}</div></Ctx.Provider>;
}
export function TabsList({ children, className }: { children: ReactNode; className?: string }) {
  return <div data-slot="tabs-list" role="tablist" className={cn('inline-flex w-fit max-w-full flex-wrap items-center gap-1 rounded-md bg-muted p-1', className)}>{children}</div>;
}
export function TabsTrigger({ value, children, className }: { value: string; children: ReactNode; className?: string }) {
  const { value: active, set } = useContext(Ctx);
  const selected = active === value;
  return (
    <button data-slot="tabs-trigger" type="button" role="tab" aria-selected={selected} data-state={selected ? 'active' : 'inactive'} onClick={() => set(value)}
      className={cn('inline-flex h-7 items-center justify-center whitespace-nowrap rounded-sm px-2.5 text-[13px] font-medium text-muted-foreground transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-sm', className)}>
      {children}
    </button>
  );
}
export function TabsContent({ value, children, className }: { value: string; children: ReactNode; className?: string }) {
  const { value: active } = useContext(Ctx);
  if (active !== value) return null;
  return <div data-slot="tabs-content" role="tabpanel" className={className}>{children}</div>;
}
