// Build Relay's offline probe artifact with the Docker daemon selected by the caller.
// Example: DOCKER_HOST=unix:///run/user/1000/docker.sock node scripts/build-sandbox-probe.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const docker = process.env.RELAY_DOCKER_BIN || 'docker';
const source = 'busybox:1.37.0@sha256:bdf57e528e45e4433820e045b29b4597825a1c9e38353532d90a01445013f82e';
const target = 'relay/sandbox-probe:1';
const dir = path.join(root, 'resources/sandbox');
fs.mkdirSync(dir, { recursive: true });
const run = (...args) => execFileSync(docker, args, { stdio: 'inherit' });
run('pull', source);
run('tag', source, target);
const tmp = path.join(dir, `sandbox-probe.${process.pid}.tar`);
try {
  run('save', '-o', tmp, target);
  fs.renameSync(tmp, path.join(dir, 'sandbox-probe.tar'));
} finally {
  fs.rmSync(tmp, { force: true });
}
console.log('Prepared resources/sandbox/sandbox-probe.tar');
