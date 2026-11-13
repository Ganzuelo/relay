// Applies main-process events to the app state snapshot.
import type { AppEvent, AppState } from '../../shared/types';

export function reduce(state: AppState, e: AppEvent): AppState {
  switch (e.type) {
    case 'notifications': return { ...state, notifications: e.notifications };
    case 'projects': return { ...state, projects: e.projects };
    case 'tickets': return { ...state, tickets: e.tickets };
    case 'routines': return { ...state, routines: e.routines };
    case 'mcp-connections': return { ...state, mcpConnections: e.connections };
    case 'ssh-connections': return { ...state, sshConnections: e.connections };
    case 'roles': return { ...state, roles: e.roles };
    case 'bot': {
      const known = state.bots.some(b => b.id === e.bot.id);
      return { ...state, bots: known ? state.bots.map(b => (b.id === e.bot.id ? e.bot : b)) : [e.bot, ...state.bots] };
    }
    case 'bot-removed': {
      const messages = { ...state.messages };
      delete messages[e.botId];
      return { ...state, bots: state.bots.filter(b => b.id !== e.botId), messages };
    }
    case 'message': {
      const list = state.messages[e.message.botId] ?? [];
      const known = list.some(m => m.id === e.message.id);
      return { ...state, messages: { ...state.messages, [e.message.botId]: known ? list.map(m => (m.id === e.message.id ? e.message : m)) : [...list, e.message] } };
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
    // Signals, not state: features subscribe to these through onSignal.
    case 'notification-alert': case 'open-notification': case 'notify': case 'open-bot': case 'open-capture': case 'sandbox-install': return state;
    default: {
      const unexpected: never = e;
      return unexpected;
    }
  }
}
