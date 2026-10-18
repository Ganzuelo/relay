# Agent sandbox runtime checker

The backend for the setup wizard that gets a computer ready for per-agent sandbox "boxes". It checks what's installed, returns a typed checklist over IPC and runs install actions that stream their log to the window. The wizard screens are designed separately; until they land, a dev-only view in **Settings › Computer** (`npm run dev` only) shows the checklist and runs the actions.

Code: `src/main/sandbox/` (main process) and `src/shared/sandbox.ts` (types shared with the renderer). Tests: `npm run test:sandbox`.

## Security model

These rules come from Chilli's runtime research (Oct 2026), and `src/main/sandbox/policy.ts` enforces them:

- **Only Relay's box runtime service talks to the Docker or VM API.** That service is `src/main/sandbox/` in the main process. Agents never get a Docker client; they get narrow tools that go through the service. A test fails if code elsewhere in `src/` calls `docker`, `limactl`, `wsl`, `runsc`, `pkexec` and so on, or names the engine socket.
- **The Docker socket is never mounted into a box.** `validateBoxSpec` rejects the docker, containerd and Podman sockets, `/run` and `/var/run`, and Docker's Windows named pipe. Docker inside a box uses that box's own daemon (Sysbox or a VM).
- **Each box has its own volumes and limits.** Every box gets `box-<id>-home` (and `box-<id>-docker` with Sysbox), its own network, and required CPU, memory and pids limits. Boxes never run privileged. Host folders can only be mounted read-only, and never `/` or the home folder. `dockerRunArgs` is the only way to build a `docker run` for a box, and it throws if the spec breaks a rule.

The checker itself only reads. It runs `docker --version`, `docker info` and the like, and never creates containers, starts services or asks for elevation.

## Checklist

`getSandboxChecklist({ startVms? })` returns a `SandboxChecklist` with:

- `platform`, `arch` and `ready` (every required step is `ok` or `not-applicable`)
- `steps`: eight steps in a fixed order, each with an `id`, `label`, `status`, `version`, `details`, `required` and `installActionId`
- `docker`: raw Docker facts (CLI and server versions, whether the daemon answered, rootless mode, registered runtimes)

| Status | Meaning |
| --- | --- |
| `ok` | Present and usable. |
| `missing` | Not installed or not enabled. The install action can add it. |
| `outdated` | Installed but older than the floor in `detect.ts`. |
| `unsupported` | This computer can't have it (hardware, OS version or architecture). |
| `error` | Found but not working: daemon down, permission denied, runtime not registered, check timed out, or (Windows) not checked because WSL is stopped. |
| `not-applicable` | Not used on this OS. Never required. |

| Step | Linux | Windows | macOS |
| --- | --- | --- | --- |
| `os` | required: distro and kernel; x64/arm64 | required: build ≥ 19041 | required: macOS ≥ 13 |
| `virtualization` | optional: `/dev/kvm` (exists, accessible), else cpuinfo `vmx`/`svm` | required: `HypervisorPresent`, `VirtualizationFirmwareEnabled`, `VMMonitorModeExtensions` (CIM, no admin) | required: `kern.hv_support`; notes nested virtualization on M3+ with macOS 15+ |
| `docker` | required: `docker --version` (Podman's shim is `unsupported`) | required: inside the default WSL 2 distro | required: host CLI |
| `docker-daemon` | required: `docker info` (version, rootless, runtimes) | required: inside WSL | required: host CLI (Lima's Docker via a context) |
| `sysbox` | optional: `sysbox-runc --version`, registered as a Docker runtime, rootful Docker, ≥ 0.7.0 | optional: inside WSL | not applicable (Linux-only; would run inside Lima) |
| `gvisor` | optional: `runsc --version`, registered as `runsc` | optional: inside WSL | not applicable |
| `wsl` | not applicable | required: `wsl --version` (Store vs. inbox), `wsl --list --verbose` (default distro, WSL 1 vs 2) | not applicable |
| `lima` | not applicable | not applicable | required: `limactl --version`, ≥ 1.0 |

Probes run in parallel with `execFile` (no shell), a 6 s timeout (8 s for `docker info`, 15 s inside WSL), and `LC_ALL=C` and `WSL_UTF8=1`. A missing binary maps to `missing` and a timeout to `error`; nothing throws. `wsl.exe`'s UTF-16LE output is decoded. Listing WSL distros doesn't start WSL, and Relay only checks inside the distro when it's already running, unless the caller passes `startVms: true` (the "Check inside WSL" button).

The version floors are prototype placeholders (⚠️ confirm before shipping): Docker 24.0, Sysbox 0.7.0 (runc CVE fixes), Lima 1.0, WSL 2.0.

## Install actions

`runSandboxInstall(actionId)` returns `{ runId, dryRun }` right away. Progress arrives on the app's existing `event` channel as `{ type: 'sandbox-install', event }`, where `event.kind` is `start`, `log` (`stdout`, `stderr` or `info`), `progress` (0..1), `done` (with `recheck`) or `error`. `cancelSandboxInstall(runId)` stops the run. Only one install runs at a time, because each one may prompt.

Each step has one plan per OS in `install.ts`. A plan is a list of commands (`argv`, plus `elevate`) and manual steps (things only the user can do, like firmware settings or a restart). Elevation always uses the OS dialog, never a terminal:

- **Linux:** `pkexec /bin/sh -c '<script>' sh <args>`. User input such as the login name is passed as `$1` and is never spliced into the script. Exit 126 means the user dismissed the prompt; exit 127 means there's no polkit agent.
- **Windows:** UAC through `Start-Process -Verb RunAs` (ShellExecute "runas"). An elevated process can't share Relay's pipes, so Relay writes a temporary `.ps1` that sends its output to a log file, tails that file into `log` events, and deletes both afterwards. Installing into WSL uses `wsl --user root` and needs no UAC.
- **macOS:** `osascript -e 'do shell script "…" with administrator privileges'`. Its output arrives only when the command finishes. No current macOS plan needs it, because Homebrew installs run as the user.

**Everything is a dry run by default**: the log shows what would run and how it would be elevated. Starting Relay with `RELAY_SANDBOX_INSTALL=live` runs the commands for real. ⚠️ None of the plans has been run end to end yet, so only use live mode in a throwaway VM. The renderer can't turn live mode on.

## Trying it

```bash
npm run test:sandbox          # offline: mocked output for all three OSes; never installs or prompts
npm run dev                   # Settings › Computer › "Agent sandbox runtime (dev preview)"
```

From the dev tools console of a running Relay window:

```js
await relay.getSandboxChecklist()
relay.onEvent(e => e.type === 'sandbox-install' && console.log(e.event))
await relay.runSandboxInstall('gvisor')   // dry run
```
