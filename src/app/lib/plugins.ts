// Which MCP connections are plugins. A remote (SSH) project owns a backing connection that exists only so
// agents can run commands in that project's folder; it is project infrastructure, managed from the project,
// and is removed with it (createSshProject/removeProjectWithConnection in the main process). The old
// Extensions list hid exactly those connections (McpCards in the old renderer); every other connection,
// including a standalone SSH one no project references, is a plugin.
import type { McpConnection, Project } from '../../shared/types';

/** Ids of connections a project uses as its remote location, if any. */
export const projectConnectionIds = (projects: Pick<Project, 'location'>[]): Set<string> =>
  new Set(projects.flatMap(p => (p.location ? [p.location.connectionId] : [])));

/** The connections the Plugins feature and an agent's plugin list may show, in saved order. */
export const pluginConnections = (connections: McpConnection[], projects: Pick<Project, 'location'>[]): McpConnection[] => {
  const owned = projectConnectionIds(projects);
  return connections.filter(c => !owned.has(c.id));
};
