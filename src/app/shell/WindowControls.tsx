import { useEffect, useRef, useState, type FocusEvent } from 'react';
import { Copy, Minus, Square, X } from 'lucide-react';
import type { WindowControlsState } from '../../shared/types';
import { Button } from '../components/ui/button';
import { cn } from '../lib/cn';

const CLOSE_DELAY_MS = 450;

/**
 * A window bar that opens above the app. Pointing at the top edge (or tabbing to a control) opens it: the
 * window grows upward by the bar's height so the app stays where it was on screen. When the window can't grow
 * (maximized, or already at the top of the screen) the app moves down instead. Either way the app gets the
 * bar's height as top padding (--window-bar-space) while it's open, so nothing is covered.
 * The hot strip, keep-open zone and buttons are no-drag so they receive hover; the bar's label drags the window.
 */
export function WindowControls() {
  const api = window.relay?.windowControls;
  const controls = api && typeof api.getState === 'function' && typeof api.onState === 'function' && typeof api.setBarOpen === 'function' ? api : undefined;
  const [state, setState] = useState<WindowControlsState | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const closeTimer = useRef<number | undefined>(undefined);
  const hovered = useRef(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!controls) return;
    let active = true;
    const off = controls.onState(next => { if (active) setState(next); });
    void controls.getState().then(next => { if (active) setState(next); }).catch(() => {});
    return () => { active = false; off(); };
  }, [controls]);

  const visible = !!controls && !!state?.enabled && !state.fullscreen;
  const shown = visible && open;
  useEffect(() => {
    if (!controls || !visible) return;
    const style = document.documentElement.style;
    if (shown) style.setProperty('--window-bar-space', '40px'); else style.removeProperty('--window-bar-space');
    void controls.setBarOpen(shown).catch(() => {});
  }, [controls, visible, shown]);
  useEffect(() => () => {
    window.clearTimeout(closeTimer.current);
    document.documentElement.style.removeProperty('--window-bar-space');
    void window.relay?.windowControls?.setBarOpen?.(false)?.catch(() => {});
  }, []);

  if (!controls || !visible) return null;
  const show = () => { window.clearTimeout(closeTimer.current); setOpen(true); };
  // Closes only if, once the grace period is over, the pointer is outside and focus isn't on a control. Checking
  // then (not at the event) rides out the brief window blur a resize can cause.
  const hideSoon = () => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => { if (!hovered.current && !root.current?.contains(document.activeElement)) setOpen(false); }, CLOSE_DELAY_MS);
  };
  const enter = () => { hovered.current = true; show(); };
  const leave = () => { hovered.current = false; hideSoon(); };
  const onBlur = (e: FocusEvent) => { if (!root.current?.contains(e.relatedTarget as Node | null)) hideSoon(); };
  const run = (action: () => Promise<void>) => { setError(''); void action().catch(() => setError('Window action failed. Try again.')); };

  // mousedown is cancelled so a click doesn't leave focus on a button (which would hold the bar open); keyboard focus still works.
  return <div ref={root} className="window-controls fixed inset-x-0 top-0 z-[100] h-2" role="group" aria-label="Window controls"
    onMouseEnter={enter} onMouseLeave={leave} onFocus={show} onBlur={onBlur} onMouseDown={e => e.preventDefault()}>
    <div className={cn('window-bar absolute inset-x-0 top-0 flex h-10 items-center border-b bg-sidebar', !shown && '-translate-y-[calc(100%+4px)]')}>
      <span className="drag flex h-full flex-1 items-center pl-4 text-xs font-medium text-muted-foreground">Relay</span>
      <div className="no-drag flex h-full items-center">
        <Button variant="ghost" size="icon" aria-label="Minimize window" title="Minimize" className="h-full w-12 rounded-none" onClick={() => run(() => controls.minimize())}><Minus aria-hidden className="size-4" /></Button>
        <Button variant="ghost" size="icon" aria-label={state!.maximized ? 'Restore window' : 'Maximize window'} title={state!.maximized ? 'Restore' : 'Maximize'} className="h-full w-12 rounded-none" onClick={() => run(() => controls.toggleMaximize())}>{state!.maximized ? <Copy aria-hidden className="size-3.5" /> : <Square aria-hidden className="size-3.5" />}</Button>
        <Button variant="ghost" size="icon" aria-label="Close window" title="Close" className="h-full w-12 rounded-none hover:bg-danger hover:text-white focus-visible:bg-danger focus-visible:text-white" onClick={() => run(() => controls.close())}><X aria-hidden className="size-4" /></Button>
      </div>
    </div>
    {/* The window grows upward under a still pointer, leaving it just below the bar; this keeps the bar open there. */}
    {shown && <div aria-hidden className="window-bar-keep no-drag absolute inset-x-0 top-10 h-3" />}
    <div aria-hidden className="no-drag absolute inset-x-0 top-0 h-2" />
    {error && <span role="alert" className="absolute right-2 top-12 w-48 rounded-md border bg-background p-2 text-xs text-danger">{error}</span>}
  </div>;
}
