// Copy-to-clipboard with brief feedback: the button shows "copied" (or "failed") for COPY_FEEDBACK_MS, then resets.
// Kept free of React and the DOM so the state changes can be tested on their own.

export type CopyState = 'idle' | 'copied' | 'failed';
export const COPY_FEEDBACK_MS = 1500;

interface Timers { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void }
const realTimers: Timers = { set: (fn, ms) => setTimeout(fn, ms), clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>) };

export interface CopyController {
  copy(text: string): Promise<CopyState>;
  /** Cancels a pending reset (on unmount). */
  dispose(): void;
}

/** `write` is undefined when the clipboard API isn't available; that counts as a failure, like a rejected write. */
export function createCopyController(opts: { write: ((text: string) => Promise<void>) | undefined; onChange(state: CopyState): void; delayMs?: number; timers?: Timers }): CopyController {
  const timers = opts.timers ?? realTimers;
  let pending: unknown;
  const cancel = () => { if (pending !== undefined) { timers.clear(pending); pending = undefined; } };
  return {
    async copy(text) {
      let state: CopyState;
      try {
        if (!opts.write) throw new Error('Clipboard unavailable');
        await opts.write(text);
        state = 'copied';
      } catch {
        state = 'failed';
      }
      // A second click restarts the countdown rather than letting the first one reset the icon early.
      cancel();
      opts.onChange(state);
      pending = timers.set(() => { pending = undefined; opts.onChange('idle'); }, opts.delayMs ?? COPY_FEEDBACK_MS);
      return state;
    },
    dispose: cancel,
  };
}

export function clipboardWriter(): ((text: string) => Promise<void>) | undefined {
  const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
  return clipboard?.writeText ? text => clipboard.writeText(text) : undefined;
}
