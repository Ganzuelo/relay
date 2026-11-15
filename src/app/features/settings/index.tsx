// Settings overlays the workspace. Every control saves as it changes.
import { useRef, type ComponentType } from 'react';
import { Bell, Bot, Brain, Globe, Info, KeyRound, Palette, UserPlus, UserRound, type LucideIcon } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../components/ui/dialog';
import { closeSettings, openSettings, useSettingsSection } from '../../state/ui';
import { About } from './About';
import { AgentsSettings } from './Agents';
import { Appearance } from './Appearance';
import { MemorySettings } from './Memory';
import { Models } from './Models';
import { Notifications } from './Notifications';
import { RolesSettings } from './Roles';
import { SshSettings } from './Ssh';
import { You } from './You';

/** `ownHeading` sections draw their own heading (SectionHeading), so it can carry an action. */
interface Section { id: string; title: string; icon: LucideIcon; Body: ComponentType; ownHeading?: true }

const SECTIONS: Section[] = [
  { id: 'you', title: 'You', icon: UserRound, Body: You },
  { id: 'appearance', title: 'Appearance', icon: Palette, Body: Appearance },
  { id: 'models', title: 'Models and accounts', icon: KeyRound, Body: Models },
  { id: 'agents', title: 'Agents', icon: Bot, Body: AgentsSettings },
  { id: 'ssh', title: 'SSH', icon: Globe, Body: SshSettings, ownHeading: true },
  { id: 'roles', title: 'Roles', icon: UserPlus, Body: RolesSettings },
  { id: 'memory', title: 'Memory', icon: Brain, Body: MemorySettings },
  { id: 'notifications', title: 'Notifications and shortcuts', icon: Bell, Body: Notifications },
  { id: 'about', title: 'About', icon: Info, Body: About },
];

const sectionFor = (id?: string) => SECTIONS.find(s => s.id === id) ?? SECTIONS[0];

export function SettingsDialog() {
  const section = useSettingsSection();
  const { id, title, Body, ownHeading } = sectionFor(section ?? undefined);
  const returnFocus = useRef<HTMLElement | null>(null);
  return (
    <Dialog open={section !== null} onOpenChange={open => { if (!open) closeSettings(); }}>
      <DialogContent className="h-[min(85dvh,800px)] max-h-[90dvh] w-[min(94vw,1080px)] overflow-hidden"
        onOpenAutoFocus={() => { returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }}
        onCloseAutoFocus={event => { event.preventDefault(); if (returnFocus.current?.isConnected) returnFocus.current.focus(); }}>
        <header className="shrink-0 border-b px-6 py-4">
          <DialogTitle className="pr-8 text-[15px] font-semibold">Settings</DialogTitle>
          <DialogDescription className="sr-only">Manage your profile and Relay preferences.</DialogDescription>
        </header>
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <nav aria-label="Settings sections" className="flex shrink-0 gap-1 overflow-x-auto border-b bg-sidebar p-2 sm:w-56 sm:flex-col sm:overflow-y-auto sm:[scrollbar-gutter:stable] sm:border-b-0 sm:border-r">
            {SECTIONS.map(({ id: sectionId, title: label, icon: Icon }) => (
              <Button key={sectionId} variant="ghost" type="button" aria-current={id === sectionId ? 'page' : undefined}
                className={`h-auto min-h-10 shrink-0 justify-start gap-2.5 px-3 py-2 text-left text-[13px] whitespace-normal ${id === sectionId ? 'bg-accent font-medium' : 'text-muted-foreground'}`}
                onClick={() => openSettings(sectionId)}>
                <Icon aria-hidden className="size-4 shrink-0" /><span>{label}</span>
              </Button>
            ))}
          </nav>
          <section key={id} aria-label={title} className="min-h-0 min-w-0 flex-1 overflow-y-auto p-5 [scrollbar-gutter:stable] sm:p-8">
            {!ownHeading && <h2 className="mb-5 text-lg font-semibold">{title}</h2>}
            <div className="flex flex-col gap-5"><Body /></div>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
