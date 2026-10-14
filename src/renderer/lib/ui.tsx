// Small shared UI primitives: the cursor-icons glyph font, Bot avatars, colors, and time formatting.
import { useEffect, useId, useLayoutEffect, useMemo, useRef } from 'react';
import { attach, rigSvg, type MotionState } from './avatarMotion';
import iconMap from '../assets/icon-map.json';
import type { AvatarColor, AvatarShape, AvatarSpec, HexColor, RelayApi } from '../../shared/types';
import { isHexColor } from '../../shared/types';

declare global { interface Window { relay: RelayApi } }
export const api = () => window.relay;

// ---- Icons (glyphs recovered from Grok Bot's rendered DOM) ----
export type IconName = keyof typeof iconMap;
export function Icon({ name, size = 16, className }: { name: IconName; size?: number; className?: string }) {
  const cp = (iconMap as Record<string, string>)[name];
  return <i className={'icon ' + (className ?? '')} aria-hidden="true" style={{ fontSize: size, width: size, height: size }}>{String.fromCodePoint(parseInt(cp, 16))}</i>;
}

// ---- Avatars ----
const svgs = import.meta.glob('../assets/avatars/*.svg', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const shapeSvg = (shape: AvatarShape) => svgs[`../assets/avatars/${shape}.svg`] ?? svgs['../assets/avatars/circle.svg'];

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

/** Fraction of the avatar's box the shape's longer side fills. */
const AVATAR_FILL = 0.94;

interface AvatarProps {
  avatar: AvatarSpec;
  size?: number;
  /** Animation state; omit for a still avatar (e.g. the shape picker). */
  motion?: MotionState;
  /** Seeds the Bot's individual rhythm so each Bot moves differently but consistently. */
  seed?: string;
  followPointer?: boolean;
}

export function Avatar({ avatar, size = 36, motion, seed, followPointer = false }: AvatarProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  // Make the SVG's internal ids unique per instance so masks never resolve to another (hidden) copy.
  const rigged = useMemo(() => rigSvg(shapeSvg(avatar.shape).replace(/av-([a-z]+)/g, `av-$1-${uid}`)), [avatar.shape, uid]);
  const ref = useRef<HTMLSpanElement>(null);
  const handle = useRef<ReturnType<typeof attach> | null>(null);
  const animated = motion !== undefined;

  // Grok Bot draws each shape to fill ~94% of its slot (measured: 33/36 sidebar, 22/24 pill, 60/64 details).
  // The source SVGs carry padding and differ per shape, so crop the viewBox to the body's own bounds.
  // Runs before the animator attaches, so the measurement is of the resting pose.
  useLayoutEffect(() => {
    const svg = ref.current?.querySelector('svg');
    if (!svg) return;
    try {
      const b = svg.getBBox();
      if (!b.width || !b.height) return;
      const side = Math.max(b.width, b.height) / AVATAR_FILL;
      const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
      svg.setAttribute('viewBox', `${(cx - side / 2).toFixed(3)} ${(cy - side / 2).toFixed(3)} ${side.toFixed(3)} ${side.toFixed(3)}`);
    } catch { /* not rendered yet (e.g. hidden); keep the original framing */ }
  }, [rigged]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!animated || !el) return;
    const body = el.querySelector<SVGGElement>('[data-body]'), eyes = el.querySelector<SVGGElement>('[data-eyes]');
    if (!body || !eyes) return;
    handle.current = attach({ body, eyes, cx: rigged.cx, cy: rigged.cy, unit: rigged.unit }, el, {
      seed: seed ?? uid, compact: size < 48, followPointer, state: motion,
    });
    return () => { handle.current?.detach(); handle.current = null; };
    // Re-rig only when the SVG itself changes; state and pointer updates go through the handle.
  }, [rigged, animated]);

  useEffect(() => { if (motion) handle.current?.setState(motion); }, [motion]);
  useEffect(() => { handle.current?.setFollowPointer(followPointer); }, [followPointer]);

  // Spin when the Bot's look changes, like Grok Bot does after editing the avatar.
  const look = `${avatar.shape}/${avatar.color}`;
  const lastLook = useRef(look);
  useEffect(() => { if (lastLook.current !== look) { lastLook.current = look; handle.current?.poke('spin'); } }, [look]);

  // Hovering an animated avatar makes it watch the cursor.
  const hover = (v: boolean) => () => handle.current?.setHovered(v);
  return <span ref={ref} className="avatar" onPointerEnter={animated ? hover(true) : undefined} onPointerLeave={animated ? hover(false) : undefined} style={{ width: size, height: size, ['--grok-bot-ink' as string]: inkColor(avatar.color) }} dangerouslySetInnerHTML={{ __html: rigged.html }} />;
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
