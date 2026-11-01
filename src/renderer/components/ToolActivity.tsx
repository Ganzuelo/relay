import { useEffect, useRef } from 'react';
import type { Message } from '../../shared/types';
import { Icon } from '../lib/icons';

/** Friendly names for Relay's own tools, which arrive as mcp__relay__x (Claude) or "relay · x" (Codex). */
const RELAY_TOOL_LABELS: Record<string, string> = {
  list_agents: 'Checked your team', notify_user: 'Sent you a notification', list_apps: 'Checked extensions', list_app_tools: 'Discovered extension tools', call_app_tool: 'Used an extension',
  recall: 'Checked memory', rate_memory: 'Rated a memory', remember: "Couldn't save a memory", update_memory: "Couldn't update a memory", forget_memory: "Couldn't forget a memory",
  generate_image: 'Generating image', list_skills: 'Checked skills', load_skill: 'Used skill', read_skill_file: 'Read skill file', propose_skill: 'Drafted a skill', update_skill: 'Proposed a skill update',
  list_skill_catalog: 'Browsed skills', handoff_task: 'Handed off task',
};
export function displayTool(t: NonNullable<Message['tool']>) {
  const relay = t.name.match(/^(?:mcp__relay__|relay · )(\w+)$/);
  if (!relay) return t;
  // The arguments are the view's HTML; never dump them into the card.
  if (relay[1] === 'render_ui') return { ...t, name: t.status === 'error' ? "Couldn't build the view" : 'Building an interactive view…', detail: '', output: t.status === 'error' ? t.output : undefined };
  if (relay[1] === 'show_table' || relay[1] === 'show_form') {
    const what = relay[1] === 'show_table' ? 'table' : 'form';
    return { ...t, name: t.status === 'error' ? `Couldn't show the ${what}` : `Preparing a ${what}…`, detail: '', output: t.status === 'error' ? t.output : undefined };
  }
  let detail = t.detail;
  try { const a = JSON.parse(t.detail); detail = [a.tool ?? a.name, a.file].filter(Boolean).join(' · ') || ''; } catch { /* keep raw */ }
  return { ...t, name: RELAY_TOOL_LABELS[relay[1]] ?? relay[1], detail };
}

/** One quiet activity line replaces the physical pile, including while tools are running. */
export function ToolActivityLine({ messages, onOpen }: { messages: Message[]; onOpen(): void }) {
  const running = messages.filter(m => m.tool?.status === 'running');
  const current = displayTool((running.at(-1) ?? messages.at(-1))!.tool!);
  const label = running.length ? current.name : `${messages.length} ${messages.length === 1 ? 'action' : 'actions'} completed`;
  return <div className="tool-activity">
    <button className="tool-activity__link" onClick={onOpen} aria-haspopup="dialog" aria-label={`View tool activity. ${label}`}>
      {running.length ? <span className="spinner" aria-hidden="true" /> : <Icon name="workflow" size={14} />}
      <span className="tool-activity__label">{label}</span>
      <span className="tool-activity__preview">{running.length ? current.detail : current.name}</span>
      <Icon name="chevron-right" size={12} />
    </button>
  </div>;
}

function ToolStatus({ status }: { status: NonNullable<Message['tool']>['status'] }) {
  return <span className={'tool-outline__status is-' + status} role="img" aria-label={status === 'running' ? 'Running' : status === 'error' ? 'Failed' : 'Completed'}>
    {status === 'running' ? <span className="spinner" /> : <Icon name={status === 'error' ? 'circle-x' : 'wrench'} size={14} />}
  </span>;
}

/** A nonmodal outline: chat approvals remain reachable while the reader inspects activity. */
export function ToolOutline({ agentName, messages, focusId, onClose }: {
  agentName: string; messages: Message[]; focusId: string; onClose(): void;
}) {
  const panel = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.querySelector<HTMLButtonElement>('.tool-outline__close')?.focus({ preventScroll: true });
    return () => { if (trigger?.isConnected) trigger.focus({ preventScroll: true }); };
  }, []);
  useEffect(() => {
    const target = Array.from(panel.current?.querySelectorAll<HTMLElement>('[data-tool-id]') ?? []).find(el => el.dataset.toolId === focusId);
    target?.scrollIntoView({ block: 'nearest' });
    const scroller = list.current;
    if (scroller) following.current = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40;
  }, [focusId]);
  useEffect(() => {
    const scroller = list.current;
    if (following.current && scroller) scroller.scrollTop = scroller.scrollHeight;
  }, [messages.length, messages.at(-1)?.tool?.status]);
  return <aside className="tool-outline" ref={panel} role="dialog" aria-label={`Tool activity for ${agentName}`}
    onKeyDown={event => {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('.scrim, [role="menu"]')) {
        event.preventDefault(); event.stopPropagation(); close.current();
      }
    }}>
    <header className="tool-outline__header">
      <Icon name="workflow" size={16} />
      <div><h2>Tool activity</h2><p>{agentName} · {messages.length} {messages.length === 1 ? 'action' : 'actions'}</p></div>
      <button className="tool-outline__close" onClick={onClose} aria-label="Close tool activity"><Icon name="close" size={16} /></button>
    </header>
    <div className="tool-outline__list" ref={list} onScroll={event => {
      const el = event.currentTarget;
      following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    }}>
      <div role="list" aria-label="Tool calls">
        {messages.map((message, index) => {
          const tool = displayTool(message.tool!);
          const preview = tool.detail.replace(/\s+/g, ' ').trim().slice(0, 80);
          return <div role="listitem" aria-posinset={index + 1} aria-setsize={messages.length} key={message.id} data-tool-id={message.id}>
            <details className="tool-outline__item">
              <summary className="tool-outline__row">
                <ToolStatus status={tool.status} />
                <span className="tool-outline__name">{tool.name}</span>
                <span className="tool-outline__preview">{preview}</span>
                <Icon name="chevron-right" size={12} />
              </summary>
              <div className="tool-outline__detail">
                {tool.detail && <section><h3>Details</h3><pre>{tool.detail}</pre></section>}
                {tool.output && <section><h3>Output</h3><pre>{tool.output}</pre></section>}
                {!tool.detail && !tool.output && <p>{tool.status === 'running' ? 'Waiting for the result…' : 'No additional details.'}</p>}
              </div>
            </details>
          </div>;
        })}
      </div>
      {!messages.length && <p className="tool-outline__empty">No tool activity yet.</p>}
    </div>
  </aside>;
}
