// Small shared UI primitives: icons, Bot avatars, colors, and time formatting.
import { useEffect, useId, useLayoutEffect, useMemo, useRef } from 'react';
import { attachAvatar, type AvatarHandle } from './plush/renderer';
import type { Look, MotionState } from './plush/character';
import { temperamentOf } from './plush/model';
import type { AvatarColor, AvatarSpec, HexColor, RelayApi } from '../../shared/types';
import { isHexColor } from '../../shared/types';

declare global { interface Window { relay: RelayApi } }
export const api = () => window.relay;

// ---- Icons (Lucide, see icons.tsx) ----
export { Icon, type IconName } from './icons';

// ---- Avatars ----
const BRIGHT: Record<AvatarColor, string> = {
  black: '#FFFFFF', gray: '#777777', brown: 'var(--sand-bg-brown-bright)', red: 'var(--sand-bg-red-bright)',
  orange: 'var(--sand-bg-orange-bright)', yellow: 'var(--sand-bg-yellow-bright)', green: 'var(--sand-bg-green-bright)',
  cyan: 'var(--sand-bg-cyan-bright)', blue: 'var(--sand-bg-blue-bright)', violet: 'var(--sand-bg-purple-bright)', magenta: 'var(--sand-bg-magenta-bright)',
};
const TOKEN: Partial<Record<AvatarColor, string>> = { violet: 'purple' };

// Grok Bot's bubble fills are its bright avatar colors at ~82% brightness (e.g. #f9670e → #cd5309);
// custom colors get the same treatment.
const BUBBLE_DIM = 0.82;

/** The Bot's ink color (avatar fill). */
export const inkColor = (c: AvatarColor | HexColor) => (isHexColor(c) ? c : BRIGHT[c]);
/** Fill used for the user's bubbles and the primary voice button in that Bot's chat. */
export const accentFill = (c: AvatarColor | HexColor) =>
  isHexColor(c) ? dim(c, BUBBLE_DIM)
  : c === 'black' || c === 'gray' ? 'var(--sand-fill-bubble-user)' : `var(--sand-fill-${TOKEN[c] ?? c}-bubble-user)`;
/** Whether the accent is neutral (Grok Bot renders the voice button white for neutral Bots). */
export const neutralAccent = (c: AvatarColor | HexColor) => c === 'black' || c === 'gray';
/** Text color for content on the accent fill: dark on light custom colors, otherwise the default. */
export const accentText = (c: AvatarColor | HexColor) =>
  isHexColor(c) && luminance(dim(c, BUBBLE_DIM)) > 0.35 ? 'var(--sand-text-inverted)' : undefined;

const channels = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
function dim(hex: HexColor, k: number): HexColor {
  return `#${channels(hex).map(v => Math.round(v * k).toString(16).padStart(2, '0')).join('')}`;
}
function luminance(hex: string) {
  const [r, g, b] = channels(hex).map(v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

interface AvatarProps {
  avatar: AvatarSpec;
  size?: number;
  /** Animation state; omit for a still avatar (e.g. the shape picker). */
  motion?: MotionState;
  /** Seeds the Bot's individual rhythm (and its default personality) so each Bot moves differently but consistently. */
  seed?: string;
  followPointer?: boolean;
}

/** An agent's plush character, drawn by the shared renderer in lib/plush. */
export function Avatar({ avatar, size = 36, motion, seed, followPointer = false }: AvatarProps) {
  const uid = useId();
  const id = seed ?? uid;
  const ref = useRef<HTMLCanvasElement>(null);
  const handle = useRef<AvatarHandle | null>(null);
  const { shape, eyes = 'beads', glasses = 'none', prop = 'none' } = avatar;
  const temperament = temperamentOf(avatar, id);
  const accent = avatar.propColor && inkColor(avatar.propColor);
  const look = useMemo<Look>(() => ({ shape, eyes, glasses, prop, temperament, accent }), [shape, eyes, glasses, prop, temperament, accent]);
  const color = inkColor(avatar.color);

  // Attach once per identity (the seed is the agent: rhythm, glances, blinks); look, state and pointer updates go
  // through the handle.
  useLayoutEffect(() => {
    if (!ref.current) return;
    handle.current = attachAvatar(ref.current, { seed: id, look, color, state: motion, followPointer });
    return () => { handle.current?.detach(); handle.current = null; };
  }, [id]);
  useEffect(() => { handle.current?.setLook(look, color); }, [look, color]);
  useEffect(() => { handle.current?.setState(motion); }, [motion]);
  useEffect(() => { handle.current?.setFollowPointer(followPointer); }, [followPointer]);

  // React when the agent's look is edited; showing a different agent here (same component, new seed) never does.
  const lookKey = `${id}|${shape}/${avatar.color}/${eyes}/${glasses}/${prop}/${avatar.propColor}/${temperament}`;
  const lastLook = useRef(lookKey);
  useEffect(() => {
    const was = lastLook.current;
    lastLook.current = lookKey;
    if (was !== lookKey && was.startsWith(`${id}|`)) handle.current?.poke();
  }, [lookKey, id]);

  const hover = (v: boolean) => () => handle.current?.setHovered(v);
  return (
    <span className="avatar" style={{ width: size, height: size }} onPointerEnter={hover(true)} onPointerLeave={hover(false)}>
      <canvas ref={ref} />
    </span>
  );
}

// ---- Time ----
export function dayLabel(ts: number) {
  const d = new Date(ts), now = new Date();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(d)) / 86400000);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Yesterday ${time}`;
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`;
}
