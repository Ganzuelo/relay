// Development-only entry: the same component at 40 px sidebar size and 128 px, no demo timers.
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import '../styles.css';
import { AgentActivityAvatar } from '../components/AgentActivityAvatar';
import { Button } from '../components/ui/button';
import type { AgentPresence } from '../state/agentActivity';

const states: AgentPresence[] = [
  ...(['idle', 'listening', 'working', 'responding'] as const).map(activity => ({ activity, indicator: activity, label: activity })),
  { activity: 'idle', indicator: 'attention', label: 'Needs you' },
  { activity: 'idle', indicator: 'error', label: 'Stopped' },
];
function Preview() {
  const [dark, setDark] = useState(false);
  return <main data-theme={dark ? 'dark' : 'light'} className="h-full overflow-auto bg-background p-8 text-foreground">
    <h1 className="text-xl font-semibold">Agent avatar motion</h1>
    <p className="my-4 text-muted-foreground">40 px panel size and 128 px detail. Use system reduced motion to inspect static poses.</p>
    <Button variant="outline" onClick={() => setDark(!dark)}>Switch theme</Button>
    <div className="my-8 flex flex-wrap gap-10">{states.map(presence => <figure key={presence.indicator} className="flex flex-col items-center gap-8">
      <AgentActivityAvatar avatar={{ shape: 'circle', color: 'blue' }} presence={presence} seed={presence.label} size={40} />
      <AgentActivityAvatar avatar={{ shape: 'circle', color: 'blue' }} presence={presence} seed={presence.label} size={128} />
      <figcaption>{presence.label}</figcaption>
    </figure>)}</div>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Preview />);
