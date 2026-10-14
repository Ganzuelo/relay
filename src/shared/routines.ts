import type { RoutineTrigger, RoutineInput } from './types';

// Five-field cron: numbers, lists, ranges and steps. Day-of-month and weekday use cron's OR rule.
export function cronFields(expression: string): Set<number>[] {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) throw new Error('Use five cron fields: minute hour day month weekday.');
  return fields.map((field, index) => {
    const [min, max] = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]][index];
    const values = new Set<number>();
    for (const part of field.split(',')) {
      const match = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
      if (!match) throw new Error(`Invalid cron field: ${field}`);
      const step = match[2] ? Number(match[2]) : 1;
      const range = match[1] === '*' ? [min, max] : match[1].split('-').map(Number);
      const start = range[0], end = range[1] ?? (match[2] ? max : start);
      if (step < 1 || step > max + 1 || start < min || end > max || start > end) throw new Error(`Invalid cron field: ${field}`);
      for (let n = start; n <= end; n += step) values.add(index === 4 && n === 7 ? 0 : n);
    }
    return values;
  });
}

export function validateRoutine(input: RoutineInput): RoutineInput {
  if (!input || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 100) throw new Error('Give the routine a name (up to 100 characters).');
  if (typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > 14000) throw new Error('Add instructions (up to 14,000 characters).');
  if (typeof input.enabled !== 'boolean' || !input.trigger) throw new Error('Choose a trigger and whether the routine is enabled.');
  const t = input.trigger;
  switch (t.type) {
    case 'cron':
      if (typeof t.expression !== 'string' || typeof t.timezone !== 'string') throw new Error('Choose a cron expression and time zone.');
      cronFields(t.expression);
      try { new Intl.DateTimeFormat('en-US', { timeZone: t.timezone }).format(); } catch { throw new Error('Choose a valid IANA time zone, e.g. America/New_York.'); }
      break;
    case 'interval': if (!Number.isInteger(t.minutes) || t.minutes < 1 || t.minutes > 525600) throw new Error('Interval must be between 1 and 525,600 minutes.'); break;
    case 'once': if (!Number.isFinite(t.at) || t.at <= Date.now()) throw new Error('Choose a future date and time.'); break;
    case 'webhook': break;
    default: throw new Error('Unknown routine trigger.');
  }
  return { name: input.name.trim(), prompt: input.prompt.trim(), enabled: input.enabled, trigger: structuredClone(t) };
}

export function nextOccurrence(trigger: RoutineTrigger, after: number): number | undefined {
  if (trigger.type === 'webhook') return undefined;
  if (trigger.type === 'interval') return after + trigger.minutes * 60000;
  if (trigger.type === 'once') return trigger.at > after ? trigger.at : undefined;
  const fields = cronFields(trigger.expression);
  const raw = trigger.expression.trim().split(/\s+/);
  const format = new Intl.DateTimeFormat('en-US', { timeZone: trigger.timezone, minute: 'numeric', hour: 'numeric', hourCycle: 'h23', day: 'numeric', month: 'numeric', weekday: 'short' });
  // Bound impossible schedules (e.g. February 31). Includes the next leap day.
  const end = after + 8 * 366 * 86400000;
  for (let time = Math.floor(after / 60000) * 60000 + 60000; time < end;) {
    const p = Object.fromEntries(format.formatToParts(time).map(p => [p.type, p.value]));
    const dom = fields[2].has(Number(p.day));
    const dow = fields[4].has(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday));
    const dayMatches = raw[2].startsWith('*') || raw[4].startsWith('*') ? dom && dow : dom || dow;
    const minute = Number(p.minute);
    if (!fields[3].has(Number(p.month)) || !dayMatches || !fields[1].has(Number(p.hour))) {
      // Advance to the next local hour. Keeping UTC monotonic handles DST's missing/repeated hours.
      time += (60 - minute) * 60000; continue;
    }
    if (fields[0].has(minute)) return time;
    const nextMinute = [...fields[0]].filter(n => n > minute).sort((a,b) => a-b)[0] ?? 60;
    time += (nextMinute - minute) * 60000;
  }
  throw new Error('This cron expression has no occurrence in the next eight years.');
}

export function triggerLabel(t: RoutineTrigger): string {
  if (t.type === 'webhook') return 'When a webhook arrives';
  if (t.type === 'interval') return `Every ${t.minutes} minute${t.minutes === 1 ? '' : 's'}`;
  if (t.type === 'once') return new Date(t.at).toLocaleString();
  const p = t.expression.trim().split(/\s+/);
  const clock = `${p[1].padStart(2, '0')}:${p[0].padStart(2, '0')}`;
  if (/^\d+$/.test(p[0]) && /^\d+$/.test(p[1]) && p[2] === '*' && p[3] === '*') {
    if (p[4] === '*') return `Daily at ${clock} · ${t.timezone}`;
    if (p[4] === '1-5') return `Weekdays at ${clock} · ${t.timezone}`;
    if (/^[0-6]$/.test(p[4])) return `Every ${['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][Number(p[4])]} at ${clock} · ${t.timezone}`;
  }
  return `${t.expression} · ${t.timezone}`;
}
