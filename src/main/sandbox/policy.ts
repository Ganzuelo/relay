// Box security policy (from Chilli's runtime research, Oct 2026), enforced in one place so the runtime service can't
// drift from it:
// 1. Only Relay's box runtime service (this folder, in the main process) talks to the Docker or VM API. Agents get narrow
//    tools (exec, read/write file, screenshot…) that go through the service; they never get a Docker client.
// 2. The Docker socket (or containerd/Podman's) is never mounted into a box. Docker inside a box uses that box's own
//    daemon (Sysbox or a VM).
// 3. Each box gets its own named volumes and CPU, memory and process limits. No host home folders are bind-mounted;
//    repositories come in read-only, with a private clone inside the box.
// The setup checker only reads (`docker --version`, `docker info`); creating boxes must go through `dockerRunArgs`.

export type BoxRuntime = 'sysbox-runc' | 'runsc' | 'runc';
export interface BoxLimits { cpus: number; memoryMiB: number; pids: number }
export interface BoxMount { type: 'volume' | 'bind'; source: string; target: string; readOnly?: boolean }
export interface BoxSpec {
  boxId: string;
  image: string;
  runtime: BoxRuntime;
  limits: BoxLimits;
  mounts: BoxMount[];
  /** Per-box bridge network; inter-box traffic is off and egress goes through Relay's proxy (not built yet). */
  network: string;
  privileged: false;
}

// ⚠️ Placeholder defaults for the prototype; the wizard or per-agent settings should choose real values.
export const DEFAULT_BOX_LIMITS: BoxLimits = { cpus: 2, memoryMiB: 4096, pids: 2048 };
const MIN_MEMORY_MIB = 256;
const BOX_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** Engine sockets, the folders holding them, and Docker's Windows named pipe. */
const ENGINE_SOCKET = /(^|[\\/])(docker|containerd|podman|cri-dockerd)\.sock$|^\/(var\/)?run\/?$|^\/(var\/)?run\/(docker|containerd|podman)(\/|$)|docker_engine/i;

export function boxSpec(boxId: string, opts: { image: string; runtime?: BoxRuntime; limits?: Partial<BoxLimits>; repo?: string }): BoxSpec {
  const runtime = opts.runtime ?? 'sysbox-runc';
  const mounts: BoxMount[] = [{ type: 'volume', source: `box-${boxId}-home`, target: '/home/agent' }];
  // Inner Docker state gets its own volume, and only where the box has its own daemon.
  if (runtime === 'sysbox-runc') mounts.push({ type: 'volume', source: `box-${boxId}-docker`, target: '/var/lib/docker' });
  if (opts.repo) mounts.push({ type: 'bind', source: opts.repo, target: '/mnt/repo', readOnly: true });
  return { boxId, image: opts.image, runtime, limits: { ...DEFAULT_BOX_LIMITS, ...opts.limits }, mounts, network: `box-${boxId}-net`, privileged: false };
}

/** Everything wrong with a spec; empty when it follows the policy. */
export function validateBoxSpec(spec: BoxSpec, home?: string): string[] {
  const problems: string[] = [];
  if (!BOX_ID.test(spec.boxId)) problems.push(`Box id "${spec.boxId}" must be lowercase letters, digits and dashes.`);
  if ((spec as { privileged: boolean }).privileged) problems.push('Boxes never run privileged.');
  const { cpus, memoryMiB, pids } = spec.limits ?? {};
  if (!(Number.isFinite(cpus) && cpus > 0)) problems.push('A CPU limit is required.');
  if (!(Number.isFinite(memoryMiB) && memoryMiB >= MIN_MEMORY_MIB)) problems.push(`A memory limit of at least ${MIN_MEMORY_MIB} MiB is required.`);
  if (!(Number.isInteger(pids) && pids > 0)) problems.push('A process (pids) limit is required.');
  if (spec.network !== `box-${spec.boxId}-net`) problems.push('Each box uses its own network.');
  const homeVolume = spec.mounts.some(m => m.type === 'volume' && m.target === '/home/agent' && m.source === `box-${spec.boxId}-home`);
  if (!homeVolume) problems.push('Each box needs its own home volume.');
  for (const m of spec.mounts) {
    if (ENGINE_SOCKET.test(m.source) || ENGINE_SOCKET.test(m.target)) problems.push(`The container engine socket is never mounted into a box (${m.source}).`);
    else if (m.type === 'volume' && !m.source.startsWith(`box-${spec.boxId}-`)) problems.push(`Volume ${m.source} isn't this box's own volume.`);
    else if (m.type === 'bind' && !m.readOnly) problems.push(`Host folder ${m.source} can only be mounted read-only.`);
    else if (m.type === 'bind' && (m.source === '/' || (home && trimSlash(m.source) === trimSlash(home)))) problems.push(`Host folder ${m.source} is too broad to mount.`);
  }
  if (spec.runtime !== 'sysbox-runc' && spec.mounts.some(m => m.target === '/var/lib/docker')) problems.push('Docker inside a box needs Sysbox (or a VM).');
  return problems;
}
const trimSlash = (p: string) => p.replace(/[\\/]+$/, '');

/** `docker run` arguments for a box. Throws when the spec breaks the policy. */
export function dockerRunArgs(spec: BoxSpec, home?: string): string[] {
  const problems = validateBoxSpec(spec, home);
  if (problems.length) throw new Error(problems.join(' '));
  return [
    'run', '--detach', '--name', `box-${spec.boxId}`, '--hostname', `box-${spec.boxId}`,
    '--runtime', spec.runtime, '--network', spec.network,
    '--cpus', String(spec.limits.cpus), '--memory', `${spec.limits.memoryMiB}m`, '--pids-limit', String(spec.limits.pids),
    ...spec.mounts.flatMap(m => ['--mount', `type=${m.type},src=${m.source},dst=${m.target}${m.readOnly ? ',readonly' : ''}`]),
    spec.image,
  ];
}
