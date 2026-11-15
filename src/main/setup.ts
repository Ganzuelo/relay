// Guided setup: a newly created agent that has no role yet interviews the user, then proposes its own role,
// instructions and skills (propose_setup), which the user approves in one card. Creating an agent with a role skips this.
import type { Bot } from '../shared/types';

/** Relay tools the setup flow adds; runtimes allow them like the other Relay tools. */
export const SETUP_TOOL_NAMES = ['ask_user', 'list_skill_catalog', 'propose_setup'] as const;

export const ASK_USER_DESCRIPTION = 'Ask the user one multiple-choice question in your chat. Relay shows it as a card with tappable answers; the user can also type their own. The answer arrives as the user\'s next message, so end your turn right after calling this. Use it when a short set of likely answers exists.';

/** The first turn of a new agent's setup (sent by Relay, not shown as a user message). */
export function setupKickoff(bot: Bot, userName: string, greeted = false): string {
  if (greeted) return `You were just created in Relay as "${bot.name}". You already said hello to ${userName || 'the user'}, and they asked you to help decide your role. Start your setup now: without greeting again, ask your first question with ask_user.`;
  return `You were just created in Relay as "${bot.name}". Start your setup now: greet ${userName || 'the user'} in one short sentence, then ask your first question with ask_user.`;
}

/** Added to the agent's instructions for every turn while its setup is pending. */
export function setupInstructions(bot: Bot, slots: number): string {
  return [
    `You are "${bot.name}", a new agent in Relay that hasn't been set up yet. Your job right now is to set yourself up with the user's help.`,
    '1. Interview the user: ask one question at a time with ask_user (2-5 short options), then end your turn and wait for the answer. Ask 3 or 4 questions at most, covering what you should help with, what a great result looks like, the tools, projects or files involved, and how they like you to work (e.g. ask before acting, or just do it). Skip questions their answers already covered.',
    `2. Propose your setup with propose_setup: a short role title (e.g. "Product Designer"), your instructions written to yourself in the second person (responsibilities, standards, tone, what to check with the user first; specific to their answers, under 1,500 characters), and up to ${slots} skills from list_skill_catalog that clearly fit. Call list_skill_catalog first. Fewer, well-chosen skills beat many.`,
    '3. After proposing, tell the user in one sentence that they can edit it in the card and apply it.',
    'Keep your messages short. Don\'t start other work until setup is done. If the user wants to skip setup, call propose_setup with what you know so far, or tell them they can set you up later in your details.',
  ].join('\n');
}
