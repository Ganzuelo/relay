# Projects in the sidebar: design spec

Status: design approved by Josh, 2026-10-14; built (checked against the code 2026-10-15). Implements stage 3 of `docs/projects.md` (sidebar, creation, project page). UI: `src/renderer/components/Projects.tsx` and `ProjectPanels.tsx`; activity and subtitles: `src/shared/projectActivity.ts`. The coordinator still refuses to execute project tasks until stages 1–2 land.

## Layout

The Agents list stays exactly as it is today (primary first, then pinned, then by recent activity). A **Projects** section sits below it, with a small uppercase header and a **+** button that opens New project.

Rejected alternatives: grouping agents under projects (agents jump between groups as their task changes, and an agent can have tasks in two projects); an Agents / Projects tab switch (hides approvals in the other tab).

## Project row

- **Tile:** 36×36 rounded square, `border-radius: 10px` (matches `ProviderMark`), same size and alignment as `.bot-row__avatar`. A Lucide icon, about 19px and drawn in the project's color, is centred on a muted wash of that color. The square shape tells projects apart from agents, which are round or shaped.
- **Color:** the same palette as agents (the 11 agent colors plus a custom hex). Default: black, which draws a white icon on gray. Projects saved with the older 8-tint index move to the nearest agent color on load.
- **Icon:** the user picks from a curated set of about 60 Lucide icons (a grid, no search). Default: `folder`. Add the paths to `src/renderer/lib/icons.tsx` the same way as the existing icons (lucide-static 0.460.0, ISC). Store the icon name on the project. If a saved name is unknown, show `folder`.
- **Activity dot:** bottom-right corner of the tile, `right: -2px; bottom: -2px`, 10px, with a 2px ring in the row background colour (the ring switches colour on hover and when the row is selected). Colours:
  - green `#30d158`: at least one agent is working on a task in this project
  - amber `#ff9f0a`: an agent in this project needs approval (takes priority over green)
  - no dot: nothing is running

  No animation. The agent avatars already move.
- **Name:** same style as `.bot-row__name`.
- **Subtitle:** same style as `.bot-row__preview`. It summarises live tasks, e.g. "Bluey working · 1 to review", "Bandit needs approval", or "No active tasks".
- **Unread dot:** reuse `.unread-dot` on the right when a project task finishes or needs review while you're not looking at it.
- **Accessible name:** e.g. "Relay project, 1 agent working, 1 needs approval".

The primary agent's star badge has been removed (`d772ef4`). The primary agent now has a gold role chip, so nothing else uses that corner.

## Live tasks under a project

Each project row can collapse and expand (chevron, keyboard accessible, state remembered per project). When expanded, it lists only **live** tasks: working, needs approval, ready to review. Each task row is indented and shows a 20px agent avatar, the task title, "Agent · status" and a status dot. Clicking a task row opens that agent's chat at that task. Finished tasks appear only on the project page.

## Order and pinning

Projects are sorted with pinned projects first, then by most recent activity (`lastActivityAt`, updated when a project task changes state). Pin and Unpin work the same way as for agents.

Nothing updates `lastActivityAt` yet (`ProjectService.touch` exists but has no caller), so for now the sidebar orders projects by the latest activity of agents on their tasks. See `docs/projects.md`.

## Agent rows

When an agent's current task belongs to a project, its row shows a small chip with the project name. Clicking the chip opens the project page.

## Project page (main pane)

Opened by clicking a project row. It shows:
- a header with the tile, the name and the folder path (with an "Open folder" button)
- instructions and the AGENTS.md/CLAUDE.md edit setting (editable)
- the project task list and a read-only Git overview (see `docs/projects.md`, Project page); agent sessions in the project, when there are any
- branches with recent commits (reviewed merges are still stage 4)
- a **Start task** button: choose an agent, describe the work

Clicking the tile in the header opens the icon and color popover (search, icon grid, color swatches). Each pick saves immediately; the sidebar's **Change icon…** opens the same popover.

## Starting work

v1 entry point: **Start task** on the project page. `@project` mentions in chat come later.

While the coordinator still refuses project tasks, keep Start task visible but disabled, with the hint "Project tasks unlock once writer scheduling ships", so nothing appears to work and then silently fails.

## Right-click menu (project row)

Pin / Unpin · Rename · Change icon… · Start task · Open folder · separator · Remove project… (danger)

Removing a project never touches the folder or git. The confirmation says so. Follow the existing rules: a project with tasks can't change folders, and project names must not clash with agent names or contain `@`.

## New project dialog

The **Create project** dialog: the name field with the project's tile at its left (clicking the tile opens the icon and color popover), a source-folder drop zone (drop a folder, or **Add** to pick one; its *this computer ▾* menu switches to cloning from GitHub), a short tip, and optional instructions behind **Add instructions** in the footer. The name defaults to the folder or repository name until edited. Defaults: folder icon, black. Show validation errors inline (name clash, `@` in the name, folder doesn't exist).

## States

- **No projects:** the header and + button stay visible, with the hint "Group work on a folder. Press + to add a project."
- **Project with no live tasks:** no dot, subtitle "No active tasks", nothing to expand.
- **Long names:** truncate with an ellipsis, like agent names.
- **Many projects:** the section scrolls with the sidebar. Re-check if people commonly have more than about 15.
- **Folder missing on disk:** the subtitle reads "Folder not found" in the error colour, and the project page offers Locate folder… or Remove.

## Data model

`Project` has `icon: string`, `color: AvatarColor | HexColor`, `pinned: boolean` and `lastActivityAt: number`, with defaults when older saved data is loaded. The preload API has `listProjects`, `createProject`, `updateProject` and `removeProject`. The renderer derives live tasks and dot state from `TaskSession.projectId` and agent status.

## Known limitation in v1

Until stages 1–2 ship, nothing creates project tasks, so in real use the dots, task rows and subtitles stay empty. They are covered by `npm run test:projects` using sample tasks.
