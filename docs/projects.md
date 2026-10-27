# Projects

## Repository and deployment connections

Create Project and Edit Project accept an optional repository link independently of the folder and clone workflow. Relay detects a provider from the URL, allows a manual provider override for self-hosted services, and shows a local provider icon with the repository name. Unknown hosts use a generic icon. Cursor Codebase URL display is based on the supplied `/codebase/owner/repo` pattern; clone/authentication support is not inferred.

Older projects with no saved repository metadata continue to use their folder's Git origin. Explicitly clearing the repository link suppresses that fallback. Saving a repository link never changes Git remotes or clones code. Create project pre-fills the link from a local folder's origin; Edit project only offers it, so saving other changes never pins the origin. Suggestions never overwrite edits or read remote SSH paths through the local filesystem.

A project can save multiple independent deployment links, each with its provider, label, optional environment and optional dashboard URL. Saved links work without provider authentication. Vercel and GitHub Pages status connections use separate token credentials kept in Relay's encrypted key store, rather than project metadata. Status is read once when the Deployments module opens and again on Refresh, never polled; it describes the provider's deployment or publishing state, not live-site uptime. Failed refreshes show an explicit connection error and retain a clearly stale last successful result when available.

See [the integration contract](project-hub-contract.md), [provider capabilities and limits](deployment-providers.md), and [independently checked provider documentation](project-provider-evidence.md). Automated provider checks use injected responses; authenticated account compatibility and OS-keychain behavior still require a live account check.

Recovery: edit or remove a saved link without changing the hosted site; disconnect a status connection to remove its Relay token. Replace an expired/rejected token through the connection editor. No deployment is published, retried, rolled back or deleted by this feature. Repository folders, Git remotes and hosted resources remain outside these metadata operations.

## Modules (2026-10-26)

The project page is made of modules the user adds: **Repository**, **Docs**, **Tickets** and **Deployments**. `Project.modules` lists them in page order, each kind once (`src/shared/projectModules.ts`). A project with no modules shows a row of choices; otherwise **Add module** sits under the last one. Each module's header has a ⋯ menu with its settings, **Move up**/**Move down** and **Remove**.

- **Data stays where it was.** Modules only decide what the page shows and hold their own settings. The repository link, deployment links and connections, and tickets keep their own storage, so removing a module hides it and adding it back restores everything.
- **Older projects** (no `modules` field) show all four, as the page did before. The field is written the first time the user changes the list, and other edits leave it unset.
- **New projects** start with Repository when the folder is a Git repository or a repository link was given, and with nothing otherwise. Adding a repository link to a project later brings the Repository module in.
- **Docs** lists Markdown from the usual folders (the root, docs, doc, documentation, research, notes, design, .github), or from the folders chosen with **Choose folders…**, which offers every folder in the project that holds Markdown. `.` is the root's own files; other folders are searched three levels deep. Folders are project-relative and validated, and a folder that resolves outside the project (a link) is skipped. A remote project uses the same rules over one SSH command. Opening a remote doc copies it to a local temp file; the server path is never passed to the opener.
- **Tickets** can be made **private** from its menu: only the user sees the board. Agents can't list, add or change its tickets, it's left out of the managing agent's overview, and tickets on it can't be assigned or sent to agents. A shared board, or a project without the module, works as before for agents. A ticket filed into a project without the module (by an agent, quick capture or the Tickets page) adds the module so the ticket shows.
- **Deployments** reads recent activity once when it opens. Each deployment shows its state, environment, branch, short commit and commit message; when the project has a Repository module on GitHub, GitLab, Bitbucket or Azure, the commit links to that commit's page.

Tests: `npm run test:projects` (module validation, defaults, docs folders and path guards), `npm run test:agents` (private boards through the real MCP tools), `npm run test:project-integrations-ui` (module UI and commit links).

## Remote project locations

The Create project location picker offers **This computer**, **GitHub**, and **Remote server (SSH)**. The SSH option collects host, optional username/port/local identity-file path, and an absolute remote folder. Creating it only saves local metadata, without contacting the server. The project page shows its remote location, a **Test connection** action that checks that folder, and per-agent access controls. Assigned agents use SSH commands with that folder as their default working directory, subject to approval on every command.

Remote paths are never passed to local folder openers, local Git/doc readers, or local worktree preparation. Git status and docs are read over SSH. General file browsing and full remote project execution remain future work; the page also offers remote command access and the project's planning/task list. Removing the project also removes its SSH connection and agent assignments. See [SSH connection details](mcp-connections.md#ssh-servers). Offline checks: `npm run test:ssh` and `npm run test:ssh-ui` (isolated Electron profile).

Projects associate a folder and instructions with a task. Agents retain their own identity and default folder. The approved implementation sequence begins with metadata, task context and isolated workspace preparation.

## Editing projects

Open a project and select **Edit project** to change its name or local/remote folder. Local folders support a directory picker. Location changes are blocked while affected agents are working. Existing workspace records and files are preserved; new local tasks use the new location, and SSH commands default to the updated remote folder. No files are moved.

## Implemented foundation

- Persisted project metadata and task-bound workspace descriptors, with migration for older profiles.
- Case-insensitive agent/project name collision checks and canonical folder validation.
- Task configuration fingerprints include attached project instructions, policy and execution path.
- `ProjectService` prepares a separate branch and worktree for a Git writing task, reuses a verified recorded workspace, and records the base commit and whether the source checkout has uncommitted content.
- Original dirty/untracked files are preserved. Workspace preparation disables checkout hooks and never commits, stashes, resets, merges or deletes source work.
- Non-Git writing assignments require serialized mode. Read-only assignments do not create branches/worktrees.
- Canonical repository identity is shared across its worktrees and subfolder projects. Concurrent preparation of the same task is deduplicated. Invalid paths, branch changes, unrecorded leftover worktrees, unborn repositories and missing committed subfolders fail closed.

The service prepares workspaces only. It does **not** implement a writer scheduler, an OS write sandbox, merge ownership or an agent inbox. Project execution is gated in the coordinator until those safeguards are integrated and verified.

The sidebar part of stage 3 is built (see `docs/projects-sidebar.md`): a Projects section with create, pin, rename, restyle and remove, a project page, and agent-row project chips. Start task stays disabled while execution is gated, so live dots and task rows stay empty in real use; they are derived from `TaskSession.projectId` and agent status, and covered with sample tasks. Until reviewed merges (stage 4), any task with a Git worktree branch counts as "ready to review" once its agent stops. `ProjectService.touch` updates `lastActivityAt`, but nothing calls it yet: the coordinator should call it when a project task changes state once execution is enabled. In the meantime the sidebar orders projects by the latest activity of agents on their tasks. Project mentions are still to come.

## Project page: task list and Git overview (2026-10-15)

The page leads with what helps when switching back into a project: **Where you left off** (current branch, uncommitted file count, last commit), then **Tasks**, then **Branches** and **Recent commits on <current>**; instructions and the instruction-file setting are last.

- **Tasks became tickets on 2026-10-25** (see [tickets.md](tickets.md)): the section is now **Tickets**, with keys, types and priorities, and tickets live in `tickets.json`. The rest of this section describes the original task list.
- **Tasks** were `Project.todos` (`ProjectTodo`: title, notes, status `todo`/`doing`/`blocked`/`done`, optional assignee, who added and last changed it). When an agent assigns a task it only tracks the work (the primary agent hands it over with `message_agent`); when the user assigns one on the page, Relay messages the agent (see Live tasks below). The user edits everything on the page (add with an assignee, change status/assignee, click a title to edit title/notes or delete, done tasks folded away).
- Agents use Relay MCP `list_project_tasks` and `manage_project_task`. The **primary agent** adds, edits, assigns and removes; other agents may only change the status and notes of tasks assigned to them. With no primary agent set, any agent manages. The managing agent's instructions include a one-line overview per project (open/unassigned counts); other agents are told to keep their own tasks current.
- **Branches** are read with Git (`ProjectService.gitOverview`, `branchCommits`), never written: the 12 most recently committed local branches with ahead/behind against the base (origin's default branch, else main/master, else current), `relay/task/*` marked "Agent task". A branch expands to its commits not on the base; the current branch doesn't expand because its commits are listed below. Refreshed on open, window focus and the refresh button.

Tests: `npm run test:projects` (task rules, Git overview against a disposable repo, read-only check), `npm run test:agents` (permissions through the real MCP tools). Isolated UI capture: `scratch/project-page-check.cjs` (throwaway repo, own profile).

## Next implementation stages

1. Writer leases, stop/restart reconciliation and adapter boundary verification. Runtimes with unverified boundaries serialize project writers; cwd alone is not isolation.
2. Structured project/task delegation, live activity, atomic area claims and a durable inbox for busy agents.
3. Sidebar creation/task views, grouped agent/project mentions and instruction-file policy enforcement.
4. One integration owner per repository, reviewed merges, conflicts and retained-workspace recovery.

Project memory and connectors are deferred. Claims will describe logical work ownership; they will not be advertised as filesystem write locks.

## Verification

`npm run test:projects` exercises disposable real Git repositories/worktrees, preservation of dirty/untracked files, checkout-hook suppression, concurrent setup, junction aliases, subfolders, branch/path validation, non-Git assignment, reuse after service restart, task configuration and persistence. It does not invoke a vendor model or prove a runtime sandbox.

### Header, instructions and docs (2026-10-15)

- The first section is titled **GitHub** (or **Git** for other or no remotes) and links to the `origin` remote with an external-link icon; credentials are stripped and local/file remotes aren't shown.
- **Instructions** in the header opens a dialog with the project instructions and the AGENTS.md/CLAUDE.md edit setting; both save together. They're no longer a section on the page.
- **Docs** lists Markdown files in the project root and in `docs`, `doc`, `documentation`, `research`, `notes`, `design` and `.github` (up to three folders deep, skipping `node_modules`), newest first, titled by their first `# ` heading. Eight show until "Show all". Clicking one opens it in the default app; the main process only opens `.md` files inside the project folder.
- The repo link sits beside the section title. The summary row is the current branch (Current/Base badges, uncommitted badge, last commit); the branches under it are the other ones, with no separate label. Earlier wording below describes the first version of this merge.
- New project can **Clone from GitHub**: `owner/repo`, an https URL or an SSH address is cloned (hooks off, no terminal prompts, 10-minute limit) into a new folder named after the repository inside the chosen folder, never over an existing one, and then added like any local folder.
- The Git summary and Branches are one section: the current branch and last commit, then the five most recent branches ("Show more" for the rest; every branch, including the current one, expands to its commits). The separate Recent commits section is gone.
- The uncommitted badge opens a read-only dialog listing the changes (from `git status --porcelain=v2 -z`, grouped as conflict/modified/added/renamed/deleted/new, staged ones marked, capped at 1,000).
- Page order: GitHub (with branches), Tasks, Docs, Agent sessions.

### Live tasks (2026-10-15)

- Giving an open task to an agent on the project page (adding it with an assignee, or changing the assignee) queues a message to that agent with the title, notes, project folder and task id, behind anything they're already doing. The play button on a row sends it again. Tasks agents assign don't send anything.
- The queued message carries a `TodoRef`; when it's delivered, a `todo` task moves to `doing`. The agent is asked to keep notes current and to mark it done or blocked with `manage_project_task`.
- Rows show what the assignee is doing about the task: queued (or queued and paused), working, or needs you (waiting on an approval). The pill and the avatar open the agent's chat.
- The agent works from its own folder; the project folder is context it reaches through `use_folder` until project execution is enabled.
