// The one place the new renderer reaches the main process. Screens import from here, never window.relay.
import type { RelayApi } from '../../shared/types';
import { mockBridge } from '../dev/mockBridge';

declare global { interface Window { relay: RelayApi } }

/** In a plain browser (design work on the Vite dev server) there is no preload, so sample data stands in. */
export const isPreview = typeof window !== 'undefined' && !window.relay;

export function relay(): RelayApi {
  return window.relay ?? mockBridge;
}
