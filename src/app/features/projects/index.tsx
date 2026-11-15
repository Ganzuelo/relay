import { Button } from '../../components/ui/button';
import { useMemo } from 'react';
import { Folder, GitBranch } from 'lucide-react';
import type { Project } from '../../../shared/types';
import { Card, ghostButton, solidButton } from '../../components/controls';
import { Dot, StatePill } from '../../components/identity';
import { Page } from '../../components/Page';
import { PanelEmpty, PanelRow } from '../../components/PanelRow';
import { cn } from '../../lib/cn';
import { useApp } from '../../state/store';
import { STATE_LABEL, STATE_ORDER, allTasks, countByState, taskTitle, type TaskItem } from '../../state/tasks';
import { navigate, useQuery, useRoute, type Route } from '../../state/ui';
import { Conversation } from '../conversation';
import type { Feature } from '../types';
import { projectModules } from '../../../shared/projectModules';
import { GitActivity } from './GitActivity';
import { AddModule, DocsModule } from './modules';
import { TicketsModule } from './tickets';
import { DeploymentsModule } from './deployments';
import { NewProject } from './NewProject';
import { NewTask } from './NewTask';
import { ProjectSettings } from './ProjectSettings';

const ordered = (projects: Project[]) => [...projects].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.lastActivityAt - a.lastActivityAt);
/** With no project in the route, the first one is shown. */
const currentId = (route: Route, projects: Project[]) => route.id ?? ordered(projects)[0]?.id;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** `projects/<id>/new` is the new-task form; task ids are UUIDs, so they never collide with it. */
const NEW_TASK = 'new';
/** `projects/<id>/settings` is the project settings page. */
const SETTINGS = 'settings';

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
  if (route.id === 'new') return <NewProject />;
  if (!project) return <Page title="Projects"><p className="text-muted-foreground">{route.id ? 'This project isn’t in Relay any more.' : 'No projects yet.'}</p></Page>;
  if (route.sub === NEW_TASK) return <NewTask key={project.id} project={project} />;
  if (route.sub === SETTINGS) return <ProjectSettings key={project.id} project={project} />;

  const open = tasks.find(t => t.task.id === route.sub);
  if (open) {
    return (
      <Page title={taskTitle(open.task)} subtitle={`${project.name} · ${open.agent.name}`} actions={<StatePill state={open.state} />} flush>
        <Conversation agent={open.agent} taskId={open.task.id} />
      </Page>
    );
  }
  return <ProjectSummary project={project} tasks={tasks} />;
}

function ProjectSummary({ project, tasks }: { project: Project; tasks: TaskItem[] }) {
  const newTask = () => navigate({ feature: 'projects', id: project.id, sub: NEW_TASK });
  const modules = projectModules(project);
  const hasRepository = modules.some(m => m.kind === 'repository');
  return (
    <Page title={project.name} subtitle={project.path}
      actions={<>
        {project.integrationBranch && <span className="inline-flex h-7 items-center gap-1.5 rounded-sm border px-2.5 text-xs"><GitBranch aria-hidden className="size-3.25" />{project.integrationBranch}</span>}
        <Button variant="outline" size="default" type="button" className={ghostButton} onClick={() => navigate({ feature: 'projects', id: project.id, sub: SETTINGS })}>Project settings</Button>
        <Button variant="default" size="default" type="button" className={solidButton} onClick={newTask}>New task</Button>
      </>}>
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
          {hasRepository && <GitActivity key={project.id} project={project} />}
          <Card title="Tasks" action={<Button variant="outline" size="default" type="button" className={cn(ghostButton, 'h-7.5')} onClick={newTask}>New task</Button>}>
            {tasks.length === 0 && <p className="p-4 text-[13px] text-muted-foreground">No tasks in this project yet.</p>}
            <ul className="px-2 pb-2.5 pt-1.5">
              {tasks.map(item => (
                <li key={item.task.id}>
                  <Button variant="ghost" size="default" type="button" onClick={() => navigate({ feature: 'projects', id: project.id, sub: item.task.id })}
                    className="flex w-full items-center gap-2.5 rounded-sm px-2 py-2.5 text-left text-[13px] hover:bg-muted">
                    <Dot state={item.state} className="size-2" />
                    <span className="min-w-0 flex-1 truncate">{taskTitle(item.task)}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">{item.agent.name}</span>
                    <span className="shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium">{STATE_LABEL[item.state]}</span>
                  </Button>
                </li>
              ))}
            </ul>
          </Card>
        </div>
        {modules.filter(m => m.kind !== 'repository').map(m => (
          m.kind === 'docs' ? <DocsModule key={`docs-${project.id}`} project={project} />
          : m.kind === 'tickets' ? <TicketsModule key={`tickets-${project.id}`} project={project} />
          : <DeploymentsModule key={`deployments-${project.id}`} project={project} />
        ))}
        <AddModule project={project} />
      </div>
    </Page>
  );
}

export const projects: Feature = { id: 'projects', title: 'Projects', icon: Folder, Panel: ProjectsPanel, Page: ProjectsPage,
  create: { label: 'New project', route: { feature: 'projects', id: 'new' } } };
