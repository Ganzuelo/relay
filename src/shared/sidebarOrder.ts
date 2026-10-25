/** Grok Bot keeps pinned agents in a stored id list: new pins append, and that order is stable. */

export function withPinnedAgent(ids: readonly string[] | undefined, id: string): string[] {
  if (!id) return ids ? [...ids] : [];
  const list = ids ?? [];
  return list.includes(id) ? [...list] : [...list, id];
}

export function withoutPinnedAgent(ids: readonly string[] | undefined, id: string): string[] {
  return (ids ?? []).filter(x => x !== id);
}

export function samePinList(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const left = a ?? [];
  const right = b ?? [];
  return left.length === right.length && left.every((id, i) => id === right[i]);
}

/** Rank by most recent activity (0 = newest). Used so hovering the list can freeze that order. */
export function activityOrder<B extends { id: string; lastActivityAt: number }>(bots: readonly B[]): Map<string, number> {
  return new Map([...bots].sort((a, b) => b.lastActivityAt - a.lastActivityAt).map((b, i) => [b.id, i]));
}

/**
 * Pinned agents stay in pin-list order; everyone else follows by recent activity.
 * `heldActivity` is a frozen activity ranking (id → rank) so the unpinned rows don't jump under the pointer.
 */
export function sortSidebarAgents<B extends { id: string; lastActivityAt: number }>(
  bots: readonly B[],
  pinnedIds: readonly string[] | undefined,
  heldActivity?: Map<string, number> | null,
): B[] {
  const pinPos = new Map((pinnedIds ?? []).map((id, i) => [id, i]));
  const activity = heldActivity ?? activityOrder(bots);
  return [...bots].sort((a, b) => {
    const pa = pinPos.has(a.id);
    const pb = pinPos.has(b.id);
    if (pa !== pb) return pa ? -1 : 1;
    if (pa) return pinPos.get(a.id)! - pinPos.get(b.id)!;
    const ia = activity.get(a.id) ?? -1 - a.lastActivityAt / 1e15;
    const ib = activity.get(b.id) ?? -1 - b.lastActivityAt / 1e15;
    return ia - ib;
  });
}
