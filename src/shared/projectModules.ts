import type { Project, ProjectModule, ProjectModuleKind } from './types';

export const PROJECT_MODULE_KINDS: ProjectModuleKind[] = ['repository', 'docs', 'tickets', 'deployments'];
const MAX_DOC_FOLDERS = 12;

/** The modules a project shows. Projects saved before modules keep every section the page used to show. */
export function projectModules(project: Pick<Project, 'modules'>): ProjectModule[] {
  return project.modules ?? PROJECT_MODULE_KINDS.map(kind => ({ kind }) as ProjectModule);
}

export function projectModule<K extends ProjectModuleKind>(project: Pick<Project, 'modules'>, kind: K): Extract<ProjectModule, { kind: K }> | undefined {
  return projectModules(project).find(m => m.kind === kind) as Extract<ProjectModule, { kind: K }> | undefined;
}

/** Agents see a project's tickets unless its board is private. A project without the module still takes tickets. */
export const ticketsShared = (project: Pick<Project, 'modules'>) => !projectModule(project, 'tickets')?.private;

/** The modules after a ticket lands in the project: Tickets is added when it's missing, so the ticket shows. */
export function withTicketsModule(project: Pick<Project, 'modules'>): ProjectModule[] | undefined {
  const modules = projectModules(project);
  return modules.some(m => m.kind === 'tickets') ? undefined : [...modules, { kind: 'tickets' }];
}

/** A clean, project-relative folder: forward slashes, no `..`, no absolute or drive paths. `.` is the root. */
export function cleanDocFolder(input: unknown): string {
  if (typeof input !== 'string') throw new Error('Invalid docs folder.');
  const folder = input.trim().replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '') || '.';
  if (folder.length > 200 || /[\x00-\x1f]/.test(folder) || folder.startsWith('/') || /^[a-z]:/i.test(folder)
    || (folder !== '.' && folder.split('/').some(part => !part || part === '.' || part === '..'))) throw new Error(`"${input}" isn't a folder inside the project.`);
  return folder;
}

export function validateModules(value: unknown): ProjectModule[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > PROJECT_MODULE_KINDS.length) throw new Error('Invalid project modules.');
  const seen = new Set<string>();
  return value.map((m: Partial<{ kind: ProjectModuleKind; folders: unknown; private: unknown }>): ProjectModule => {
    if (!m || typeof m !== 'object' || !PROJECT_MODULE_KINDS.includes(m.kind!)) throw new Error('Invalid project module.');
    if (seen.has(m.kind!)) throw new Error('A project can have each module once.');
    seen.add(m.kind!);
    if (m.kind === 'docs') {
      if (m.folders === undefined) return { kind: 'docs' };
      if (!Array.isArray(m.folders) || m.folders.length > MAX_DOC_FOLDERS) throw new Error(`Choose up to ${MAX_DOC_FOLDERS} docs folders.`);
      const folders = [...new Set(m.folders.map(cleanDocFolder))];
      return folders.length ? { kind: 'docs', folders } : { kind: 'docs' };
    }
    if (m.kind === 'tickets') {
      if (m.private !== undefined && typeof m.private !== 'boolean') throw new Error('Invalid tickets setting.');
      return m.private ? { kind: 'tickets', private: true } : { kind: 'tickets' };
    }
    return { kind: m.kind! } as ProjectModule;
  });
}
