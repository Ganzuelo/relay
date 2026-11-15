// A new agent's scripted first chat. The New agent dialog asks only for a name and a color; the agent then greets the
// user and asks, as lettered multiple-choice AgentUI cards the user must answer, which model family it runs on, which
// version of it, and which role it takes. "Help me decide" hands off to guided setup (a real turn). Relay writes these
// messages; no model runs until then. Shared by the main process and the browser preview so both tell the same script.
import type { AgentUiNode } from './agentUi';
import { runtimeReady, type Connections } from './runtimeReady';
import type { Bot, Message, RoleTemplate, RuntimeKind, RuntimeModel } from './types';

export const HELP_ME_DECIDE = 'Help me decide';
export const PICK_AN_OPTION = 'Pick one of the options above to continue.';
export type OnboardingStep = 'model' | 'version' | 'role';

/** Model families, each run by its local agent when ready, otherwise by its chat sign-in or API. */
const FAMILIES: { label: string; runtimes: RuntimeKind[] }[] = [
  { label: 'Claude', runtimes: ['claude-code', 'anthropic'] },
  { label: 'GPT', runtimes: ['codex', 'openai'] },
];

/** The families something ready can run, with the runtime that runs each. */
export function modelFamilies(c: Connections): { label: string; runtime: RuntimeKind }[] {
  return FAMILIES.flatMap(f => {
    const runtime = f.runtimes.find(r => runtimeReady(c, r).ok);
    return runtime ? [{ label: f.label, runtime }] : [];
  });
}

/** Saved roles no agent has yet (matched by id or title), then Help me decide. Keeps the list short as the team grows. */
export function roleOptions(roles: RoleTemplate[], agents: Bot[]) {
  const taken = new Set(agents.flatMap(a => (a.role ? [a.role.id, a.role.title.toLowerCase()] : a.label ? [a.label.toLowerCase()] : [])));
  return [...roles.filter(r => !r.adHoc && !taken.has(r.id) && !taken.has(r.title.toLowerCase())).map(r => r.title), HELP_ME_DECIDE];
}

type Draft = Omit<Message, 'id' | 'createdAt'>;

const say = (bot: Bot, text: string): Draft => ({ botId: bot.id, role: 'assistant', text });

/** A multiple-choice card: one list of options, lettered A, B, C… Each option sends its label as the user's reply. */
function choice(bot: Bot, step: OnboardingStep, title: string, options: { label: string; value?: string }[]): Draft {
  const root: AgentUiNode = { type: 'stack', children: options.map(o => ({ type: 'button', label: o.label, action: { kind: 'prompt', prompt: o.label } })) };
  const values = Object.fromEntries(options.filter(o => o.value !== undefined).map(o => [o.label, o.value!]));
  return { botId: bot.id, role: 'ui', text: title, ui: { title, html: '', spec: { root }, choice: { step, ...(Object.keys(values).length ? { values } : {}) } } };
}

/** The options a choice card offers, in order. */
export const choiceOptions = (m: Message): string[] =>
  (m.ui?.spec?.root.children ?? []).flatMap(n => (n.action?.kind === 'prompt' && n.action.prompt ? [n.action.prompt] : []));

/** The card waiting on the agent's current step. */
export const pendingChoice = (bot: Bot, messages: Message[]) =>
  messages.findLast(m => m.ui?.choice?.step === bot.onboarding && !m.ui?.choice?.answer);

/** The greeting and the model family question. */
export function greeting(bot: Bot, userName: string, c: Connections): Draft[] {
  return [
    say(bot, `Hey ${userName.trim() || 'there'}, I'm ${bot.name}!`),
    choice(bot, 'model', 'First, which model family should I run on?', modelFamilies(c).map(f => ({ label: f.label }))),
  ];
}

/** Which version of the family. Empty when the runtime lists no models; the caller goes straight to the role. */
export function versionQuestion(bot: Bot, family: string, models: RuntimeModel[]): Draft[] {
  if (!models.length) return [];
  return [choice(bot, 'version', `${family} it is. Which version?`, models.map(m => ({ label: m.label, value: m.value })))];
}

export function roleQuestion(bot: Bot, runsOn: string, roles: RoleTemplate[], agents: Bot[]): Draft[] {
  return [
    say(bot, `Great, I'll run on ${runsOn}.`),
    choice(bot, 'role', 'What role should I take on?', roleOptions(roles, agents.filter(a => a.id !== bot.id)).map(label => ({ label }))),
  ];
}

export const roleDone = (bot: Bot, role: string): Draft => say(bot, `I'm set up as your ${role}. What should we work on first?`);
