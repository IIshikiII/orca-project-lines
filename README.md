# Project Lines for Orca

Project Lines counts the first-party source code in a local Git worktree and shows how it changed over time. The sidebar interface is in Russian. It runs locally in Orca Desktop with Git on the host.

## Install

Clone this repository and install from its root with the Orca desktop CLI.

```sh
git clone https://github.com/IIshikiII/orca-project-lines.git
cd orca-project-lines
orca plugin install .
```

Review the permissions and follow the approval instruction printed by Orca if prompted. The plugin runs a trusted Node.js worker with your account's access to the host and requests `workspace:read` from Orca. To update a local install, pull the latest commit in this folder and run the install command again. This updates the plugin in the running desktop app.

## Read the card

Opening **Навайбкожено** in the Orca desktop app’s right activity bar shows a card at the bottom of that tab. The large number counts project-owned source lines in the selected local Git worktree, including uncommitted edits. The worktree name, branch, language distribution and attribution basis identify what is being counted. A project with zero eligible lines displays zero. An unavailable project displays the reason.

**Динамика** plots both series on the same time axis. The upper line starts at the opening balance when known and follows the number of lines remaining after each interval. Read it against the right scale. The lower bars show net changes on the left scale. A bar below zero means the project lost owned lines. Choose **24 ч**, **7 д**, **30 д** or **Всё** to change the period. Hover over an interval for its date and exact values, or click or tap to keep it selected. With the chart focused, the arrow keys move one interval and Home and End select the endpoints. The latest point includes the current worktree. Earlier points come from the branch's Git history, including commits from before the plugin was installed.

**Структура** starts with the project's top-level directories and files in descending order of owned lines. When the largest entry is a directory its immediate children are visible on opening the tab. Click a folder or focus it and press Enter to expand or collapse it. Each branch shows its line count and a bar scaled to its parent. Hover for the full relative path and shares of the folder and project. Large folders can be expanded a page at a time with **Показать ещё**. The file count beside the heading covers the whole worktree.

When the artist switches workspaces, Orca supplies the new identity and the card discards the old figure immediately. While visible it refreshes periodically. The circular arrow requests a fresh reading. Selecting another sidebar tool, hiding the sidebar or changing the active workspace never moves the user's focus.

The panel uses the active Orca theme's typefaces, surfaces, borders, focus ring and primary and destructive colors. Resizing the sidebar redraws the plot at its new width. The tree scrolls inside the card. [Orca panel design tokens](https://github.com/stablyai/orca/blob/v1.4.280/src/shared/plugins/frames/plugin-panel-design-tokens.ts)

## Implementation and checks

The manifest contributes a native Orca sidebar tab with an isolated HTML frame and a local trusted worker. The host grants `workspace:read`. The worker resolves the expected workspace ID through Orca's focused workspace and local workspace list. Its `project.summary` response includes the file count, languages, first level of the tree and a snapshot ID. The frame uses the ID for `project.directory` and `project.history`, so branches and chart values belong to the same reading. Only relative entry names and aggregate counts reach the panel. Source text and absolute paths stay in the worker. Git reads local objects with lazy fetching disabled.

Orca 1.4.280 exposes tabs and a global status bar. It has no shared footer extension point for the other right sidebar tabs. The card occupies its own tab and stays at the bottom. [Orca plugin manifest](https://github.com/stablyai/orca/blob/v1.4.280/docs/reference/plugin-manifest.md) · [Orca plugin host API](https://github.com/stablyai/orca/blob/v1.4.280/docs/reference/plugin-host-api.md)

Run `node --test project-lines.test.mjs` to exercise Git attribution in disposable repositories and verify the SVG plot. The [counting rules](counting.md) describe how the worker recovers a local start when Git expires the first reflog entry. The `project.history` response includes `openingTotal` (a count or `null`), the interval points and the time zone.

The worker caches completed history locally between sessions. It refreshes the current files on each fresh reading. [Cache keys, invalidation and cleanup](counting.md#local-history-cache) · [Behavior and examples](behavior.md)
