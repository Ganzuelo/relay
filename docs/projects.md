# Projects

Projects associate a folder (on this computer or a remote server) and instructions with work. Agents retain their own identity and default folder. Checked against the code on 2026-10-27.

## Creating a project

**New project** (the + in the sidebar's Projects header) opens Create project. The location menu offers:

- **This computer:** pick a local folder.
- **Remote devices:** a saved SSH connection, or **Add remote** to save a new one. See [Remote project locations](#remote-project-locations).
- **GitHub:** repositories the signed-in GitHub CLI (`gh`) account can see, most recently updated first, with a search box. Without a `gh` sign-in the menu says so. Picking one asks for a **Destination**. **Clone and create** clones into a new folder named after the repository there (hooks off, no terminal prompts, 10-minute limit, never over an existing folder) and then adds it like any local folder.

The dialog also takes the name, icon and color, an optional repository link, and instructions. Names are 1–40 characters without `@` or line breaks, and can't match an agent's or another project's name (ignoring case).

## Sidebar

The **Projects** section sits below the agents. Each row has a square tile (the project's icon in its color), the name and a subtitle that summarises live tasks ("No active tasks" when nothing is running, "Folder not found" in the error color when the folder is missing). The tile's dot is green while an agent works on a project task and amber when one needs approval. Rows with live tasks expand to list them; clicking a task opens that agent's chat.

Pinned projects come first, then the rest by the latest activity of agents on their tasks. The right-click menu (or Shift+F10) has Pin/Unpin, Rename, Change icon…, Start task (starts a task for the primary agent; needs a trusted local folder and an agent), Open folder and Remove project…. Removing a project never touches the folder or Git. Code: `src/renderer/components/Projects.tsx`, `src/shared/projectActivity.ts`.

## Project page

The header shows the tile (click to change icon and color), the name and the folder path, with a server icon for remote projects. Its actions are **Open folder** for a local project, the connection status for a remote project, or **Locate folder…** and **Remove** when the folder is missing. **Project settings** (the gear, always last) replaces the page body with settings; the header stays. A trusted local project shows no trust warning. An untrusted, out-of-date, or missing folder shows one callout, and the gear is marked when it needs attention.

Settings is one column of the same cards used in Settings: **General**, **Instructions**, **Folder access** (local), **Coding tasks** (local), **Agent access** (remote), **Sites**, and **Remove**. Name, folder, and SSH details save together; instructions save on their own; site links save on their own. Icon, trust, worktree isolation, and agent access apply immediately. Leaving settings with unsaved edits asks before discarding them. The repository shown on the project is the folder's Git remote, or a link saved earlier. Project settings does not edit a repository URL.

Below the header, the overview keeps the project's [modules](#modules) and **Agent sessions**.

## Modules

The project page is made of modules the user adds: **Repository**, **Docs**, **Tickets** and **Deployments**. `Project.modules` lists them in page order, each kind once (`src/shared/projectModules.ts`). A project with no modules shows a row of choices; otherwise **Add module** sits under the last one. Each module's header has a ⋯ menu with its settings, **Move up**/**Move down** and **Remove**.

- **Data stays where it was.** Modules only decide what the page shows and hold their own settings. The repository link, deployment links and connections, and tickets keep their own storage, so removing a module hides it and adding it back restores everything.
- **Older projects** (no `modules` field) show all four, as the page did before. The field is written the first time the user changes the list, and other edits leave it unset.
- **New projects** start with Repository when the folder is a Git repository or a repository link was given, and with nothing otherwise. The Repository module reads that folder; Project settings does not ask for a repository URL.

### Repository

A read-only Git view (`ProjectGitSection` in `ProjectPanels.tsx`); Relay never checks out, commits or pushes from it.

- A link to the repository (from the saved link, else the folder's `origin`).
- One branch at a time: the checked-out branch by default, with Current/Base badges, ahead/behind counts against the base, the last commit, and **Clean** or an uncommitted-changes badge. The badge opens a read-only list of changed files grouped by kind (capped at 1,000).
- The branch picker views another branch: other branches first, then agent task branches (`relay/task/*`). For another branch it lists commits not yet on the base; **Back to** returns to the checked-out branch.
- Refreshed on open, window focus and the refresh button. Remote projects are read over SSH.

### Docs

Lists Markdown from the usual folders (the root, docs, doc, documentation, research, notes, design, .github), or from the folders chosen with **Choose folders…**, which offers every folder in the project that holds Markdown. `.` is the root's own files; other folders are searched three levels deep, skipping `node_modules`. Docs are titled by their first `# ` heading, newest first, with eight shown until **Show all**. Folders are project-relative and validated, and a folder that resolves outside the project (a link) is skipped. A remote project uses the same rules over one SSH command. Opening a remote doc copies it to a local temp file; the server path is never passed to the opener.

### Tickets

The project's tickets (see [tickets.md](tickets.md)). Giving an open ticket to an agent queues a message to that agent with the title, notes, project folder and ticket, behind anything it's already doing; the send button on a row sends it again. When it's delivered, a Backlog or Todo ticket moves to In Progress. Rows show what the assignee is doing about it: queued (or queued and paused), working, or needs you.

The module can be made **private** from its menu: only the user sees the board. Agents can't list, add or change its tickets, it's left out of the managing agent's overview, and tickets on it can't be assigned or sent to agents. A ticket filed into a project without the module (by an agent, quick capture or the Tickets page) adds the module so the ticket shows.

### Deployments

Reads recent activity once when it opens and on Refresh. Each deployment shows its state, environment, branch, short commit and commit message; when the project has a Repository module on GitHub, GitLab, Bitbucket or Azure, the commit links to that commit's page. See [Repository and deployment connections](#repository-and-deployment-connections).

## Repository and deployment connections

Create Project and Edit Project accept an optional repository link independently of the folder and clone workflow. Relay detects a provider from the URL, allows a manual provider override for self-hosted services, and shows a local provider icon with the repository name. Unknown hosts use a generic icon. Cursor Codebase URL display is based on the supplied `/codebase/owner/repo` pattern; clone/authentication support is not inferred.

Older projects with no saved repository metadata continue to use their folder's Git origin. Explicitly clearing the repository link suppresses that fallback. Saving a repository link never changes Git remotes or clones code. Create project leaves repository metadata unset so the project follows its folder origin. Project settings does not edit a repository URL, so saving other settings never pins that origin. Suggestions never overwrite edits or read remote SSH paths through the local filesystem.

A project can save multiple independent deployment links, each with its provider, label, optional environment and optional dashboard URL. Saved links work without provider authentication. Vercel and GitHub Pages status connections use separate token credentials kept in Relay's encrypted key store, rather than project metadata. Status is read once when the Deployments module opens and again on Refresh, never polled; it describes the provider's deployment or publishing state, not live-site uptime. Failed refreshes show an explicit connection error and retain a clearly stale last successful result when available.

Status connections use personal access tokens (Bearer authorization), not OAuth:

- **Vercel:** a Vercel access token, plus a team ID for team projects. Tokens can grant broader access than Relay needs, so use a dedicated token scoped to the right team, with an expiry. Relay reads up to the 10 latest deployments (state, URL, time, target environment, and branch/commit when the Git integration supplies them).
- **GitHub Pages:** a fine-grained token with repository access and **Pages: read** (classic tokens need the broader `repo` scope). Relay reads the site status and source branch only, not build or workflow history. Organization SSO or policies can block access.
- **Cursor Codebase:** links only. Relay displays `cursor.com/codebase/owner/repo` URLs but doesn't infer clone, sign-in or status support.

When setting up a connection, a token can list your Vercel projects or GitHub repositories (20 per page) to pick from; the token is saved only when you save the connection. A listed GitHub repository may not have Pages enabled. All provider calls are GET requests to fixed `api.vercel.com`/`api.github.com` origins with redirects refused and a 15-second timeout. Relay never creates, publishes or changes deployments.

Developer details are in [the integration contract](project-hub-contract.md). Automated provider checks use injected responses; authenticated account compatibility and OS-keychain behavior still require a live account check.

Recovery: edit or remove a saved link without changing the hosted site; disconnect a status connection to remove its Relay token. Replace an expired/rejected token through the connection editor. No deployment is published, retried, rolled back or deleted by this feature. Repository folders, Git remotes and hosted resources remain outside these metadata operations.

## Remote project locations

A remote project uses a saved SSH connection (host, optional username/port/local identity-file path) and an absolute remote folder, which can be picked with **Browse…** on the server. The first connection to a server asks you to confirm its host key. The project page shows its remote location, its connection status, and per-agent access controls. Assigned agents use SSH commands with that folder as their default working directory, subject to approval on every command.

Remote paths are never passed to local folder openers, local Git/doc readers, or local worktree preparation. Git status and docs are read over SSH. In the new renderer, **New task** on a remote project starts a remote project task: the task is scheduled on the project (`projectId` only, no folder trust, no worktree, no checkpoints), the agent must be granted the project's SSH connection (the form asks explicitly before granting), and it works through `ssh_exec` with approval on every command. One agent writes to a remote project at a time (the writer lease keys on server + folder); area claims, worktree delegation and read-only agents are refused for remote tasks. General file browsing beyond the folder picker remains future work. Removing the project also removes its SSH connection and agent assignments. See [SSH connection details](mcp-connections.md#ssh-servers).

## Editing projects

Open a project and select **Project settings**. **General** changes the name and local or remote folder; a remote project can also **Test connection** there. **Sites** changes deployment links. Local folders support a directory picker. Location changes are blocked while affected agents are working. Existing workspace records and files are preserved; new local tasks use the new location, and SSH commands default to the updated remote folder. No files are moved. Saving a different local folder asks whether to trust the new location; **Not now** keeps the new folder and leaves it untrusted.

## Execution and workspaces

Project execution is enabled for trusted local projects: **Start task** starts a fresh task for the primary agent, ticket tasks for a trusted local project bind to it on delivery, and both run through the lease and boundary checks below. A ticket for an untrusted or remote project still runs as ordinary work, with the folder named in its brief. Remote projects run through their own branch of the same path: `startProjectTask`, `setTaskProject` and run start accept them with `projectId` only (folder trust and worktrees refuse them), the SSH grant is checked fail-closed at bind and at run start, and the writer lease uses the server + folder identity. Verification for the remote branch: `npm run test:project-execution` (remote task binding, grant revocation, lease waiting) and `npm run test:remote-ui` (Plugins exclusion, explicit grant, task binding in the new renderer). The sidebar's live dots and task rows are derived from `TaskSession.projectId` and agent status. Any task with a Git worktree branch counts as "ready to review" once its agent stops, and running a project task calls `ProjectService.touch`. Agents can still reach a project folder through `use_folder`, without these guarantees. Verification: `npm run test:project-execution` (real Git, stubbed runtimes; live Claude Code/Codex boundary runs remain unverified).

What's built:

- Persisted project metadata and task-bound workspace descriptors, with migration for older profiles.
- Case-insensitive agent/project name collision checks and canonical folder validation.
- Task configuration fingerprints include attached project instructions, policy and execution path.
- `ProjectService` prepares a separate branch and worktree for a Git writing task, reuses a verified recorded workspace, and records the base commit and whether the source checkout has uncommitted content.
- Original dirty/untracked files are preserved. Workspace preparation disables checkout hooks and never commits, stashes, resets, merges or deletes source work.
- Non-Git writing assignments require serialized mode. Read-only assignments do not create branches/worktrees.
- Canonical repository identity is shared across its worktrees and subfolder projects. Concurrent preparation of the same task is deduplicated. Invalid paths, branch changes, unrecorded leftover worktrees, unborn repositories and missing committed subfolders fail closed.

The service prepares workspaces only. Writer scheduling lives in the coordinator: atomic area claims per repository (`src/main/projectLeases.ts`, persisted in state, renewed while their runs are live). A worktree task claims project-relative areas (its declared claims, else path-like areas from its ticket/contract interfaces, else the whole project); disjoint claims run in parallel, an overlapping claim waits with a chat note, shared-folder tasks always claim the whole project, and readers never wait. Agents can change their claim mid-run with the `claim_areas` tool, which fails without changing anything when another live task overlaps. Startup drops every persisted claim (no run survives a restart) and keeps worktrees for recovery. Before delivery the coordinator verifies the task's boundary itself (trusted folder, worktree inside Relay's store, writable folders inside the boundary); vendor runtimes are not OS-sandboxed by this check, which is why unclaimed writers serialize. Merges stay user-only from Review (the user is the integration owner), and conflicts keep the worktree. This is not an OS write sandbox.

Next stages:

1. Writer leases, stop/restart reconciliation and adapter boundary verification. **Done** (`npm run test:project-execution`): leases serialize writers per repository, startup reconciles orphaned leases, and the coordinator verifies the execution boundary before delivery; cwd alone is still not treated as isolation.
2. Structured project/task delegation, live activity and atomic area claims. **Done**: an agent on a project task can `delegate_task` to split off a structured subtask (deliverable, scope, interfaces, acceptance, claimed areas) for another agent. The delegator keeps its own task and worktree; the recipient gets a parallel subtask in the same project with its own worktree and claims, a contract linked to the delegating task (`fromSessionId`, shown by `list_work`), and supervision through `report_work`/`review_work`. Folder access is not inherited by subtasks. There is no user-facing delegate dialog yet; users delegate through tickets and Start task.
3. Grouped agent/project `@` mentions and instruction-file policy enforcement. **Done**: one composer menu lists Agents and Projects (project and agent names share one namespace), picking a project inserts `@Name`, and sending binds the task to that project first (see [agent-mentions.md](agent-mentions.md)). The instructions setting (Allow / Ask first / Never for editing AGENTS.md and CLAUDE.md) is enforced in both runtimes: `src/main/coordinator.ts` resolves the governing project's policy per target, `src/main/risk.ts` decides per call, Claude's `canUseTool` denies or prompts accordingly, Codex declines or prompts on its approval requests, and the policy is stated in the agent's project instructions. Shell writes to instruction files are covered by pattern; a determined agent can still hide a command, as with the rest of risk.ts.
4. One integration owner per repository, reviewed merges, conflicts and retained-workspace recovery.

Project memory and connectors are deferred. Claims will describe logical work ownership; they will not be advertised as filesystem write locks.

## Verification

- `npm run test:projects`: disposable real Git repositories/worktrees, preservation of dirty/untracked files, checkout-hook suppression, concurrent setup, junction aliases, subfolders, branch/path validation, non-Git assignment, reuse after service restart, task configuration and persistence, module validation and defaults, docs folders and path guards. It does not invoke a vendor model or prove a runtime sandbox.
- `npm run test:agents`: private ticket boards and ticket permissions through the real MCP tools.
- `npm run test:project-execution`: writer claims (atomic overlap, parallel disjoint worktrees, waiting), Start task and composer binding, ticket claims, boundary rejection and restart reconciliation. `npm run test:project-mentions`: shared `@project` parsing/ranking; the composer menu and bind-on-send are covered in `test:worktree` (hidden Electron ChatView).
- `npm run test:project-integrations-ui`: module UI and commit links. `npm run test:deployments`: deployment providers with injected responses.
- `npm run test:ssh`, `npm run test:ssh-ui`: remote projects (isolated Electron profile for the UI test).
