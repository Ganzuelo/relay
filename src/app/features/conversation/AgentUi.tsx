// AgentUI in the active renderer: native component trees (render_agent_ui) rendered with shared shadcn/ui
// components, legacy sandboxed views (render_ui) in an iframe, and the native show_table / show_form cards.
// Local interaction never starts an agent turn; only an explicit prompt/submit action sends, through the bridge.
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertCircle, Calendar, Camera, Car, ChartColumn, Check, ClipboardList, Clock, Cloud, CloudRain, Coffee, Copy, ExternalLink, Heart, Home, Info, Layers, Leaf, Lightbulb, Loader2, Map as MapIcon, MapPin, Maximize2, Music, Pencil, PiggyBank, Plane, RotateCcw, Send, Snowflake, Sparkles, Star, Sun, Target, Thermometer, TrainFront, TrendingUp, Users, Utensils, Wallet, Wind, Zap, type LucideIcon } from 'lucide-react';

const AGENT_UI_ICONS: Record<string, LucideIcon> = {
  sun: Sun, cloud: Cloud, 'cloud-rain': CloudRain, snowflake: Snowflake, thermometer: Thermometer, wind: Wind,
  'map-pin': MapPin, map: MapIcon, plane: Plane, car: Car, train: TrainFront, home: Home, calendar: Calendar, clock: Clock,
  users: Users, utensils: Utensils, coffee: Coffee, star: Star, heart: Heart, zap: Zap, leaf: Leaf, wallet: Wallet,
  calculator: ChartColumn, chart: ChartColumn, target: Target, check: Check, info: Info, alert: AlertCircle,
  music: Music, camera: Camera, code: Layers, layers: Layers, list: ClipboardList, sparkles: Sparkles,
  'trending-up': TrendingUp, 'piggy-bank': PiggyBank, lightbulb: Lightbulb,
};
function NodeIcon({ name, className }: { name?: string; className?: string }) {
  const Icon = name ? AGENT_UI_ICONS[name] : undefined;
  return Icon ? <Icon aria-hidden className={className ?? 'size-4 shrink-0 text-muted-foreground'} /> : null;
}
import type { Bot, FormField, Message } from '../../../shared/types';
import { agentUiDisabled, agentUiVisible, formatAgentUiValue, initialAgentUiState, tryEvalAgentUiExpr, type AgentUiAction, type AgentUiNode, type AgentUiState, type AgentUiValue } from '../../../shared/agentUi';
import { relay } from '../../bridge';
import { cn } from '../../lib/cn';
import { errorText } from './errors';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardHeader, CardTitle } from '../../components/ui/card';
import { Checkbox } from '../../components/ui/checkbox';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { SelectField } from '../../components/ui/select';
import { Switch } from '../../components/ui/switch';
import { RadioGroup, RadioGroupItem } from '../../components/ui/radio-group';
import { Slider } from '../../components/ui/slider';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';
import { Accordion, AccordionItem } from '../../components/ui/accordion';
import { Progress } from '../../components/ui/progress';
import { Alert, AlertDescription, AlertTitle } from '../../components/ui/alert';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../components/ui/dialog';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '../../components/ui/sheet';
import { Collapsible, CollapsibleContent, CollapsibleToggle } from '../../components/ui/collapsible';
import { Hint } from '../../components/ui/tooltip';
import { MultipleChoice } from './MultipleChoice';

const isBusy = (b: Bot) => b.status === 'working' || b.status === 'waiting';
const str = (v: unknown) => (v == null ? '' : String(v));
const display = (n: AgentUiNode, s: AgentUiState) => {
  const v = n.expr ? tryEvalAgentUiExpr(n.expr, s) : n.value;
  return n.format && v != null && v !== '' ? formatAgentUiValue(v, n.format) : str(v);
};

/** Shared send path for every AgentUI card: busy, sending, success and failure are all visible. */
function useViewSender(agent: Bot) {
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const busy = isBusy(agent);
  const send = async (text: string) => {
    if (busy) { setNote(`${agent.name} is still working. Try again when it finishes.`); return false; }
    setNote(''); setError(''); setSending(true);
    try { await relay().sendPrompt(agent.id, text); setSent(true); return true; }
    catch (e) { setError(errorText(e)); return false; }
    finally { setSending(false); }
  };
  return { note, error, sending, sent, busy, send, setError };
}

type Sender = ReturnType<typeof useViewSender>;

interface ViewCtx { state: AgentUiState; set(name: string, v: AgentUiValue): void; sender: Sender; agent: Bot; errors: Record<string, string>; onAction(a: AgentUiAction): Promise<void> }

/** A required pick from the scripted first chat, in the standard multiple-choice card. Answered once. */
function ChoiceCard({ message, agent }: { message: Message; agent: Bot }) {
  const ui = message.ui!;
  const answer = ui.choice!.answer;
  const sender = useViewSender(agent);
  const options = (ui.spec!.root.children ?? []).flatMap(n => (n.action?.kind === 'prompt' && n.action.prompt ? [n.action.prompt] : []));
  return (
    <MultipleChoice id={`ui-view-${message.id}`} data-choice={ui.choice!.step} question={ui.title} options={options}
      chosen={new Set(answer ? [answer] : [])} answered={!!answer} disabled={sender.sending} onPick={o => void sender.send(o)}
      footer={(sender.error || sender.note) && <p role="alert" className="border-t px-4 py-2.5 text-[13px] text-danger">{sender.error || sender.note}</p>} />
  );
}

function DialogNode({ n, ctx }: { n: AgentUiNode; ctx: ViewCtx }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" size="default" type="button" onClick={() => setOpen(true)}>{n.label ?? 'Open'}</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <div className="border-b px-5 py-4 pr-12"><DialogTitle className="text-base font-semibold">{n.label ?? 'Details'}</DialogTitle><DialogDescription className="sr-only">{n.label ?? 'Details'}</DialogDescription></div>
          <div className="flex flex-col gap-3 overflow-y-auto px-5 py-4">{n.children?.map((c, i) => <NodeView key={i} n={c} ctx={ctx} />)}</div>
        </DialogContent>
      </Dialog>
    </>
  );
}

// ---- Native component tree ---------------------------------------------------

function ChartNode({ n, state }: { n: AgentUiNode; state: AgentUiState }) {
  const raw = (n.expr ? tryEvalAgentUiExpr(n.expr, state) : undefined) ?? n.data;
  const points = useMemo(() => {
    const arr = Array.isArray(raw) ? raw : typeof raw === 'number' ? [raw] : [];
    return arr.map((v, i) => typeof v === 'object' && v !== null
      ? { label: str((v as Record<string, unknown>).label ?? n.labels?.[i] ?? ''), value: Number((v as Record<string, unknown>).value) || 0 }
      : { label: n.labels?.[i] ?? '', value: Number(v) || 0 });
  }, [raw, n.labels]);
  if (!points.length) return <p className="text-sm text-muted-foreground">No data to chart yet.</p>;
  const max = Math.max(...points.map(p => p.value), 0), min = Math.min(...points.map(p => p.value), 0);
  const fmt = (v: number) => (n.format ? formatAgentUiValue(v, n.format) : str(v));
  if (n.variant === 'donut') {
    const total = points.reduce((a, p) => a + Math.max(0, p.value), 0) || 1;
    let acc = 0;
    const segs = points.map((p, i) => { const from = (acc / total) * 360; acc += Math.max(0, p.value); return { ...p, from, to: (acc / total) * 360, i }; });
    const arc = (from: number, to: number) => {
      const r = 42, cx = 50, cy = 50, rad = (d: number) => ((d - 90) * Math.PI) / 180;
      const large = to - from > 180 ? 1 : 0;
      return `M ${cx} ${cy} L ${cx + r * Math.cos(rad(from))} ${cy + r * Math.sin(rad(from))} A ${r} ${r} 0 ${large} 1 ${cx + r * Math.cos(rad(to))} ${cy + r * Math.sin(rad(to))} Z`;
    };
    return (
      <figure className="flex flex-wrap items-center gap-4">
        <svg viewBox="0 0 100 100" className="size-28 shrink-0" role="img" aria-label={n.label ?? 'Donut chart'}>
          {segs.map(s => <path key={s.i} d={arc(s.from, Math.max(s.to, s.from + 0.5))} className={cn('fill-primary', s.i % 3 === 1 && 'fill-info', s.i % 3 === 2 && 'fill-warn')} opacity={1 - (s.i % 3) * 0.25} />)}
          <circle cx="50" cy="50" r="24" className="fill-card" />
          <text x="50" y="54" textAnchor="middle" className="fill-foreground text-[11px] font-semibold">{fmt(total)}</text>
        </svg>
        <figcaption><ul className="flex flex-col gap-1 text-[13px]">{points.map((p, i) => <li key={i} className="flex justify-between gap-6"><span className="text-muted-foreground">{p.label || `Item ${i + 1}`}</span><span className="font-medium tabular-nums">{fmt(p.value)}</span></li>)}</ul></figcaption>
      </figure>
    );
  }
  if (n.variant === 'line' || n.variant === 'area') {
    const w = 320, h = 110, pad = 6, span = (max - min) || 1;
    const xy = points.map((p, i) => `${pad + (i * (w - pad * 2)) / Math.max(1, points.length - 1)},${h - pad - ((p.value - min) / span) * (h - pad * 2)}`);
    return (
      <figure className="flex flex-col gap-1">
        <svg viewBox={`0 0 ${w} ${h}`} className="w-full" role="img" aria-label={n.label ?? 'Line chart'}>
          {n.variant === 'area' && <polygon points={`${pad},${h - pad} ${xy.join(' ')} ${w - pad},${h - pad}`} className="fill-primary/15" />}
          <polyline points={xy.join(' ')} fill="none" className="stroke-primary" strokeWidth="2" />
          {points.map((p, i) => <circle key={i} cx={xy[i].split(',')[0]} cy={xy[i].split(',')[1]} r="3" className="fill-primary" />)}
        </svg>
        <figcaption className="flex justify-between text-xs text-muted-foreground"><span>{points[0]?.label}</span><span>Peak {fmt(max)}</span><span>{points.at(-1)?.label}</span></figcaption>
      </figure>
    );
  }
  return (
    <figure className="flex flex-col gap-2">
      <div className="flex items-end gap-2" role="img" aria-label={n.label ?? 'Bar chart'} style={{ minHeight: 96 }}>
        {points.map((p, i) => (
          <div key={i} className="flex min-w-0 flex-1 flex-col items-center gap-1">
            <span className="text-xs font-medium tabular-nums">{fmt(p.value)}</span>
            <div className={cn('w-full rounded-t-sm bg-primary/80', i % 3 === 1 && 'bg-info/80', i % 3 === 2 && 'bg-warn/80')} style={{ height: `${Math.max(3, (Math.max(0, p.value) / (max || 1)) * 72)}px` }} />
            <span className="max-w-full truncate text-xs text-muted-foreground">{p.label}</span>
          </div>
        ))}
      </div>
      {n.caption && <figcaption className="text-xs text-muted-foreground">{n.caption}</figcaption>}
    </figure>
  );
}

function AgentTable({ n }: { n: AgentUiNode }) {
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null);
  const [query, setQuery] = useState('');
  const sortable = n.variant?.includes('sortable'), filterable = n.variant?.includes('filterable');
  const numericCols = useMemo(() => (n.columns ?? []).map((_, c) => {
    const cells = (n.rows ?? []).map(r => r[c]).filter(v => v !== '');
    return cells.length > 0 && cells.every(v => typeof v === 'number' || /^[-+$€£¥\d.,\s%]+$/.test(String(v)));
  }), [n]);
  const rows = useMemo(() => {
    let out = (n.rows ?? []).filter(r => !query || r.some(c => String(c).toLowerCase().includes(query.toLowerCase())));
    if (sort && sortable) out = [...out].sort((a, b) => {
      if (a[sort.col] === '' || b[sort.col] === '') return a[sort.col] === '' ? 1 : -1;
      return sort.dir * (numericCols[sort.col] ? Number(String(a[sort.col]).replace(/[^0-9.-]/g, '')) - Number(String(b[sort.col]).replace(/[^0-9.-]/g, '')) : String(a[sort.col]).localeCompare(String(b[sort.col]), undefined, { numeric: true }));
    });
    return out;
  }, [n, query, sort, sortable, numericCols]);
  return (
    <div className="flex flex-col gap-2">
      {filterable && <Input value={query} onChange={e => setQuery(e.target.value)} placeholder="Filter rows…" aria-label="Filter rows" />}
      <div className="max-h-80 overflow-auto rounded-md border" tabIndex={0} role="region" aria-label={n.label ?? 'Table'}>
        <Table>
          <TableHeader><TableRow>{(n.columns ?? []).map((c, i) => (
            <TableHead key={i} aria-sort={sort?.col === i ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined} className={cn(numericCols[i] && 'text-right')}>
              {sortable ? <Button variant="ghost" size="sm" type="button" className="h-7 px-1" onClick={() => setSort(s => (s?.col !== i ? { col: i, dir: 1 } : s.dir === 1 ? { col: i, dir: -1 } : null))}>{c}{sort?.col === i ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}</Button> : c}
            </TableHead>))}
          </TableRow></TableHeader>
          <TableBody>{rows.map((r, i) => <TableRow key={i}>{r.map((c, j) => <TableCell key={j} className={cn(numericCols[j] && 'text-right tabular-nums')}>{typeof c === 'number' ? c.toLocaleString() : c}</TableCell>)}</TableRow>)}</TableBody>
        </Table>
      </div>
      {!rows.length && <p className="text-[13px] text-muted-foreground">No rows match.</p>}
    </div>
  );
}

function FieldShell({ n, ctx, children }: { n: AgentUiNode; ctx: ViewCtx; children: ReactNode }) {
  const err = n.name ? ctx.errors[n.name] : undefined;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {n.label && <span className="text-[13px] font-medium" id={n.name ? `aui-${n.name}-label` : undefined}>{n.label}{n.required && <span aria-hidden> *</span>}</span>}
      {children}
      {n.help && !err && <span className="text-xs text-muted-foreground">{n.help}</span>}
      {err && <span role="alert" className="text-xs text-danger">{err}</span>}
    </div>
  );
}

function NodeView({ n, ctx }: { n: AgentUiNode; ctx: ViewCtx }): ReactNode {
  const { state, set, sender } = ctx;
  if (!agentUiVisible(n, state)) return null;
  const disabled = agentUiDisabled(n, state) || sender.sending;
  const kids = () => n.children?.map((c, i) => <NodeView key={i} n={c} ctx={ctx} />);
  const val = n.name ? state[n.name] : undefined;
  switch (n.type) {
    case 'stack': return <div className="flex min-w-0 flex-col gap-3">{kids()}</div>;
    case 'row': return <div className="flex flex-wrap items-start gap-3">{kids()}</div>;
    case 'grid': return <div className="grid gap-3 sm:grid-cols-2">{kids()}</div>;
    case 'separator': return <hr className="border-border" />;
    case 'card': return <Card className="p-4">{n.label && <div className="mb-3 text-sm font-semibold">{n.label}</div>}<div className="flex flex-col gap-3">{kids()}</div></Card>;
    case 'heading': return n.variant === 'sm' ? <h4 className="text-sm font-semibold">{n.text}</h4> : <h3 className="text-base font-semibold leading-snug">{n.text}</h3>;
    case 'text': return <p className={cn('text-sm leading-relaxed', n.variant === 'muted' && 'text-muted-foreground', n.variant === 'small' && 'text-[13px] text-muted-foreground')}>{n.expr || n.format ? display(n, state) : n.text}</p>;
    case 'stat': return (
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"><NodeIcon name={n.icon} className="size-3.5 text-muted-foreground" />{n.label}</span>
        <span className={cn('font-semibold tabular-nums', n.variant === 'lg' ? 'text-3xl' : 'text-xl')}>{display(n, state)}</span>
        {n.caption && <span className="text-xs text-muted-foreground">{n.caption}</span>}
      </div>
    );
    case 'badge': return <Badge className={cn(n.variant === 'info' && 'border-info/40 text-info', n.variant === 'warn' && 'border-warn/40 text-warn', n.variant === 'bad' && 'border-danger/40 text-danger')}>{n.text ?? display(n, state)}</Badge>;
    case 'alert': return <Alert variant={n.variant === 'bad' ? 'destructive' : n.variant === 'warn' || n.variant === 'good' || n.variant === 'info' ? n.variant : 'default'}>{n.label && <AlertTitle>{n.label}</AlertTitle>}<AlertDescription>{n.text}</AlertDescription></Alert>;
    case 'progress': { const v = Number((n.expr ? tryEvalAgentUiExpr(n.expr, state) : n.value) ?? 0) || 0; return <div className="flex flex-col gap-1.5">{n.label && <div className="flex justify-between text-[13px]"><span>{n.label}</span><span className="tabular-nums text-muted-foreground">{n.format ? formatAgentUiValue(v, n.format) : v}</span></div>}<Progress value={v} max={n.max ?? 100} aria-label={n.label} /></div>; }
    case 'empty': return <div className="rounded-md border border-dashed px-4 py-6 text-center"><div className="text-sm font-medium">{n.label ?? 'Nothing here yet'}</div>{n.text && <p className="mt-1 text-[13px] text-muted-foreground">{n.text}</p>}</div>;
    case 'skeleton': return <div aria-hidden className="flex flex-col gap-2"><div className="h-4 w-2/3 animate-pulse rounded-sm bg-muted motion-reduce:animate-none" /><div className="h-4 w-1/2 animate-pulse rounded-sm bg-muted motion-reduce:animate-none" /></div>;
    case 'input': return <FieldShell n={n} ctx={ctx}><Input id={n.name ? `aui-${n.name}` : undefined} type={n.variant === 'number' ? 'number' : 'text'} inputMode={n.variant === 'number' ? 'decimal' : undefined}
      value={val == null ? '' : String(val)} min={n.min} max={n.max} step={n.step} placeholder={n.placeholder} disabled={disabled} required={n.required} aria-invalid={n.name && ctx.errors[n.name] ? true : undefined}
      onChange={e => set(n.name!, n.variant === 'number' ? (e.target.value === '' ? null : Number(e.target.value)) : e.target.value)} /></FieldShell>;
    case 'textarea': return <FieldShell n={n} ctx={ctx}><Textarea value={str(val)} placeholder={n.placeholder} disabled={disabled} required={n.required} onChange={e => set(n.name!, e.target.value)} /></FieldShell>;
    case 'select': return <FieldShell n={n} ctx={ctx}><SelectField value={str(val)} disabled={disabled} placeholder={n.placeholder ?? 'Choose…'} onValueChange={v => set(n.name!, v)} options={(n.options ?? []).map(o => ({ value: o, label: o }))} /></FieldShell>;
    case 'radio': return <FieldShell n={n} ctx={ctx}><RadioGroup value={str(val)} disabled={disabled} onValueChange={v => set(n.name!, v)}>{(n.options ?? []).map(o => (
      <label key={o} className="flex cursor-pointer items-center gap-2 text-sm"><RadioGroupItem value={o} disabled={disabled} />{o}</label>))}</RadioGroup></FieldShell>;
    case 'segmented': return <FieldShell n={n} ctx={ctx}><div role="group" aria-label={n.label} className="inline-flex w-fit max-w-full flex-wrap gap-1 rounded-md bg-muted p-1">{(n.options ?? []).map(o => (
      <Button key={o} variant={str(val) === o ? 'default' : 'ghost'} size="sm" type="button" disabled={disabled} aria-pressed={str(val) === o} onClick={() => set(n.name!, o)}>{o}</Button>))}</div></FieldShell>;
    case 'checkbox': return <label className="flex cursor-pointer items-start gap-2.5 text-sm"><Checkbox checked={val === true} disabled={disabled} onCheckedChange={v => set(n.name!, v)} aria-label={n.label} /><span>{n.label}{n.help && <span className="block text-xs text-muted-foreground">{n.help}</span>}</span></label>;
    case 'switch': return <label className="flex cursor-pointer items-center gap-2.5 text-sm"><Switch checked={val === true} disabled={disabled} onCheckedChange={v => set(n.name!, v)} aria-label={n.label} /><span>{n.label}{n.help && <span className="block text-xs text-muted-foreground">{n.help}</span>}</span></label>;
    case 'slider': return <FieldShell n={n} ctx={ctx}><div className="flex items-center gap-3"><Slider min={n.min ?? 0} max={n.max ?? 100} step={n.step ?? 1} value={Number(val ?? n.min ?? 0)} disabled={disabled} aria-label={n.label} onChange={e => set(n.name!, Number(e.target.value))} /><span className="min-w-14 text-right text-sm font-medium tabular-nums">{n.format ? formatAgentUiValue(Number(val ?? 0), n.format) : str(val)}</span></div></FieldShell>;
    case 'tabs': { const tabs = (n.children ?? []).filter(c => c.type === 'tab' && agentUiVisible(c, state)); return <Tabs defaultValue={tabs[0]?.label ?? 'tab-0'}><TabsList>{tabs.map((t, i) => <TabsTrigger key={i} value={t.label ?? `tab-${i}`}>{t.label ?? `Tab ${i + 1}`}</TabsTrigger>)}</TabsList>{tabs.map((t, i) => <TabsContent key={i} value={t.label ?? `tab-${i}`}><div className="flex flex-col gap-3">{t.children?.map((c, j) => <NodeView key={j} n={c} ctx={ctx} />)}</div></TabsContent>)}</Tabs>; }
    case 'tab': return <div className="flex flex-col gap-3">{kids()}</div>;
    case 'accordion': return <Accordion>{(n.children ?? []).filter(c => agentUiVisible(c, state)).map((c, i) => <AccordionItem key={i} title={c.label ?? `Section ${i + 1}`}><div className="flex flex-col gap-3">{c.children?.map((g, j) => <NodeView key={j} n={g} ctx={ctx} />)}</div></AccordionItem>)}</Accordion>;
    case 'accordion-item': return <div className="flex flex-col gap-3">{kids()}</div>;
    case 'details': return (
      <Collapsible>
        <CollapsibleToggle className="text-sm font-medium">{n.label ?? 'More detail'}</CollapsibleToggle>
        <CollapsibleContent><div className="flex flex-col gap-3 pt-2">{kids()}</div></CollapsibleContent>
      </Collapsible>
    );
    case 'dialog': return <DialogNode n={n} ctx={ctx} />;
    case 'sheet': return (
      <Sheet>
        <SheetTrigger asChild><Button variant="outline" size="default" type="button">{n.label ?? 'Open'}</Button></SheetTrigger>
        <SheetContent>
          <div className="border-b px-5 py-4 pr-12"><SheetTitle className="text-base font-semibold">{n.label ?? 'Details'}</SheetTitle></div>
          <div className="flex flex-col gap-3 overflow-y-auto px-5 py-4">{kids()}</div>
        </SheetContent>
      </Sheet>
    );
    case 'table': return <AgentTable n={n} />;
    case 'chart': return <ChartNode n={n} state={state} />;
    case 'sparkline': { const raw = (n.expr ? tryEvalAgentUiExpr(n.expr, state) : undefined) ?? n.data; const pts = (Array.isArray(raw) ? raw : []).map(Number).filter(Number.isFinite); if (!pts.length) return null; const mx = Math.max(...pts), mn = Math.min(...pts), span = (mx - mn) || 1; return <svg viewBox="0 0 100 28" className="h-7 w-24" role="img" aria-label={n.label ?? 'Sparkline'}><polyline fill="none" className="stroke-primary" strokeWidth="2" points={pts.map((v, i) => `${(i * 100) / Math.max(1, pts.length - 1)},${26 - ((v - mn) / span) * 24}`).join(' ')} /></svg>; }
    case 'list': return <ul className="flex flex-col divide-y rounded-md border">{(n.children ?? []).filter(c => agentUiVisible(c, state)).map((c, i) => <li key={i} className="px-3.5 py-2.5"><NodeView n={c} ctx={ctx} /></li>)}</ul>;
    case 'item': return (
      <div className="flex items-start gap-3">
        <NodeIcon name={n.icon} className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1"><div className="text-sm font-medium">{n.label}</div>{n.text && <p className="text-[13px] text-muted-foreground">{n.text}</p>}</div>
        {n.caption && <span className="shrink-0 text-[13px] font-medium tabular-nums">{n.caption}</span>}
        {n.action && <ActionButton n={n} ctx={ctx} compact />}
      </div>
    );
    case 'steps': return <ol className="flex flex-col">{(n.children ?? []).filter(c => agentUiVisible(c, state)).map((c, i, all) => (
      <li key={i} className="relative flex gap-3 pb-4 last:pb-0">
        {i < all.length - 1 && <span aria-hidden className="absolute left-[7px] top-4 h-[calc(100%-14px)] w-px bg-border" />}
        <span aria-hidden className={cn('relative mt-1 size-[15px] shrink-0 rounded-full border-2', c.variant === 'done' && 'border-primary bg-primary', c.variant === 'current' && 'border-primary bg-background', c.variant !== 'done' && c.variant !== 'current' && 'border-input bg-background')} />
        <div className="min-w-0 flex-1"><div className="flex flex-wrap items-baseline gap-2"><span className="text-sm font-medium">{c.label}</span>{c.caption && <span className="text-xs text-muted-foreground">{c.caption}</span>}</div>
          {c.text && <p className="text-[13px] leading-relaxed text-muted-foreground">{c.text}</p>}
          {!!c.children?.length && <div className="mt-2 flex flex-col gap-2">{c.children.map((g, j) => <NodeView key={j} n={g} ctx={ctx} />)}</div>}
        </div>
      </li>))}
    </ol>;
    case 'step': return <div className="flex flex-col gap-2">{kids()}</div>;
    case 'icon': return <NodeIcon name={n.icon ?? n.label} className="size-6 text-muted-foreground" />;
    case 'map': return (
      <div className="flex flex-col gap-3 rounded-md border bg-muted/40 px-4 py-3.5">
        <div className="flex flex-wrap items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-md bg-primary/10"><MapPin aria-hidden className="size-5 text-primary" /></span>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold">{n.label ?? 'Destination'}</div>
            {n.text && <p className="text-[13px] text-muted-foreground">{n.text}</p>}
            {n.caption && <p className="mt-0.5 text-xs font-medium tabular-nums text-muted-foreground">{n.caption}</p>}
          </div>
          {n.action && <ActionButton n={{ ...n, label: 'Directions' }} ctx={ctx} />}
        </div>
        {!!n.children?.length && <div className="flex flex-col gap-3">{kids()}</div>}
      </div>
    );
    case 'weather': return (
      <figure className="flex flex-col gap-2">
        {n.label && <figcaption className="text-[13px] font-medium">{n.label}</figcaption>}
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-5" role="img" aria-label={n.label ? `Forecast for ${n.label}` : 'Weather forecast'}>
          {(n.rows ?? []).slice(0, 7).map((r, i) => {
            const cond = String(r[4] ?? 'cloud');
            const CondIcon = cond === 'sun' ? Sun : cond === 'rain' ? CloudRain : cond === 'snow' ? Snowflake : cond === 'storm' ? Zap : Cloud;
            return (
              <div key={i} className="flex flex-col items-center gap-1 rounded-md border px-2 py-2.5 text-center">
                <span className="text-xs font-medium text-muted-foreground">{r[0]}</span>
                <CondIcon aria-hidden className="size-5 text-muted-foreground" />
                <span className="text-sm font-semibold tabular-nums">{r[1]}° <span className="font-normal text-muted-foreground">{r[2]}°</span></span>
                <span className="inline-flex items-center gap-1 text-xs tabular-nums text-muted-foreground"><CloudRain aria-hidden className="size-3" />{r[3]}%</span>
              </div>
            );
          })}
        </div>
        {n.caption && <figcaption className="text-xs text-muted-foreground">{n.caption}</figcaption>}
      </figure>
    );
    case 'button': return <ActionButton n={n} ctx={ctx} />;
    case 'link': return <ActionButton n={n} ctx={ctx} linkStyle />;
    default: return kids() ? <div className="flex flex-col gap-3">{kids()}</div> : null;
  }
}

function ActionButton({ n, ctx, compact, linkStyle }: { n: AgentUiNode; ctx: ViewCtx; compact?: boolean; linkStyle?: boolean }) {
  const { sender } = ctx;
  const a = n.action;
  const label = n.label ?? n.text ?? (a?.kind === 'link' ? 'Open link' : 'Continue');
  if (!a) return null;
  if (a.kind === 'link') {
    return <Button variant={linkStyle ? 'link' : 'outline'} size={compact ? 'sm' : 'default'} type="button" className="gap-1.5"
      onClick={() => { try { const u = new URL(a.url ?? ''); if (u.protocol === 'https:') window.open(u.href, '_blank', 'noopener'); } catch { sender.setError('That link is not a valid https address.'); } }}>
      {label}<ExternalLink aria-hidden className="size-3.5" />
    </Button>;
  }
  return <Button variant={n.variant === 'outline' || n.variant === 'ghost' || n.variant === 'destructive' ? n.variant : 'default'} size={compact ? 'sm' : 'default'} type="button"
    disabled={sender.sending || sender.sent && a.kind === 'submit'} className="gap-1.5"
    onClick={() => void ctx.onAction(a)}>
    {sender.sending ? <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> : a.kind === 'submit' ? <Send aria-hidden className="size-3.5" /> : null}{label}
  </Button>;
}

// ---- Card shells ---------------------------------------------------------------

function ViewShell({ title, agent, streaming, children, sender, onCompose, onRegenerate, onExpand }: {
  title: string; agent: Bot; streaming?: boolean; children: ReactNode; sender: Sender;
  onCompose?(): void; onRegenerate?(): void; onExpand?(): void;
}) {
  return (
    <Card className="overflow-hidden" aria-label={title}>
      <CardHeader className="gap-2">
        <CardTitle className="min-w-0 truncate">{title}</CardTitle>
        <div className="flex shrink-0 items-center gap-1">
          {streaming && <span role="status" className="mr-1 inline-flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />Building…</span>}
          {onCompose && <Hint label="Ask for changes"><Button variant="ghost" size="icon" type="button" aria-label="Ask for changes to this view" className="size-8" onClick={onCompose}><Pencil aria-hidden className="size-4" /></Button></Hint>}
          {onRegenerate && <Hint label={sender.busy ? `${agent.name} is still working` : 'Regenerate'}><Button variant="ghost" size="icon" type="button" aria-label="Regenerate this view" className="size-8" disabled={sender.busy || sender.sending} onClick={onRegenerate}><RotateCcw aria-hidden className="size-4" /></Button></Hint>}
          {onExpand && <Hint label="Open larger"><Button variant="ghost" size="icon" type="button" aria-label="Open this view larger" className="size-8" onClick={onExpand}><Maximize2 aria-hidden className="size-4" /></Button></Hint>}
        </div>
      </CardHeader>
      <div className="px-4 py-3.5">{children}</div>
      {(sender.note || sender.error || sender.sent) && (
        <div className="flex flex-col gap-1 border-t px-4 py-2.5 text-[13px]">
          {sender.sent && <span className="inline-flex items-center gap-1.5 text-muted-foreground"><Check aria-hidden className="size-3.5" />Sent to {agent.name}.</span>}
          {sender.note && <span role="status">{sender.note}</span>}
          {sender.error && <span role="alert" className="text-danger">{sender.error}</span>}
        </div>
      )}
    </Card>
  );
}

function ReplacedShell({ message, title, show, setShow }: { message: Message; title: string; show: boolean; setShow(v: boolean): void }) {
  if (show) return <Button variant="ghost" size="sm" type="button" className="mb-2" onClick={() => setShow(false)}>Hide earlier version</Button>;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border px-3.5 py-2.5 text-[13px] text-muted-foreground">
      <span className="font-medium text-foreground">{title}</span><span>Earlier version</span>
      <Button variant="ghost" size="sm" type="button" onClick={() => setShow(true)}>Show</Button>
      <Button variant="ghost" size="sm" type="button" onClick={() => document.getElementById(`ui-view-${message.ui!.replacedBy}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>Go to latest</Button>
    </div>
  );
}

/** A native AgentUI view, or a replaced earlier version collapsed behind a link to the latest. */
export function NativeAgentUi({ message, agent }: { message: Message; agent: Bot }) {
  const ui = message.ui!;
  const spec = ui.spec!;
  const sender = useViewSender(agent);
  const [state, setState] = useState<AgentUiState>(() => initialAgentUiState(spec));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [showOld, setShowOld] = useState(false);
  if (ui.replacedBy && !showOld) return <div id={`ui-view-${message.id}`}><ReplacedShell message={message} title={ui.title} show={showOld} setShow={setShowOld} /></div>;
  const inputs: AgentUiNode[] = [];
  const collect = (n: AgentUiNode) => { if (n.name && ['input', 'textarea', 'select', 'checkbox', 'radio', 'switch', 'slider', 'segmented'].includes(n.type)) inputs.push(n); n.children?.forEach(collect); };
  collect(spec.root);
  const onAction = async (a: AgentUiAction) => {
    if (a.kind === 'prompt') { await sender.send(a.prompt ?? ''); return; }
    if (a.kind !== 'submit') return;
    const next: Record<string, string> = {};
    for (const f of inputs) {
      const v = state[f.name!];
      if (f.required && (v === '' || v == null)) next[f.name!] = `${f.label ?? f.name} is required.`;
      else if (typeof v === 'number' && ((f.min !== undefined && v < f.min) || (f.max !== undefined && v > f.max))) next[f.name!] = `${f.label ?? f.name} must be between ${f.min ?? '−∞'} and ${f.max ?? '∞'}.`;
    }
    setErrors(next);
    if (Object.keys(next).length) { sender.setError('Fix the highlighted fields, then send again.'); return; }
    const lines = inputs.map(f => `- ${f.label ?? f.name}: ${state[f.name!] === true ? 'Yes' : state[f.name!] === false ? 'No' : str(state[f.name!]) || '(left blank)'}`);
    await sender.send([`${ui.title}:`, ...lines].join('\n'));
  };
  const ctx: ViewCtx = { state, sender, agent, errors, set: (name, v) => { setState(s => ({ ...s, [name]: v })); setErrors(e => ({ ...e, [name]: '' })); }, onAction };
  return (
    <div id={`ui-view-${message.id}`}>
      {ui.replacedBy && <ReplacedShell message={message} title={ui.title} show={showOld} setShow={setShowOld} />}
      <ViewShell title={ui.title} agent={agent} sender={sender}
        onCompose={() => window.dispatchEvent(new CustomEvent('relay-compose', { detail: { botId: agent.id, text: `Change the "${ui.title}" view: ` } }))}
        onRegenerate={() => void sender.send(`Regenerate the "${ui.title}" view.`)}>
        <NodeView n={spec.root} ctx={ctx} />
      </ViewShell>
    </div>
  );
}

// ---- Legacy sandboxed views (render_ui) ---------------------------------------

const MIN_H = 60, MAX_H = 1600, PROMPT_GAP_MS = 1500, MAX_PROMPTS = 20;

/** Port of the legacy renderer's UiViewCard: draft frame while streaming, finished frame underneath, same bridge rules. */
export function LegacyUiView({ message, agent }: { message: Message; agent: Bot }) {
  const ui = message.ui!;
  const streaming = !!message.streaming;
  const sender = useViewSender(agent);
  const frame = useRef<HTMLIFrameElement>(null);
  const draftFrame = useRef<HTMLIFrameElement>(null);
  const startedAsDraft = useRef(streaming).current;
  const [draftReady, setDraftReady] = useState(false);
  const [finalReady, setFinalReady] = useState(!startedAsDraft);
  const finalReadyRef = useRef(finalReady); finalReadyRef.current = finalReady;
  const [height, setHeight] = useState(Math.min(MAX_H, Math.max(MIN_H, ui.height ?? 320)));
  const [expanded, setExpanded] = useState(false);
  const [showOld, setShowOld] = useState(false);
  const [frameError, setFrameError] = useState('');
  const sentCount = useRef({ last: 0, count: 0 });
  const busyRef = useRef(sender.busy); busyRef.current = sender.busy;
  const sendRef = useRef(sender.send); sendRef.current = sender.send;
  const showDraft = startedAsDraft && !finalReady;

  useEffect(() => {
    const resize = (h: unknown) => { if (typeof h === 'number' && Number.isFinite(h)) setHeight(Math.min(MAX_H, Math.max(MIN_H, Math.ceil(h)))); };
    const onMessage = (e: globalThis.MessageEvent) => {
      const d = e.data as { relayUi?: number; kind?: string; height?: unknown; message?: unknown; url?: unknown; text?: unknown };
      if (!d || d.relayUi !== 1) return;
      const draft = draftFrame.current;
      if (draft && e.source === draft.contentWindow) {
        if (d.kind === 'draft-ready') setDraftReady(true);
        if (d.kind === 'resize' && !finalReadyRef.current) resize(d.height);
        return;
      }
      const f = frame.current;
      if (!f || e.source !== f.contentWindow) return;
      const engaged = document.activeElement === f;
      if (d.kind === 'resize') resize(d.height);
      else if (d.kind === 'error' && typeof d.message === 'string') setFrameError(d.message.slice(0, 300));
      else if (d.kind === 'link' && engaged && typeof d.url === 'string') {
        try { const u = new URL(d.url); if (u.protocol === 'https:') window.open(u.href, '_blank', 'noopener'); } catch { /* ignore */ }
      } else if (d.kind === 'prompt') {
        const text = typeof d.text === 'string' ? d.text.trim().slice(0, 2000) : '';
        const now = Date.now();
        if (!text || !engaged || now - sentCount.current.last < PROMPT_GAP_MS || sentCount.current.count >= MAX_PROMPTS) return;
        sentCount.current = { last: now, count: sentCount.current.count + 1 };
        if (busyRef.current) return;
        void sendRef.current(text);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  useEffect(() => {
    if (!showDraft || !draftReady) return;
    draftFrame.current?.contentWindow?.postMessage({ relayUiDraft: 1, html: ui.html, css: ui.css ?? '' }, '*');
  }, [showDraft, draftReady, ui.html, ui.css]);

  if (ui.replacedBy && !showOld) return <div id={`ui-view-${message.id}`}><ReplacedShell message={message} title={ui.title} show={showOld} setShow={setShowOld} /></div>;

  return (
    <div id={`ui-view-${message.id}`}>
      {ui.replacedBy && <ReplacedShell message={message} title={ui.title} show={showOld} setShow={setShowOld} />}
      <ViewShell title={ui.title} agent={agent} streaming={streaming} sender={sender}
        onCompose={streaming ? undefined : () => window.dispatchEvent(new CustomEvent('relay-compose', { detail: { botId: agent.id, text: `Change the "${ui.title}" view: ` } }))}
        onRegenerate={streaming ? undefined : () => void sender.send(`Regenerate the "${ui.title}" view.`)}
        onExpand={streaming ? undefined : () => setExpanded(true)}>
        <div className="relative -mx-1">
          {showDraft && <iframe ref={draftFrame} title={`${ui.title} (building)`} src={`relay-ui://draft/${agent.id}`} sandbox="allow-scripts" referrerPolicy="no-referrer" tabIndex={-1} className="w-full border-0" style={{ height }} />}
          {showDraft && !ui.html && <div aria-hidden className="h-24 animate-pulse rounded-md bg-muted motion-reduce:animate-none" />}
          {!streaming && (
            <iframe ref={frame} title={ui.title} src={`relay-ui://widget/${message.id}${startedAsDraft ? '?settled' : ''}`} sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer"
              onLoad={() => setFinalReady(true)} className={cn('w-full border-0', !finalReady && 'invisible absolute inset-0')} style={{ height }} />
          )}
          {streaming && !showDraft && <p role="status" className="inline-flex items-center gap-2 text-sm text-muted-foreground"><Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />Building “{ui.title}”…</p>}
        </div>
        {frameError && (
          <div role="alert" className="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-[13px]">
            <AlertCircle aria-hidden className="size-4 shrink-0 text-danger" /><span className="min-w-0 flex-1">This view hit an error: {frameError}</span>
            <Button variant="outline" size="sm" type="button" disabled={sender.busy || sender.sending} onClick={() => void sender.send(`The interactive view "${ui.title}" showed this error: ${frameError}\nPlease fix it.`)}>Ask to fix</Button>
          </div>
        )}
      </ViewShell>
      <Dialog open={expanded} onOpenChange={setExpanded}>
        <DialogContent className="h-[min(88vh,760px)] w-[min(94vw,980px)] max-w-none">
          <div className="border-b px-5 py-4 pr-12"><DialogTitle className="text-base font-semibold">{ui.title}</DialogTitle><DialogDescription className="sr-only">{ui.title}</DialogDescription></div>
          <iframe title={ui.title} src={`relay-ui://widget/${message.id}?settled`} sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" className="min-h-0 w-full flex-1 border-0" />
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Any saved view: native AgentUI when it has a spec, the sandboxed frame otherwise. A view with neither is shown, never hidden. */
export function UiViewCard({ message, agent }: { message: Message; agent: Bot }) {
  if (message.ui?.spec && message.ui.choice) return <ChoiceCard message={message} agent={agent} />;
  if (message.ui?.spec) return <NativeAgentUi message={message} agent={agent} />;
  if (message.ui?.html || message.streaming) return <LegacyUiView message={message} agent={agent} />;
  return (
    <Alert variant="destructive">
      <AlertTitle>{message.ui?.title ?? 'Interactive view'}</AlertTitle>
      <AlertDescription>This view could not be displayed. Its title was saved, but its content is missing.</AlertDescription>
    </Alert>
  );
}

// ---- show_table / show_form ----------------------------------------------------

export const TableCardView = memo(function TableCardView({ message }: { message: Message }) {
  const t = message.table!;
  const asNode: AgentUiNode = { type: 'table', label: t.title, variant: 'sortable-filterable', columns: t.columns, rows: t.rows };
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText([t.columns, ...t.rows].map(r => r.map(c => String(c).replace(/[\t\n\r]+/g, ' ')).join('\t')).join('\n')); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard unavailable */ }
  };
  return (
    <Card className="overflow-hidden" aria-label={t.title}>
      <CardHeader className="gap-2">
        <CardTitle className="min-w-0 truncate">{t.title}</CardTitle>
        <Button variant="ghost" size="sm" type="button" className="gap-1.5" onClick={() => void copy()}>{copied ? <Check aria-hidden className="size-3.5" /> : <Copy aria-hidden className="size-3.5" />}{copied ? 'Copied' : 'Copy'}</Button>
      </CardHeader>
      <div className="px-4 py-3.5"><AgentTable n={asNode} /></div>
      <div className="flex flex-wrap gap-2 border-t px-4 py-2 text-xs text-muted-foreground"><span>{t.rows.length} {t.rows.length === 1 ? 'row' : 'rows'}</span>{t.source && <span>Source: {t.source}</span>}</div>
    </Card>
  );
});

type FormValues = Record<string, string | boolean>;
const formInitial = (f: FormField): string | boolean => (f.type === 'checkbox' ? f.default === true : f.default === undefined ? '' : String(f.default));

export function FormCardView({ message, agent, messages }: { message: Message; agent: Bot; messages: Message[] }) {
  const form = message.form!;
  const sender = useViewSender(agent);
  const [values, setValues] = useState<FormValues>(() => Object.fromEntries(form.fields.map(f => [f.id, formInitial(f)])));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const answered = messages.slice(messages.indexOf(message) + 1).some(m => m.role === 'user' && !m.fromAgent);
  const locked = answered || sender.sending || sender.sent;
  const set = (id: string, v: string | boolean) => { setValues(s => ({ ...s, [id]: v })); setErrors(e => ({ ...e, [id]: '' })); };
  const submit = async () => {
    const next: Record<string, string> = {};
    for (const f of form.fields) {
      const v = values[f.id];
      if (f.required && (v === '' || v == null)) next[f.id] = `${f.label} is required.`;
      else if (f.type === 'number' && v !== '' && v != null && (!Number.isFinite(Number(v)) || (f.min !== undefined && Number(v) < f.min) || (f.max !== undefined && Number(v) > f.max))) next[f.id] = `${f.label} must be a number${f.min !== undefined || f.max !== undefined ? ` between ${f.min ?? '−∞'} and ${f.max ?? '∞'}` : ''}.`;
    }
    setErrors(next);
    if (Object.keys(next).length) { sender.setError('Fix the highlighted fields, then send again.'); return; }
    const lines = form.fields.map(f => {
      const v = values[f.id];
      const shown = f.type === 'checkbox' ? (v ? 'Yes' : 'No') : String(v).trim() || '(left blank)';
      return `- ${f.label}: ${shown.includes('\n') ? '\n  ' + shown.replace(/\n/g, '\n  ') : shown}`;
    });
    await sender.send([`${form.title}:`, ...lines].join('\n'));
  };
  return (
    <Card className="overflow-hidden" aria-label={form.title}>
      <CardHeader><CardTitle>{form.title}</CardTitle></CardHeader>
      <div className="flex flex-col gap-3.5 px-4 py-3.5">
        {form.intro && <p className="text-sm text-muted-foreground">{form.intro}</p>}
        {form.fields.map(f => {
          const v = values[f.id];
          const err = errors[f.id];
          if (f.type === 'checkbox') return (
            <div key={f.id} className="flex flex-col gap-1">
              <label className="flex cursor-pointer items-start gap-2.5 text-sm"><Checkbox checked={v === true} disabled={locked} onCheckedChange={x => set(f.id, x)} aria-label={f.label} /><span>{f.label}{f.required && <span aria-hidden> *</span>}{f.help && <span className="block text-xs text-muted-foreground">{f.help}</span>}</span></label>
              {err && <span role="alert" className="text-xs text-danger">{err}</span>}
            </div>
          );
          return (
            <div key={f.id} className="flex flex-col gap-1.5">
              <span className="text-[13px] font-medium">{f.label}{f.required && <span aria-hidden> *</span>}</span>
              {f.type === 'textarea' ? <Textarea value={String(v)} placeholder={f.placeholder} disabled={locked} required={f.required} aria-invalid={err ? true : undefined} onChange={e => set(f.id, e.target.value)} />
                : f.type === 'select' ? <SelectField value={String(v)} disabled={locked} placeholder={f.placeholder ?? 'Choose…'} onValueChange={x => set(f.id, x)} options={(f.options ?? []).map(o => ({ value: o, label: o }))} />
                : <Input type={f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text'} value={String(v)} placeholder={f.placeholder} disabled={locked} required={f.required} min={f.min} max={f.max} aria-invalid={err ? true : undefined} onChange={e => set(f.id, e.target.value)} />}
              {f.help && !err && <span className="text-xs text-muted-foreground">{f.help}</span>}
              {err && <span role="alert" className="text-xs text-danger">{err}</span>}
            </div>
          );
        })}
        <div className="flex flex-wrap items-center gap-3">
          <span className="min-w-0 flex-1 text-xs text-muted-foreground">{answered || sender.sent ? 'Answered.' : sender.busy ? `${agent.name} is still working; you can send when it finishes.` : 'Or type your own reply.'}</span>
          {!answered && <Button variant="default" size="default" type="button" disabled={locked || sender.busy} className="gap-1.5" onClick={() => void submit()}>{sender.sending ? <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> : <Send aria-hidden className="size-3.5" />}{form.submitLabel || 'Send'}</Button>}
        </div>
        {sender.note && <p role="status" className="text-[13px]">{sender.note}</p>}
        {sender.error && <p role="alert" className="text-[13px] text-danger">{sender.error}</p>}
      </div>
    </Card>
  );
}



