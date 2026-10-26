import { useEffect, useReducer } from 'react';
import type { AppEvent, AppState } from '../../shared/types';
import { api } from './ui';

type Action = { type: 'init'; state: AppState } | { type: 'event'; event: AppEvent };

function reduce(state: AppState | null, action: Action): AppState | null {
  if (action.type === 'init') return action.state;
  if (!state) return state;
  const e = action.event;
  switch (e.type) {
    case 'notifications': return { ...state, notifications: e.notifications };
    case 'notification-alert': case 'open-notification': return state;
    case 'projects': return { ...state, projects: e.projects };
    case 'tickets': return { ...state, tickets: e.tickets };
    case 'routines': return { ...state, routines: e.routines };
    case 'mcp-connections': return { ...state, mcpConnections: e.connections };
    case 'ssh-connections': return { ...state, sshConnections: e.connections };
    case 'roles': return { ...state, roles: e.roles };
    case 'bot': {
      const i = state.bots.findIndex(b => b.id === e.bot.id);
      const bots = i >= 0 ? state.bots.map(b => (b.id === e.bot.id ? e.bot : b)) : [e.bot, ...state.bots];
      return { ...state, bots };
    }
    case 'bot-removed': {
      const messages = { ...state.messages };
      delete messages[e.botId];
      return { ...state, bots: state.bots.filter(b => b.id !== e.botId), messages };
    }
    case 'message': {
      const list = state.messages[e.message.botId] ?? [];
      const i = list.findIndex(m => m.id === e.message.id);
      const next = i >= 0 ? list.map(m => (m.id === e.message.id ? e.message : m)) : [...list, e.message];
      return { ...state, messages: { ...state.messages, [e.message.botId]: next } };
    }
    case 'message-delta': {
      const list = state.messages[e.botId] ?? [];
      return { ...state, messages: { ...state.messages, [e.botId]: list.map(m => (m.id === e.messageId ? { ...m, text: m.text + e.delta } : m)) } };
    }
    case 'message-removed': {
      const list = state.messages[e.botId];
      return list ? { ...state, messages: { ...state.messages, [e.botId]: list.filter(m => m.id !== e.messageId) } } : state;
    }
    case 'providers': return { ...state, providers: e.providers };
    case 'runtimes': return { ...state, runtimes: e.runtimes };
    case 'accounts': return { ...state, accounts: e.accounts };
    case 'skills': return { ...state, skills: e.skills };
    case 'skill-sources': return { ...state, skillSources: e.sources };
    case 'settings': return { ...state, settings: e.settings };
    case 'memories': return { ...state, memoryCount: e.count };
    case 'notify': case 'open-bot': case 'open-capture': case 'sandbox-install': return state;
    default: {
      const unexpected: never = e;
      return unexpected;
    }
  }
}

export function useAppState() {
  const [state, dispatch] = useReducer(reduce, null);
  useEffect(() => {
    // Subscribe first so no event is lost between the snapshot and the subscription.
    const queued: AppEvent[] = [];
    let ready = false;
    const off = api().onEvent(event => (ready ? dispatch({ type: 'event', event }) : queued.push(event)));
    api().getState().then(s => {
      dispatch({ type: 'init', state: s });
      ready = true;
      // Deltas may already be in the snapshot; replaying them would duplicate text. Whole-object events are idempotent.
      for (const event of queued) if (event.type !== 'message-delta') dispatch({ type: 'event', event });
    });
    return off;
  }, []);
  return state;
}
