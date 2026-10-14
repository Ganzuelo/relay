// Lucide icons (ISC license, lucide.dev; paths from lucide-static 0.460.0) as inline SVGs that inherit the
// text color. The rest of the app still uses the glyph font in ui.tsx until it moves over too.

const PATHS = {
  search: <><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></>,
  plus: <><path d="M5 12h14" /><path d="M12 5v14" /></>,
};

export type LucideName = keyof typeof PATHS;

export function Lucide({ name, size = 18, strokeWidth = 2, className }: { name: LucideName; size?: number; strokeWidth?: number; className?: string }) {
  return (
    <svg className={'lucide ' + (className ?? '')} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}
