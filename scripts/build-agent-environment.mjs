// Build the local development environment. Select a daemon with DOCKER_HOST.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.env.RELAY_DOCKER_BIN || 'docker', ['build', '--network=host', '-t', 'relay/agent-env:1', '-f', 'resources/sandbox/agent.Dockerfile', 'resources/sandbox'], { cwd: root, stdio: 'inherit' });
