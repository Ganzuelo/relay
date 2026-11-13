// App state lives outside React. Components subscribe to the slice they read, so a streamed token
// re-renders the message it belongs to and nothing else.
import { useSyncExternalStore } from 'react';
import type { AppEvent, AppState } from '../../shared/types';
import { relay } from '../bridge';
import { reduce } from './reduce';

/** A tiny store: get, set, subscribe, and a selector hook. Selectors must return a stored reference, not a new object. */
export function createStore<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  const get = () => value;
  const set = (next: T | ((current: T) => T)) => {
    const resolved = typeof next === 'function' ? (next as (current: T) => T)(value) : next;
    if (Object.is(resolved, value)) return;
    value = resolved;
    for (const listener of listeners) listener();
  };
  const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
  const use = <S,>(selector: (state: T) => S): S => useSyncExternalStore(subscribe, () => selector(value));
  return { get, set, subscribe, use };
}

const app = createStore<AppState | null>(null);
const signals = new Set<(event: AppEvent) => void>();

/** Events that ask the window to do something (open an agent, show a notification) rather than change state. */
export function onSignal(listener: (event: AppEvent) => void) { signals.add(listener); return () => { signals.delete(listener); }; }

let started = false;
/** Connects the store to the main process. Safe to call more than once. */
export function startAppState() {
  if (started) return;
  started = true;
  // Subscribe first so no event is lost between the snapshot and the subscription.
  const queued: AppEvent[] = [];
  const apply = (event: AppEvent) => {
    app.set(state => (state ? reduce(state, event) : state));
    for (const listener of signals) listener(event);
  };
  relay().onEvent(event => { if (app.get()) apply(event); else queued.push(event); });
  void relay().getState().then(state => {
    app.set(state);
    // Deltas may already be in the snapshot; replaying them would duplicate text. Whole-object events are idempotent.
    for (const event of queued) if (event.type !== 'message-delta') apply(event);
  });
}

/** True once the first snapshot has arrived. */
export const useReady = () => app.use(state => state !== null);

/** Reads a slice of app state. Only call below <Shell>, which renders after the snapshot arrives. */
export function useApp<S>(selector: (state: AppState) => S): S {
  return app.use(state => selector(state as AppState));
}
