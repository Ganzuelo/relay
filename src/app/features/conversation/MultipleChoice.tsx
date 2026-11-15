// The standard for every multiple-choice question in chat (src/app/DESIGN.md, docs/agent-ui.md): a Card whose header
// shows the CircleQuestionMark icon and the question; then one list of options lettered A, B, C. A chosen
// option keeps its row highlighted and its letter becomes a check. Used by the scripted first chat's choice cards and
// by agents' ask_user questions.
import type { ReactNode } from 'react';
import { Check, CircleQuestionMark } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Card, CardHeader, CardTitle } from '../../components/ui/card';
import { cn } from '../../lib/cn';

export const letterOf = (i: number) => String.fromCharCode(65 + i);

export function MultipleChoice({ id, question, options, chosen, answered, disabled, multi, onPick, footer, ...rest }: {
  id?: string; question: string; options: string[];
  /** Options shown as chosen: the answer once given, or the current picks of a multi-select. */
  chosen: ReadonlySet<string>;
  /** The question has its answer: chosen rows stay marked, the rest are disabled. */
  answered: boolean;
  disabled?: boolean; multi?: boolean; onPick(option: string): void; footer?: ReactNode;
  'data-choice'?: string;
}) {
  return (
    <Card id={id} className="overflow-hidden" aria-label={question} {...rest}>
      <CardHeader className="justify-start gap-2">
        <CircleQuestionMark aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        {/* The question wraps rather than truncates. */}
        <CardTitle className="min-w-0 leading-snug">{question}</CardTitle>
      </CardHeader>
      <ol role={multi ? 'group' : undefined} aria-label={multi ? question : undefined} className="flex flex-col gap-1.5 p-2">
        {options.map((o, i) => {
          const picked = chosen.has(o);
          const locked = answered && picked;
          return (
            <li key={o}>
              <Button variant="ghost" size="default" type="button" aria-pressed={multi || answered ? picked : undefined}
                disabled={(answered && !picked) || disabled} aria-disabled={locked || undefined}
                onClick={() => { if (!answered) onPick(o); }}
                className={cn('h-auto w-full justify-start gap-3 rounded-md px-2.5 py-2 text-left text-sm font-normal hover:bg-accent',
                  picked && 'bg-accent font-medium', locked && 'pointer-events-none')}>
                <span aria-hidden className={cn('grid size-6 shrink-0 place-items-center rounded-sm border text-xs font-medium text-muted-foreground',
                  picked && 'border-primary bg-primary text-primary-foreground')}>
                  {picked ? <Check className="size-3.5" /> : letterOf(i)}
                </span>
                <span className="min-w-0 flex-1 whitespace-normal break-words">{o}</span>
              </Button>
            </li>
          );
        })}
      </ol>
      {footer}
    </Card>
  );
}
