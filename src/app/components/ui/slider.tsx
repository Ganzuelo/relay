import type { ComponentProps } from 'react';
import { cn } from '../../lib/cn';

/** shadcn-style slider over a native range input (no Radix slider package in the dependency set). */
export function Slider({ className, ...props }: ComponentProps<'input'>) {
  return <input data-slot="slider" type="range" className={cn('h-4 w-full cursor-pointer appearance-none bg-transparent accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 [&::-webkit-slider-runnable-track]:h-1 [&::-webkit-slider-runnable-track]:rounded-full [&::-webkit-slider-runnable-track]:bg-input [&::-webkit-slider-thumb]:mt-[-5px] [&::-webkit-slider-thumb]:size-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-primary', className)} {...props} />;
}
