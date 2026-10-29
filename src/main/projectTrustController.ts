import { randomUUID } from 'node:crypto';
import type { MessageBoxOptions } from 'electron';
import type { Project } from '../shared/types';
import { createProjectFolderTrust, validProjectFolderTrust, type ProjectFolderTrust } from './projectTrust';

type TrustProject = Project & { folderTrust?: ProjectFolderTrust };

/** User-only desktop entry point. Deliberately absent from Relay's agent tools. */
export class ProjectTrustController {
  private pending = new Map<string, Promise<TrustProject>>();
  constructor(private host: { get(id: string): Project; changed(): void; invalidate(id: string): void; confirm(options: MessageBoxOptions): Promise<{ response: number }> }) {}

  invalidate(id: string): void { this.host.invalidate(id); }

  confirm(id: string, previousPath?: string): Promise<TrustProject> {
    const existing = this.pending.get(id);
    if (existing) return existing;
    const operation = this.ask(id, previousPath).finally(() => this.pending.delete(id));
    this.pending.set(id, operation);
    return operation;
  }

  private async ask(id: string, previousPath?: string): Promise<TrustProject> {
    const project = this.host.get(id) as TrustProject;
    if (validProjectFolderTrust(project, project.folderTrust)) return project;
    const candidate = createProjectFolderTrust(project);
    const previous = JSON.stringify([project.folderTrust, project.folderTrustRevision, project.path]);
    const { response } = await this.host.confirm({
      type: 'question', title: previousPath ? 'Trust the new location?' : 'Trust this project folder?',
      message: `Trust the folder for ${project.name}?`,
      detail: `${previousPath ? `Was: ${previousPath} ? trust ends\nNow: ` : ''}${candidate.root}${project.path !== candidate.root ? `\nSelected location: ${project.path}` : ''}\n\nAgents working on this project can read files here without asking each time, including handoffs and after restarts. Auto agents can also edit here.\n\nStandard agents still ask before edits and commands. Read-only agents stay read-only. Connectors, risky actions and access outside this folder keep their approvals.\n\nNot now saves the project without trusting its folder.`,
      buttons: ['Not now', 'Trust folder'], defaultId: 0, cancelId: 0, noLink: true,
    });
    const current = this.host.get(id) as TrustProject;
    if (response !== 1) return current;
    if (current !== project || JSON.stringify([current.folderTrust, current.folderTrustRevision, current.path]) !== previous || !validProjectFolderTrust(current, candidate)) {
      throw new Error('The project folder changed while confirmation was open. Review it again.');
    }
    this.host.invalidate(id);
    current.folderTrustRevision = candidate.generation;
    current.folderTrust = candidate;
    this.host.changed();
    return current;
  }

  async revoke(id: string): Promise<TrustProject> {
    const project = this.host.get(id) as TrustProject;
    const previous = JSON.stringify([project.folderTrust, project.folderTrustRevision, project.path]);
    const { response } = await this.host.confirm({
      type: 'warning', title: 'Stop trusting this folder?', message: `Stop trusting the folder for ${project.name}?`,
      detail: `${project.path}\n\nRunning project work will be stopped. Already-started operations may finish. Queued and resumed work will ask again before using this folder.`,
      buttons: ['Cancel', 'Revoke trust'], defaultId: 0, cancelId: 0, noLink: true,
    });
    const current = this.host.get(id) as TrustProject;
    if (response !== 1) return current;
    if (current !== project || JSON.stringify([current.folderTrust, current.folderTrustRevision, current.path]) !== previous) throw new Error('Folder trust changed. Review it again.');
    this.host.invalidate(id);
    current.folderTrustRevision = randomUUID();
    delete current.folderTrust;
    this.host.changed();
    return current;
  }
}
