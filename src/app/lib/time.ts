/** A short "how long ago" for lists: "now", "5m ago", "3h ago", "Yesterday", then a date. */
export function ago(timestamp: number, now = Date.now()): string {
  const minutes = Math.floor((now - timestamp) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  if (hours < 48) return 'Yesterday';
  return new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Clock time for a message: "14:05" (in the user's locale). */
export const clock = (timestamp: number) => new Date(timestamp).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/** A day separator in a conversation: "Today 14:05", "Yesterday 09:12", then "Mon 3 Nov 18:40". */
export function dayLabel(timestamp: number, now = Date.now()): string {
  const day = (t: number) => new Date(t).toDateString();
  const yesterday = now - 86_400_000;
  const when = day(timestamp) === day(now) ? 'Today' : day(timestamp) === day(yesterday) ? 'Yesterday'
    : new Date(timestamp).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  return `${when} ${clock(timestamp)}`;
}

/** "42s", "3m 05s", "1h 12m". */
export function duration(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}
