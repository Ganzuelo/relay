import { useEffect, useRef, type CSSProperties } from 'react';
import type { AvatarSpec } from '../../shared/types';
import type { AgentIndicator, AgentPresence } from '../state/agentActivity';
import { AgentAvatar } from './identity';
import './agent-avatar.css';

/** Decorative: the row supplies accessible status text once, without a live region. */
export function ActivityIndicator({ state }: { state: AgentIndicator }) {
  return <span className="agent-activity-badge" data-indicator={state} aria-hidden="true">
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      {state === 'idle' && <circle className="activity-neutral" cx="8" cy="8" r="2.5" fill="currentColor" stroke="none" />}
      {state === 'listening' && <g className="activity-wave">{[5, 8, 11].map((x, i) => <path key={x} d={`M${x} ${i === 1 ? 4 : 6}v${i === 1 ? 8 : 4}`} />)}</g>}
      {state === 'working' && <circle className="activity-arc" cx="8" cy="8" r="4.5" strokeDasharray="21 8" />}
      {state === 'responding' && <g className="activity-dots">{[4, 8, 12].map(x => <circle key={x} cx={x} cy="8" r="1.3" fill="currentColor" stroke="none" />)}</g>}
      {state === 'attention' && <path d="M8 4v5m0 3h.01" />}
      {state === 'error' && <path d="m5 5 6 6m0-6-6 6" />}
    </svg>
  </span>;
}

/** `badge={false}` drops the status glyph; `idleSeconds` replaces the slow sidebar idle cycle (for a lone, large preview). */
export function AgentActivityAvatar({ avatar, presence, seed, size = 32, bare = false, badge = true, idleSeconds }: {
  avatar: AvatarSpec; presence: AgentPresence; seed: string; size?: number; bare?: boolean; badge?: boolean; idleSeconds?: number;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let visible = true;
    const update = () => { el.dataset.paused = String(document.hidden || !visible); };
    const observer = typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver(entries => {
      visible = entries[0]?.isIntersecting ?? false; update();
    });
    observer?.observe(el);
    document.addEventListener('visibilitychange', update);
    update();
    return () => { observer?.disconnect(); document.removeEventListener('visibilitychange', update); };
  }, []);
  // Stable per-agent offsets keep a sidebar from blinking and looking in unison.
  const rhythm = Array.from(seed).reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0);
  const style = { width: size, height: size, '--avatar-size': `${size}px`, '--idle-duration': `${idleSeconds ?? 23 + rhythm % 11}s`, '--idle-delay': idleSeconds ? '0s' : `${-(rhythm % 23)}s`, '--blink-delay': `${-(rhythm % 7)}s` } as CSSProperties;
  return <span ref={ref} className="agent-activity-avatar" data-activity={presence.activity} data-attention={presence.indicator === 'attention' || presence.indicator === 'error'} style={style} aria-hidden="true">
    <span className="agent-bot-pose"><AgentAvatar avatar={avatar} size={size} animated bare={bare} /></span>
    {badge && <ActivityIndicator state={presence.indicator} />}
  </span>;
}
