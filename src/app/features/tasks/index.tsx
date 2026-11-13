// Every agent's tasks in one table. The route's `id` is the state filter; absent means all.
// The states are an agent's real ones (working, needs you, stopped, idle). A todo / in review / done
// workflow, as drawn in the mock, needs a decision on how it maps to Relay's tickets and sessions.
import { useMemo } from 'react';
import { ListChecks } from 'lucide-react';
import { Dot } from '../../components/identity';
import { Page } from '../../components/Page';
import { FilterRow } from '../../components/PanelRow';
import { ago } from '../../lib/time';
import { useApp } from '../../state/store';
import { STATE_LABEL, STATE_ORDER, allTasks, countByState, taskTitle, type TaskState } from '../../state/tasks';
import { navigate, useQuery, useRoute, type Route } from '../../state/ui';
import type { Feature } from '../types';

const filterOf = (route: Route): TaskState | undefined => STATE_ORDER.find(state => state === route.id);

function TasksPanel() {
  const agents = useApp(s => s.bots);
  const filter = filterOf(useRoute());
  const tasks = useMemo(() => allTasks(agents), [agents]);
  return (
    <>
      <FilterRow label="All tasks" count={tasks.length} active={!filter} onClick={() => navigate({ feature: 'tasks' })} leading={<span aria-hidden className="size-2" />} />
      {STATE_ORDER.map(state => (
        <FilterRow key={state} label={STATE_LABEL[state]} count={countByState(tasks, state)} active={filter === state}
          onClick={() => navigate({ feature: 'tasks', id: state })} leading={<Dot state={state} className="size-2" />} />
      ))}
    </>
  );
}

function TasksPage({ route }: { route: Route }) {
  const agents = useApp(s => s.bots);
  const projects = useApp(s => s.projects);
  const query = useQuery();
  const filter = filterOf(route);
  const tasks = useMemo(() => allTasks(agents), [agents]);
  const projectName = (id?: string) => projects.find(p => p.id === id)?.name;
  const rows = tasks.filter(t => (!filter || t.state === filter) && (!query || `${taskTitle(t.task)} ${t.agent.name} ${projectName(t.projectId) ?? ''}`.toLowerCase().includes(query)));
  return (
    <Page title={filter ? STATE_LABEL[filter] : 'All tasks'}>
      {rows.length === 0 ? <p className="text-muted-foreground">{tasks.length ? 'No task matches.' : 'No tasks yet.'}</p> : (
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full min-w-160 border-collapse text-[13px]">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                {['Task', 'Project', 'Agent', 'Status', 'Started'].map(heading => <th key={heading} className="px-4 py-2.5 font-medium">{heading}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map(item => (
                <tr key={item.task.id} className="border-b last:border-b-0 hover:bg-muted">
                  <td className="px-4 py-3 font-medium">
                    <button type="button" className="text-left hover:underline"
                      onClick={() => navigate(item.projectId ? { feature: 'projects', id: item.projectId, sub: item.task.id } : { feature: 'agents', id: item.agent.id })}>
                      {taskTitle(item.task)}
                    </button>
                  </td>
                  <td className="px-4 py-3 text-xs text-muted-foreground">{projectName(item.projectId) ?? 'No project'}</td>
                  <td className="px-4 py-3">{item.agent.name}</td>
                  <td className="px-4 py-3"><span className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium"><Dot state={item.state} />{STATE_LABEL[item.state]}</span></td>
                  <td className="px-4 py-3 text-muted-foreground">{ago(item.task.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Page>
  );
}

export const tasks: Feature = { id: 'tasks', title: 'Tasks', icon: ListChecks, Panel: TasksPanel, Page: TasksPage };
