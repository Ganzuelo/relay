// Per-agent development workspaces. The model harness stays on the host; only these commands enter a box.
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import type { BoxEngine } from './engines';
import { boxSpec, dockerRunArgs } from './policy';
import { ENVIRONMENT_FILES_PY } from './environmentFiles';
import { ENVIRONMENT_FILE_LIMIT, type EnvironmentFileRequest } from '../../shared/environmentFiles';

export const AGENT_IMAGE = 'relay/agent-env:1';
export const ENVIRONMENT_INSTRUCTIONS = `You have a persistent private development environment in Relay. Use environment_exec for experiments, code and tests that belong inside that environment; Relay creates or resumes it automatically. It includes Node, npm, Python, Git and ripgrep. Your working folder inside it is /home/agent. Files there persist between calls and app restarts. It has no network access, host folders, credentials or Docker socket. Host paths and files are not available there; do not claim changes made there changed the user's repository. Use environment_status to check availability. Your model runtime and its native tools still run on the host with their existing permissions. Do not use host shell commands to access Docker. Ask before moving files between the host and the environment.`;
export interface EnvironmentResult { stdout: string; stderr: string; exitCode: number }
export interface EnvironmentStatus { name: string; state: string; image: string; workspace: string; network: 'none'; persistent: true }
type Runner = (engine: BoxEngine, args: string[], signal?: AbortSignal, timeoutMs?: number, input?: string) => Promise<EnvironmentResult>;

export const environmentId = (agentId: string) => `agent-${createHash('sha256').update(agentId).digest('hex').slice(0, 32)}`;

/** Bounded output and process lifetime; never invoke a host shell. */
const run: Runner = (engine, args, signal, timeoutMs = 30_000, input) => new Promise((resolve, reject) => {
  const [cmd, ...prefix] = engine.argv;
  const child = execFile(cmd, [...prefix, ...args], { env: { ...process.env, ...engine.env }, signal, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
    if (signal?.aborted) return reject(new Error('Environment command cancelled.'));
    if (error && (error.killed || typeof error.code !== 'number')) return reject(new Error(error.killed ? 'Environment command timed out or exceeded its output limit.' : error.message));
    resolve({ stdout, stderr, exitCode: error ? Number(error.code) : 0 });
  });
  child.stdin?.on('error', () => {});
  child.stdin?.end(input);
});

export class AgentEnvironments {
  private pending = new Map<string, Promise<unknown>>();
  constructor(private engine: () => Promise<BoxEngine>, private execute: Runner = run) {}

  private async checked(engine: BoxEngine, args: string[], signal?: AbortSignal) {
    const r = await this.execute(engine, args, signal);
    if (r.exitCode !== 0) throw new Error(r.stderr.trim() || `Environment operation failed (${r.exitCode}).`);
    return r;
  }

  private serial<T>(id: string, job: () => Promise<T>): Promise<T> {
    const before = this.pending.get(id) ?? Promise.resolve();
    const next = before.catch(() => {}).then(job);
    this.pending.set(id, next);
    void next.finally(() => { if (this.pending.get(id) === next) this.pending.delete(id); }).catch(() => {});
    return next;
  }

  async status(agentId: string): Promise<EnvironmentStatus> {
    const engine = await this.engine();
    const name = `box-${environmentId(agentId)}`;
    const result = await this.execute(engine, ['container', 'inspect', name]);
    if (result.exitCode !== 0) {
      if (!/No such (object|container)/i.test(result.stderr)) throw new Error(result.stderr || 'Cannot inspect environment.');
      return { name, state: 'not-created', image: AGENT_IMAGE, workspace: '/home/agent', network: 'none', persistent: true };
    }
    const [info] = JSON.parse(result.stdout);
    this.owned(info, agentId);
    return { name, state: info.State.Status, image: info.Config.Image, workspace: '/home/agent', network: 'none', persistent: true };
  }

  private owned(info: any, agentId: string) {
    const id = environmentId(agentId);
    if (info?.Config?.Labels?.['relay.agent'] !== id || info?.Config?.Labels?.['relay.environment'] !== '1') throw new Error('Environment ownership check failed.');
    const h = info.HostConfig;
    if (info.Config.Image !== AGENT_IMAGE || info.Config.User !== 'node' || !h.ReadonlyRootfs || h.Privileged || h.NetworkMode !== `box-${id}-net` || !h.CapDrop?.includes('ALL') || !h.SecurityOpt?.includes('no-new-privileges') || h.Memory !== 1024 * 1024 * 1024 || h.PidsLimit !== 128 || h.NanoCpus !== 1_000_000_000 || info.Mounts?.length !== 1 || info.Mounts.some((m: any) => m.Type !== 'volume' || m.Name !== `box-${id}-home` || m.Destination !== '/home/agent')) throw new Error('Environment isolation configuration does not match Relay policy.');
  }

  private async ensure(engine: BoxEngine, agentId: string, signal?: AbortSignal) {
    const id = environmentId(agentId), name = `box-${id}`, network = `box-${id}-net`;
    let found = await this.execute(engine, ['container', 'inspect', name], signal);
    if (found.exitCode !== 0) {
      if (!/No such (object|container)/i.test(found.stderr)) throw new Error(found.stderr || 'Cannot inspect environment.');
      const image = await this.execute(engine, ['image', 'inspect', AGENT_IMAGE], signal);
      if (image.exitCode !== 0) throw new Error('Agent image is missing. Build it with node scripts/build-agent-environment.mjs using Relay’s Docker daemon.');
      const net = await this.execute(engine, ['network', 'inspect', network], signal);
      if (net.exitCode !== 0) {
        if (!/No such (object|network)|network .* not found/i.test(net.stderr)) throw new Error(net.stderr || 'Cannot inspect environment network.');
        await this.checked(engine, ['network', 'create', '--internal', '--label', `relay.agent=${id}`, '--opt', 'com.docker.network.bridge.enable_icc=false', network], signal);
      } else {
        const [n] = JSON.parse(net.stdout);
        if (!n.Internal || n.Labels?.['relay.agent'] !== id || n.Options?.['com.docker.network.bridge.enable_icc'] !== 'false') throw new Error('Environment network ownership or isolation check failed.');
      }
      const volume = `box-${id}-home`;
      const v = await this.execute(engine, ['volume', 'inspect', volume], signal);
      if (v.exitCode === 0) {
        if (JSON.parse(v.stdout)[0]?.Labels?.['relay.agent'] !== id) throw new Error('Environment volume ownership check failed.');
      } else {
        if (!/No such (object|volume)/i.test(v.stderr)) throw new Error(v.stderr || 'Cannot inspect environment volume.');
        await this.checked(engine, ['volume', 'create', '--label', `relay.agent=${id}`, volume], signal);
      }
      const args = dockerRunArgs(boxSpec(id, { image: AGENT_IMAGE, runtime: 'runc', limits: { cpus: 1, memoryMiB: 1024, pids: 128 } }));
      await this.checked(engine, [...args.slice(0, -1), '--label', `relay.agent=${id}`, '--label', 'relay.environment=1', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--tmpfs', '/tmp:rw,nosuid,nodev,size=128m', '--user', 'node', '--workdir', '/home/agent', AGENT_IMAGE], signal);
      found = await this.checked(engine, ['container', 'inspect', name], signal);
    }
    const [info] = JSON.parse(found.stdout);
    this.owned(info, agentId);
    // Networks can be changed while the container is stopped. Recheck before every command.
    const n = JSON.parse((await this.checked(engine, ['network', 'inspect', network], signal)).stdout)[0];
    if (!n.Internal || n.Labels?.['relay.agent'] !== id || n.Options?.['com.docker.network.bridge.enable_icc'] !== 'false' || Object.keys(info.NetworkSettings.Networks).some(x => x !== network)) throw new Error('Environment network isolation check failed.');
    if (!info.State.Running) await this.checked(engine, ['start', name], signal);
    return name;
  }

  /** User-driven browser access. Paths are interpreted only inside the container. */
  files(agentId: string, request: EnvironmentFileRequest): Promise<any> {
    if (!request || !['list', 'preview', 'download', 'upload'].includes(request.action) || typeof request.path !== 'string' || request.path.length > 4096 || request.path.includes('\0') || (request.path && request.path.split('/').some(p => !p || p === '.' || p === '..'))) return Promise.reject(new Error('Invalid workspace path.'));
    if (request.action === 'upload' && (typeof request.data !== 'string' || request.data.length > Math.ceil(ENVIRONMENT_FILE_LIMIT / 3) * 4)) return Promise.reject(new Error('File transfers are limited to 512 KiB.'));
    return this.serial(agentId, async () => {
      const engine = await this.engine();
      const name = await this.ensure(engine, agentId);
      const r = await this.execute(engine, ['exec', '-i', '--user', 'node', '--workdir', '/home/agent', name, '/usr/bin/python3', '-I', '-c', ENVIRONMENT_FILES_PY], undefined, 30_000, JSON.stringify(request));
      if (r.exitCode !== 0) throw new Error(r.stderr.trim().split('\n').at(-1) || 'File operation failed.');
      return JSON.parse(r.stdout);
    });
  }

  exec(agentId: string, command: string, timeoutMs = 30_000, signal?: AbortSignal): Promise<EnvironmentResult> {
    if (!command.trim() || command.length > 32_000 || !Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120_000) return Promise.reject(new Error('Supply a command up to 32000 characters and timeoutMs between 100 and 120000.'));
    return this.serial(agentId, async () => {
      signal?.throwIfAborted();
      const engine = await this.engine();
      const name = await this.ensure(engine, agentId, signal);
      try {
        return await this.execute(engine, ['exec', '--user', 'node', '--workdir', '/home/agent', name, '/bin/sh', '-c', command], signal, timeoutMs);
      } catch (e) {
        // Killing docker exec alone leaves the process inside the container alive. Stop the box to terminate it.
        await this.execute(engine, ['stop', '--time', '1', name]).catch(() => {});
        throw e;
      }
    });
  }
}
