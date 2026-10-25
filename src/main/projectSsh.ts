import type { McpConnectionInput, ProjectInput } from '../shared/types';
import type { ProjectService } from './projects';
import type { ConnectionService } from './connections';

/** One user action owns both records. Saving never contacts the server. */
export async function createSshProject(projects: ProjectService, connections: ConnectionService, input: ProjectInput, server: NonNullable<McpConnectionInput['ssh']>) {
  const connection = await connections.save({ name: input.name, transport: 'ssh', ssh: server, enabled: true });
  try { return await projects.save({ ...input, location: { type: 'ssh', connectionId: connection.id } }); }
  catch (error) { await connections.remove(connection.id); throw error; }
}

export async function removeProjectWithConnection(projects: ProjectService, connections: ConnectionService, id: string) {
  projects.assertRemovable(id);
  const project = projects.get(id);
  if (project.location?.type === 'ssh') await connections.remove(project.location.connectionId);
  projects.remove(id);
}
