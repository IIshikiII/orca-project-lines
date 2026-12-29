# Project Lines behavior

When the artist opens the Project Lines tab in Orca’s right sidebar, a card anchored at the bottom shows the current local worktree’s project-owned code, including eligible uncommitted edits. The count excludes the upstream baseline and imported source. A fast-forward pull of upstream changes does not earn credit for those changes, and pushing local commits preserves their credit. A detectable rename of inherited source keeps its attribution before and after staging. Editing an inherited file in a shallow clone counts against the available clone snapshot. Switching workspaces changes the subject immediately. A loading or unavailable worktree never displays the previous project’s total. The card identifies the counting basis alongside the file count and language distribution.

**Given** a project initialized here and later pushed to a remote, **when** Git expires its first reflog entry, **then** the card keeps counting the project's own code from the beginning when the local repository's creation and history still identify that start. The same rule applies in linked worktrees. An explicit baseline takes priority. A clone continues to exclude its inherited code. The counter leaves Git settings intact.

**Given** an owner moves a project with older commits into a newly created Git repository, **when** that checkout explicitly selects an empty baseline, **then** its own code counts from the beginning even after reflog expiry. Other clones keep their independent attribution. The plugin never writes this choice.

The card inherits the active Orca theme. The upper plot shows project-owned lines on a nonnegative scale. Below it, bars on the same time axis show signed changes around their own zero. The artist can inspect individual values and choose the last 24 hours, seven days, 30 days or the available history. Opening the plugin for the first time already shows the branch's Git history. The last point includes the current working tree. A merge contributes its net change to this branch once.

**Given** 120 lines immediately before the visible period, **when** the first interval removes 30 and the second removes the remaining 90, **then** the line starts at 120, falls to 90 and ends at zero. The bars show −30 and −90 below the change axis. An unknown opening balance leaves a gap and the first change unknown.

The structure view starts with the project's top-level folders and files. If the largest entry is a directory, its first level is already open so the artist can see its modules. Opening a directory reveals its immediate children, with branches connecting them and line counts at each level. Folder totals include their descendants and the root agrees with the large number. A path containing only imported or generated code contributes no branch. Expanding and collapsing folders keeps the artist in the sidebar.

## Reusing history

**Given** a completed history calculation, **when** the panel opens again, the worker starts again, or the artist switches periods, **then** previously measured commits under the same counting rules need no further tree reads. The worker reuses the branch timeline across periods. A normal advance adds only the new first-parent commits. A rewritten history gets a fresh timeline. Totals for unchanged commits can still be reused.

**Given** an uncommitted edit, **when** the card refreshes, **then** its live total, last change, directory tree and language totals reflect the current worktree. Historical totals are reusable only with the same baseline, incoming revisions, Git history boundaries and counting rules, including changes to attributes affecting deleted files.

**Given** an unavailable or damaged cache, **when** the worker reads the project, **then** Git and the working tree supply a fresh result. A cancelled request cannot replace a complete result with partial data. Local cache files contain counts, timestamps and opaque identifiers. They stay outside the project and exclude source text, filenames, author details, commit messages and uncommitted totals.
