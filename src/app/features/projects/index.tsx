import { useMemo } from 'react';
import { Folder, GitBranch } from 'lucide-react';
import type { Project } from '../../../shared/types';
import { Card } from '../../components/controls';
import { Dot, StatePill } from '../../components/identity';
import { Page, Pending } from '../../components/Page';
import { PanelEmpty, PanelRow } from '../../components/PanelRow';
import { useApp } from '../../state/store';
import { STATE_LABEL, STATE_ORDER, allTasks, countByState, taskTitle } from '../../state/tasks';
import { navigate, useQuery, useRoute, type Route } from '../../state/ui';
import type { Feature } from '../types';

const ordered = (projects: Project[]) => [...projects].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.lastActivityAt - a.lastActivityAt);
/** With no project in the route, the first one is shown. */
const currentId = (route: Route, projects: Project[]) => route.id ?? ordered(projects)[0]?.id;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function ProjectsPanel() {
  const projects = useApp(s => s.projects);
  const agents = useApp(s => s.bots);
  const route = useRoute();
  const query = useQuery();
  const tasks = useMemo(() => allTasks(agents), [agents]);
  if (!projects.length) return <PanelEmpty>Add a folder to start a project.</PanelEmpty>;
  const shown = ordered(projects).filter(p => p.name.toLowerCase().includes(query));
  if (!shown.length) return <PanelEmpty>No project matches that search.</PanelEmpty>;
  const selected = currentId(route, projects);
  return <>{shown.map(project => {
    const count = tasks.filter(t => t.projectId === project.id).length;
    return (
      <PanelRow key={project.id} active={project.id === selected} onClick={() => navigate({ feature: 'projects', id: project.id })}>
        <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-sm border bg-background"><Folder className="size-3.5" /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate">{project.name}</span>
          <span className="block truncate text-[11px] font-normal text-muted-foreground">{[project.integrationBranch, plural(count, 'task')].filter(Boolean).join(' · ')}</span>
        </span>
      </PanelRow>
    );
  })}</>;
}

function ProjectsPage({ route }: { route: Route }) {
  const projects = useApp(s => s.projects);
  const agents = useApp(s => s.bots);
  const project = projects.find(p => p.id === currentId(route, projects));
  const tasks = useMemo(() => (project ? allTasks(agents).filter(t => t.projectId === project.id) : []), [agents, project]);
  if (route.id === 'new') return <Page title="New project"><Pending what="Adding a project here" milestone={2} /></Page>;
  if (!project) return <Page title="Projects"><p className="text-muted-foreground">No projects yet.</p></Page>;

  const open = tasks.find(t => t.task.id === route.sub);
  if (open) {
    return (
      <Page title={taskTitle(open.task)} subtitle={`${project.name} · ${open.agent.name}`} actions={<StatePill state={open.state} />}>
        <Pending what="The task's conversation, changes and history" milestone={1} className="mx-auto" />
      </Page>
    );
  }

  return (
    <Page title={project.name} subtitle={project.path}
      actions={project.integrationBranch && <span className="inline-flex h-7 items-center gap-1.5 rounded-sm border px-2.5 text-xs"><GitBranch aria-hidden className="size-3.25" />{project.integrationBranch}</span>}>
      <div className="flex max-w-300 flex-col gap-5">
        <div className="grid grid-cols-[repeat(auto-fit,minmax(160px,1fr))] gap-3">
          {STATE_ORDER.map(state => (
            <div key={state} className="rounded-md border bg-card px-4 py-3.5">
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground"><Dot state={state} />{STATE_LABEL[state]}</div>
              <div className="mt-1 text-2xl font-semibold">{countByState(tasks, state)}</div>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(340px,1fr))] items-start gap-5">
          <Card title="Recent Git activity">
            <div className="p-4"><Pending what="This project's commit history" milestone={2} className="border-0 p-0" /></div>
          </Card>
          <Card title="Tasks">
            {tasks.length === 0 && <p className="p-4 text-[13px] text-muted-foreground">No tasks in this project yet.</p>}
            <ul className="px-2 pb-2.5 pt-1.5">
              {tasks.map(item => (
                <li key={item.task.id}>
                  <button type="button" onClick={() => navigate({ feature: 'projects', id: project.id, sub: item.task.id })}
                    className="flex w-full items-center gap-2.5 rounded-sm px-2 py-2.5 text-left text-[13px] hover:bg-muted">
                    <Dot state={item.state} className="size-2" />
                    <span className="min-w-0 flex-1 truncate">{taskTitle(item.task)}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">{item.agent.name}</span>
                    <span className="shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium">{STATE_LABEL[item.state]}</span>
                  </button>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </Page>
  );
}

export const projects: Feature = { id: 'projects', title: 'Projects', icon: Folder, Panel: ProjectsPanel, Page: ProjectsPage,
  create: { label: 'New project', route: { feature: 'projects', id: 'new' } } };
