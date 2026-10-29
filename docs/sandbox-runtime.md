# Agent sandbox runtime

This is the backend for the sandbox setup wizard (Bingo's wizard spec, rev 2). It does four things:

- checks what's installed and returns a typed checklist over IPC
- runs install actions that stream their log to the window
- saves the run, so setup resumes after a restart, a sign-out or a failure
- finishes with a probe-box test

The wizard screens (`SandboxSetup.tsx`) are built separately. Until they land, a dev-only view in **Settings › Computer** (`npm start` or `npm run dev`) drives the whole backend. Both commands enable live sandbox support by default, without flags.

**Settings › Computer › Agent sandbox › Download and install** runs the required setup steps in order. The panel shows overall progress, the current operation, and real download bytes. Installation commands with unknown durations use an indeterminate bar. Errors offer Resume setup, verified cached downloads are reused, and a required reboot or sign-out pauses setup until the user returns. Technical checks and logs are under Details and advanced setup. Optional runtimes are not installed automatically.

On Windows, Relay downloads Ubuntu 24.04.4 from Canonical's official release servers, verifies a pinned SHA-256, caches the archive in its profile, and imports it as `relay-sandbox`. It configures systemd and the Relay version marker, restarts only that distribution, then installs and starts Docker. Linux images are not bundled in the app. Both x64 and ARM64 images are pinned in `install/pins.ts`; their sources are the official release checksum files. A retry reuses an existing Relay import. An unrecognized existing distribution named `relay-sandbox` is not modified automatically. Resume returns to the earliest outstanding prerequisite.

The primary flow checks that required runtime dependencies are ready. The separate container isolation probe remains an advanced check; it is not implied by the runtime-installed message. Agent execution on Windows still needs the Windows environment integration described below.

Code lives in `src/main/sandbox/` (main process) and `src/shared/sandbox.ts` (types shared with the renderer):

| File | What it does |
| --- | --- |
| `detect/` | Read-only detection per OS |
| `install/` | One plan per step and OS, elevation, streaming execution |
| `engines.ts` | Pluggable macOS engines, and how the runtime service reaches the box engine |
| `order.ts` | Dependencies and install order |
| `state.ts` | The saved run and relaunch hooks |
| `test.ts` | The final probe-box test |
| `policy.ts` | Box security rules |
| `service.ts`, `ipc.ts` | Wiring |

Tests: `npm run test:sandbox`.

## Security model

These rules come from Chilli's runtime research (Oct 2026). `policy.ts` and the tests enforce them:

- **Only Relay's runtime service talks to the engine.** That service is `src/main/sandbox/`.
  - Agents never get a Docker client.
  - A test fails if other code in `src/` calls `docker`, `limactl`, `msb`, `wsl`, `runsc`, `pkexec`, `reg` and so on, or names the engine socket.
  - `boxEngine()` is the one place that says how Relay reaches the engine: always per call (`--host`, `--context`, `LIMA_HOME`), never `docker context use`.
- **The engine socket is never mounted into a box.** `validateBoxSpec` rejects the docker, containerd and Podman sockets, `/run` and `/var/run`, and Docker's named pipe. The final test fails if the probe box has any mount.
- **Each box has its own volumes and limits.** Every box gets its own home volume (plus an inner-Docker volume with Sysbox), its own network, and required CPU, memory and pids limits. Boxes never run privileged, and host folders can only be mounted read-only.
- **Relay owns its runtime.** Relay never uses or changes:
  - the user's default WSL distro (Relay imports `relay-sandbox`)
  - their Lima (Relay uses `LIMA_HOME=<userData>/lima` with a bundled `limactl`)
  - their Docker context
  - their rootful Docker in rootless mode
- **Docker Desktop breaks the first rule**, because other tools share its daemon. It's only used if the user explicitly chooses it (spec §13 Q6). The checklist then reports `engineExclusive: false`, and Sysbox and gVisor are `unsupported`.

## Open product decisions (switchable)

Spec §13 leaves two decisions open pending Josh. `sandboxSetPreferences` switches both, they're saved in `<userData>/sandbox/preferences.json`, and the defaults are in `DEFAULT_PREFERENCES` (`service.ts`).

| Preference | Values | Default | What changes |
| --- | --- | --- | --- |
| `linuxMode` (Q4) | `rootless`, `rootful-sysbox` | `rootless` | **Rootless:** Docker for the user only, at the socket in `$XDG_RUNTIME_DIR`. pkexec runs only for missing prerequisites (uidmap, subuid/subgid, userns sysctl, the Ubuntu 23.10+ AppArmor profile, linger). There's no docker group and no sign-out. Sysbox isn't used. gVisor is registered in `~/.config/docker/daemon.json` with `--ignore-cgroups` (experimental). **Rootful-sysbox:** the distribution's Docker Engine plus Sysbox (Debian/Ubuntu, kernel ≥ 5.12). Joining the docker group needs `consent: 'docker-group'` (screen 04c) and then a sign-out. gVisor uses `runsc install`. |
| `macEngine` (Q5) | `lima`, `microsandbox` | `lima` | **Lima:** bundled `limactl`, one `relay-sandbox` VM, Docker inside, with an optional Rosetta step. **microsandbox:** bundled `msb` microVMs, Apple silicon only. Both have the same step ids (`relay-vm`), so the UI doesn't change. |
| `engine` (Q6) | `relay`, `docker-desktop` | `relay` | Set with `sandboxChooseEngine`. Docker Desktop must be installed. The wizard shows its licence note first. |

## Checklist

`getSandboxChecklist({ startVms? })` returns a `SandboxChecklist`:

- `steps`: 11 steps in a fixed order. Each one has:
  - `id`, `label`, `status`, `version`, `details`, `required` and `installActionId`
  - `dependsOn` (the wizard's "Waits for …")
  - `needsElevation`, `restart` (`none`, `reboot` or `relogin`) and `consent`. These three are derived from the real install plan, so they can't drift.
- `installOrder`: the applicable steps in spec §13 Q8 order.
- `preferences`, `system` (CPU count, memory, free space and the space the next install needs), `docker` (facts about the daemon Relay would use, and which endpoint was asked), `dockerDesktop` (whether it's installed and running), `engineExclusive` and `rebootPending` (Windows).

| Status | Meaning |
| --- | --- |
| `ok` | Present and usable. |
| `missing` | Not installed or not enabled. The install action can add it. |
| `outdated` | Installed but older than its floor. |
| `unsupported` | This computer or engine can't have it. Shown as blocked, and installs are refused. |
| `error` | Found but not working: daemon down, permission denied, runtime not registered, or the check timed out. |
| `not-checked` | Needs Relay's Linux VM running to check (Windows: start it with `sandboxStartVm`). |
| `not-applicable` | Not used on this OS or in this mode. Never required. |

| Step | Linux | Windows | macOS |
| --- | --- | --- | --- |
| `os` | distro, kernel | build ≥ 19041 | ≥ 13 |
| `virtualization` | optional (gVisor KVM only), needs relogin | required (CIM, no admin) | required (`kern.hv_support`) |
| `docker`, `docker-daemon` | rootless: the user socket; rootful: `/var/run/docker.sock` explicitly | inside `relay-sandbox` | not applicable (inside the VM) |
| `sysbox` | rootful-sysbox only | inside `relay-sandbox` | not applicable |
| `gvisor` | optional | optional, inside `relay-sandbox` | not applicable |
| `wsl` | — | Store WSL ≥ 2.0 | — |
| `relay-vm` | — | `relay-sandbox` imported, WSL 2, `/etc/relay-sandbox-version` | Lima `relay-sandbox` or microsandbox server |
| `lima` | — | — | the bundled `limactl` (Lima mode) |
| `rosetta` | — | — | optional, arm64 + Lima |
| `docker-desktop` | optional alternative, shown only if installed | same | same |

Probes run with `execFile` (no shell), a 10 s timeout each, `LC_ALL=C` and `WSL_UTF8=1`, and never throw.

On Windows, a normal check never starts a VM. The "Starting Linux…" step (screen 01b, `sandboxStartVm`) works like this:

1. It boots `relay-sandbox` with a **90 s** budget.
2. If that times out, it runs `wsl --terminate` and retries once.
3. Once the VM is up, it holds a keepalive (`sleep infinity`) until Relay quits, so WSL doesn't stop the distro between agent runs. After that, each probe inside gets 15 s.

In a dry run, `sandboxStartVm` starts nothing. It returns `{ ok: true, dryRun: true, wouldRun }` with a normal check, so the inside steps stay `not-checked`.

The version floors (Docker 24, Sysbox 0.7.0, WSL 2.0, Windows build 19041, macOS 13, Lima 1.0, kernel 5.12 for Sysbox, free space 2 GB on Linux and 6 GB for a VM) are ⚠️ placeholders. They live in `detect/common.ts`, `engines.ts` and `install/`, and the copy interpolates them.

## Install actions

`runSandboxInstall(actionId, { consent? })` returns `{ runId, dryRun }` right away. Progress arrives on the app's existing `event` channel as `{ type: 'sandbox-install', event }`:

- `start`
- `log`, with stream `stdout`, `stderr` or `info`. A bare `\r` ends a line, so progress bars don't pile up.
- `progress` (0..1)
- `done`, with `recheck` and `restart`
- `error`, with an error code from spec §7

The error codes are: `ELEVATION_DENIED` (pkexec 126, UAC 1223 or cancelled, macOS -128), `ELEVATION_UNAVAILABLE` (no polkit agent, no pkexec), `DISK_SPACE` (checked before anything runs), `NETWORK`, `PKG_MANAGER_BUSY`, `CONFLICT` (for example an unreadable `daemon.json`), `INTERRUPTED` (cancelled), `TIMEOUT` and `UNKNOWN`.

The backend refuses a run in three cases: the step is `unsupported`, it needs consent that wasn't passed, or another install is still running. `sandboxGetCommands(actionId)` returns the exact commands for the consent card, after elevation wrapping and with the user's name filled in.

Elevation always uses the OS dialog, never a terminal:

- **Linux:** `pkexec /bin/sh -c '<script>' sh <args>`. User input is passed as `$1`, `$2` and so on. Spec §5.1 wants a polkit helper with an allow-list of verbs; that's not built yet.
- **Windows:** UAC through `Start-Process -Verb RunAs`. The elevated PowerShell gets its command as `-EncodedCommand` (base64 of UTF-16LE), so there's no script file anyone could swap and no `-ExecutionPolicy Bypass`. Relay refuses commands longer than 32,000 characters (Windows' limit is 32,767), and elevated commands are short.
  - The elevated output goes to a log in a fresh folder, `<userData>/sandbox/tmp/relay-elevated-<uuid>`.
  - Before anything is elevated, `icacls /inheritance:r` limits that folder to the current user's SID (from `whoami /user`) and SYSTEM. If that fails, nothing is elevated.
  - Relay tails the log into `log` events, then deletes the folder.
  - Exit 3010 counts as success with a restart. Steps inside `relay-sandbox` run as root in the VM and need no UAC.
- **macOS:** `osascript … with administrator privileges`, only used for Rosetta. Relay's VM needs no password.

## Dry runs and packaged builds

- **Packaged builds get no sandbox backend.** When `app.isPackaged`, `main.ts` creates no `SandboxService` and registers none of its 11 IPC channels (`sandboxRuntimeConfig` in `ipc.ts`). The bridge methods still exist in the preload, but calling them fails with "no handler". The only UI is the development-only debug panel, and unused channels that can start VMs or run elevated installs would only add attack surface. Shipping the wizard means changing that one function on purpose.
- **Development installs execute by default.** Set `RELAY_SANDBOX_INSTALL=dry-run` to preview without changes. The log shows each command and how it would be elevated. A dry run changes nothing:
  - it writes no `setup-state.json` and registers no relaunch hook
  - it doesn't start the WSL distro
  - the final test only describes its commands
- **Live mode** is the default in a development build (`RELAY_SANDBOX_INSTALL=live` also selects it explicitly). It runs commands, writes the saved run and relaunch hooks, and makes the final test create a container. Rootless Docker 29.9.2 was installed and the live probe passed on Ubuntu 26.04.1 x64 on 2026-10-24. Other install paths remain unverified; test those in a throwaway VM first. The renderer can't turn it on.

## Pinned downloads

Relay never downloads "latest". Each file has an exact version and SHA-256 in `install/pins.ts`:

- **On a Linux host,** Relay downloads the file itself over HTTPS into `<userData>/sandbox/cache`, hashing while it streams, and only moves a matching file into place. A cached file is re-hashed before reuse.
- **Root scripts** copy the verified file into a `mktemp -d` folder only root can write, and check the hash again before `apt-get install` or `tar`, so the file can't be swapped in between.
- **Inside `relay-sandbox` (Windows),** the step downloads with `curl` and runs `sha256sum -c` before installing.
- All of these run under `set -e`, so a failed download, copy or check stops the script.

| File | Version | Checksum source |
| --- | --- | --- |
| Docker static + rootless extras (x86_64, aarch64) | 29.9.2 | **Not published by Docker.** `download.docker.com` has no checksum files for the static tarballs, and the moby GitHub release has no assets. Computed by Relay from HTTPS downloads on 2026-10-24: they pin the bytes, but they aren't an official checksum. |
| Sysbox CE `.deb` (amd64, arm64) | 0.7.1 | Official: the "Checksums" section of the [v0.7.1 release notes](https://github.com/nestybox/sysbox/releases/tag/v0.7.1), which matches GitHub's asset digest. |
| gVisor release tarball (x86_64, aarch64; `runsc`, shim and helpers) | release-20261019.0 | Official: the `SHA256SUMS` asset of the [GitHub release](https://github.com/google/gvisor/releases/tag/release-20261019.0), which matches GitHub's asset digest. The `storage.googleapis.com/.../latest` path the old plans used returned 404. |

Updating a version means changing `pins.ts` (URL and hash) in a reviewed commit.

## Saved run and resume (spec §13 Q3)

`<userData>/sandbox/setup-state.json` (schema 1) is written atomically with mode 0600 after every step. It records each step's status, attempts and last error code, the queue, the chosen optional steps and the preferences in use. It never holds passwords, tokens, environment variables or stderr. A different schema or a platform mismatch (a copied profile) discards it.

- **Restart (Windows):** a step with `restart: 'reboot'` sets `awaiting-reboot`, records the boot time and registers `HKCU\…\RunOnce\RelaySandboxResume` (no admin). After a newer boot, `sandboxGetState` reports `resumed`.
- **Sign-out (Linux):** a step with `restart: 'relogin'` (docker or kvm group) sets `awaiting-relogin` and writes `~/.config/autostart/relay-sandbox-resume.desktop`. A new `XDG_SESSION_ID` or a newer boot gives `resumed`.
- **Crash or quit mid-step:** a step still marked `running` at launch becomes `failed` with `INTERRUPTED`.
- **`sandboxResume`:** re-checks first, and detection wins in both directions:
  - A step detection now sees as `ok` becomes `done`.
  - A step saved as `done` that detection sees as `missing`, `outdated`, `error` or `unsupported` goes back to `pending`. That covers a step that was undone since, or one saved by an older build's dry run.
  - Exceptions: while a restart or sign-in is pending, `done` steps are left alone (the change can't show yet), and so are steps detection reports as `not-checked`.

  It then removes the relaunch hook, sets `installing` (or `error` if something failed), and returns `next`: the failed step (screen 06c) or the next queued one.
- **`sandboxDiscardRun`** is "Start over".

## The final test (spec §8)

`sandboxRunTest` starts a busybox probe on the chosen engine with `--network=none --read-only --memory=128m --pids-limit=64`, plus `--runtime=sysbox-runc` where Sysbox is in use. It then:

1. runs `echo hello-from-relay` inside the probe
2. checks the probe is sealed off: no mounts, no socket, no `/host`, no network
3. removes it (cleanup always runs)

In a dry run it only describes the commands.

Prepare the offline test image before testing a development checkout:

```sh
RELAY_DOCKER_BIN=/home/josh/.local/share/relay/docker/bin/docker DOCKER_HOST=unix:///run/user/1000/docker.sock node scripts/build-sandbox-probe.mjs
```

Adjust the binary and socket paths for your account. The script pulls BusyBox 1.37.0 by its pinned registry digest and saves `resources/sandbox/sandbox-probe.tar` (generated, ignored by Git). This file must be prepared for each target architecture before distributing builds.

## IPC

These are added to `window.relay`. Channel names match the method names, and all input is validated in main.

| Method | Purpose |
| --- | --- |
| `getSandboxChecklist({ startVms? })` | Checklist (`startVms` = `sandboxStartVm` first) |
| `runSandboxInstall(id, { consent? })`, `cancelSandboxInstall(runId)` | Install one step, streamed as `sandbox-install` events |
| `sandboxGetCommands(id)` | Exact commands for the consent card |
| `sandboxStartVm()` | Windows "Starting Linux…" (returns `{ ok, dryRun, checklist }` or `{ ok: false, code }`; never boots in a dry run) |
| `sandboxGetState()`, `sandboxResume()`, `sandboxDiscardRun()` | Saved run |
| `sandboxChooseEngine(engine)`, `sandboxSetPreferences({ linuxMode?, macEngine? })` | Q6, Q4, Q5 |
| `sandboxRunTest()` | Final test |

Not built yet: the spec's queue-level calls (`sandboxInstall('all')`, `sandboxSkip`, `sandboxRestart`, `sandboxRepair`, `sandboxGetLog`), per-probe streaming during detection, log files under `sandbox/logs/`, and redaction. The wizard can sequence `runSandboxInstall` using `installOrder` and `dependsOn` in the meantime.

## Trying it

```bash
npm run test:sandbox   # offline: mocked output for all OSes and modes; never installs, prompts or starts anything
npm run dev            # Settings › Computer › "Agent sandbox runtime (dev preview)"
```

From the dev tools console:

```js
await relay.getSandboxChecklist()
await relay.sandboxSetPreferences({ linuxMode: 'rootful-sysbox' })
await relay.sandboxGetCommands('docker')                          // consent: 'docker-group'
relay.onEvent(e => e.type === 'sandbox-install' && console.log(e.event))
await relay.runSandboxInstall('docker', { consent: ['docker-group'] })   // live by default
await relay.sandboxGetState()                                      // saved state after a live install
```


## Per-agent development environments (Linux rootless preview)

Relay now offers `environment_status` and `environment_exec` through its authenticated MCP server to Codex and Claude agents. The model harness and its native tools still run on the host. These new tools run commands in private containers; they do not sandbox the entire agent or copy a host repository.

Build the development image once, selecting the same daemon used by Relay:

```sh
RELAY_DOCKER_BIN=/home/josh/.local/share/relay/docker/bin/docker DOCKER_HOST=unix:///run/user/1000/docker.sock node scripts/build-agent-environment.mjs
```

The Node base image is pinned by registry digest. Debian packages are resolved when building. Build-time networking uses the rootless daemon's network; runtime containers use separate internal networks with inter-container communication disabled. The build context is limited to `resources/sandbox`.

On its first `environment_exec` call, an agent automatically gets a container with Node/npm, Python/venv, Git, and ripgrep. Its `/home/agent` volume persists across commands, container stops, and Relay restarts. Calls are serialized per agent. Each container runs as the unprivileged `node` user with a read-only root, a bounded writable `/tmp`, all capabilities dropped, no privilege escalation, 1 CPU, 1 GiB memory, and 128 processes. No host mounts, engine socket, host credentials, or Internet access are provided. Containers stay available between calls; agent deletion does not delete their files.

The calling token determines ownership; tools cannot select another agent's environment. Read-only agents cannot execute, Standard agents receive approval prompts, and Auto agents execute within their own container. Unknown resources, mismatched ownership labels, and weakened container or network configuration fail closed. Missing image/daemon errors are surfaced; commands never fall back to the host. Cancellation, timeout (maximum 120 seconds), and output overflow stop the container to terminate its processes; the private home persists.

Verified locally on Ubuntu 26.04.1 x64: tool versions, nonroot execution, persistent files, separation between two agents, read-only system files, blocked outbound connections, timeout/abort shutdown, and restart with files intact. Offline tests also exercise the authenticated MCP-to-coordinator path and approval modes. Windows, macOS, rootful engines, automatic file transfer, browser tooling, and proxy-controlled Internet access are not implemented for these tools.

## Workspace file browser

An agent's **Computer** tab now opens its private `/home/agent` workspace. Opening the tab creates or resumes the environment. Users can navigate folders, refresh listings, preview UTF-8 text (up to 64 KiB), and upload/download individual files (up to 512 KiB). Native Open/Save dialogs make host file transfers explicit; there is no automatic repository synchronization. Uploads create new files and refuse to overwrite existing names. Links and special files cannot be opened, and traversal outside the workspace is rejected. Listings are capped at 500 entries.

File access runs an isolated Python helper inside the container using descriptor-relative opens and `O_NOFOLLOW` at every path component. File data goes over stdin/stdout with bounded sizes; path names never become shell commands or host filesystem paths. Downloaded content is written atomically to the user-selected destination. These are user-facing IPC operations, not agent-accessible host file tools.

`node scripts/test-environment-files.mjs` covers the helper and native dialog handlers. `node scripts/test-environment-files-ui.mjs` exercises actual React interactions in a private Electron window on the Linux Wayland desktop, using fixture data and no user profile or Docker access.
