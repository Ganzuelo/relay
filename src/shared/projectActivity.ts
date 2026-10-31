// Live project activity for the sidebar and project page, derived from task sessions and agent status.
import type { AppState, Bot, Project, TaskSession } from './types';

/** working: the agent is running it; approval: the agent waits for the user; review: its branch waits for review. */
export type LiveTaskStatus = 'working' | 'approval' | 'review';
export interface ProjectTask { bot: Bot; session: TaskSession; status: LiveTaskStatus | null }
export interface ProjectActivity {
  /** Live tasks only, approvals first. */
  live: ProjectTask[];
  dot: 'working' | 'approval' | null;
  subtitle: string;
  /** Accessible name for the project row. */
  label: string;
  unread: boolean;
}

export function taskStatus(bot: Bot, session: TaskSession): LiveTaskStatus | null {
  const active = session.id === bot.activeSessionId;
  if (active && bot.status === 'waiting') return 'approval';
  if (active && bot.status === 'working') return 'working';
  // Until reviewed merges ship (projects stage 4), a task's isolated branch waits for review once its agent stops.
  if (session.workspace?.mode === 'git-worktree' && session.workspace.branch) return 'review';
  return null;
}

export const STATUS_TEXT: Record<LiveTaskStatus, string> = { working: 'Working', approval: 'Needs approval', review: 'Ready to review' };

/** Every task in the project, live and finished, newest first. */
export function projectTasks(state: Pick<AppState, 'bots'>, projectId: string): ProjectTask[] {
  return state.bots.flatMap(bot => (bot.sessions ?? []).filter(s => s.projectId === projectId).map(session => ({ bot, session, status: taskStatus(bot, session) })))
    .sort((a, b) => b.session.createdAt - a.session.createdAt);
}

const RANK: Record<LiveTaskStatus, number> = { approval: 0, working: 1, review: 2 };
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function projectActivity(state: Pick<AppState, 'bots'>, project: Project): ProjectActivity {
  const live = projectTasks(state, project.id).filter(t => t.status).sort((a, b) => RANK[a.status!] - RANK[b.status!]);
  const of = (s: LiveTaskStatus) => live.filter(t => t.status === s);
  const approval = of('approval'), working = of('working'), review = of('review');
  const parts = [
    approval.length && (approval.length === 1 ? `${approval[0].bot.name} needs approval` : `${approval.length} need approval`),
    working.length && (working.length === 1 ? `${working[0].bot.name} working` : `${working.length} agents working`),
    review.length && `${review.length} to review`,
  ].filter(Boolean) as string[];
  const unread = state.bots.some(b => b.unread && b.sessions?.find(s => s.id === b.activeSessionId)?.projectId === project.id);
  const counts = [
    working.length && plural(working.length, 'agent working', 'agents working'),
    approval.length && plural(approval.length, 'needs approval', 'need approval'),
    review.length && `${review.length} to review`,
  ].filter(Boolean);
  return {
    live,
    dot: approval.length ? 'approval' : working.length ? 'working' : null,
    subtitle: parts.join(' · ') || 'No active tasks',
    label: [`${project.name} project`, ...counts, project.pinned && 'Pinned', unread && 'Unread activity'].filter(Boolean).join(', '),
    unread,
  };
}

/** The most recent of the stored activity time and the agents currently on its tasks. */
export function projectLastActivity(state: Pick<AppState, 'bots'>, project: Project): number {
  return state.bots.reduce((latest, b) => b.sessions?.find(s => s.id === b.activeSessionId)?.projectId === project.id ? Math.max(latest, b.lastActivityAt) : latest, project.lastActivityAt);
}

/** Pinned first, then by most recent activity. */
export function sortProjects<P extends Project>(state: Pick<AppState, 'bots'>, projects: P[]): P[] {
  return [...projects].sort((a, b) => Number(b.pinned) - Number(a.pinned) || projectLastActivity(state, b) - projectLastActivity(state, a));
}

/** The project an agent's current task belongs to, if any. */
export function agentProject(state: Pick<AppState, 'projects'>, bot: Bot): Project | undefined {
  const projectId = bot.sessions?.find(s => s.id === bot.activeSessionId)?.projectId;
  return projectId ? state.projects.find(p => p.id === projectId) : undefined;
}

export const START_TASK_HINT = 'Starts a task for your primary agent in this project';
