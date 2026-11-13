// Tasks are stored on agents as sessions. These helpers give the Projects and Tasks features one flat view of them.
import type { Bot, TaskSession } from '../../shared/types';

export type TaskState = 'working' | 'waiting' | 'error' | 'idle';
export interface TaskItem { task: TaskSession; agent: Bot; projectId?: string; state: TaskState }

export const STATE_LABEL: Record<TaskState, string> = { working: 'Working', waiting: 'Needs you', error: 'Stopped', idle: 'Idle' };
export const STATE_ORDER: TaskState[] = ['working', 'waiting', 'error', 'idle'];

/** An agent's live state. Anything that is not working, waiting or stopped counts as idle. */
export const agentState = (agent: Bot): TaskState => (agent.status === 'working' || agent.status === 'waiting' || agent.status === 'error' ? agent.status : 'idle');

/** Every task of every agent, newest first. Only the task an agent is on right now carries that agent's live state. */
export function allTasks(agents: Bot[]): TaskItem[] {
  const items: TaskItem[] = [];
  for (const agent of agents) for (const task of agent.sessions ?? []) {
    items.push({ task, agent, projectId: task.projectId ?? task.trustedProjectId, state: agent.activeSessionId === task.id ? agentState(agent) : 'idle' });
  }
  return items.sort((a, b) => b.task.createdAt - a.task.createdAt);
}

export const taskTitle = (task: TaskSession) => task.title || 'Untitled task';
export const countByState = (items: TaskItem[], state: TaskState) => items.filter(i => i.state === state).length;
