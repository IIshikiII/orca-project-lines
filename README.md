# Project Lines for Orca

Opening **Навайбкожено** in the Orca desktop app’s right activity bar shows a compact card at the bottom of that tab. The large number is the current count of project-owned source lines for the selected local Git worktree. The card identifies its worktree, branch, file count, language mix and attribution basis. An empty or unavailable project shows its state in the same space. It remains distinct from a project that genuinely has zero eligible lines.

When the artist switches workspaces, Orca supplies the new identity and the card discards the old figure immediately. While visible it refreshes periodically. The circular arrow requests a fresh reading. Selecting another sidebar tool, hiding the sidebar or changing the active workspace never moves the user's focus.

The manifest contributes a native Orca sidebar tab with an isolated HTML frame and a local trusted worker. The host grants `workspace:read`. The frame supplies only the expected workspace ID. The worker matches it to Orca's focused workspace and resolves its absolute path through the local workspace list. Only the worker invokes the bundled counter. No credentials, source text, repository paths or statistics leave the machine. The card uses Orca's live theme tokens and scales to the sidebar width.

Orca 1.4.280 exposes tabs and a global status bar. It has no shared footer extension point for the other right sidebar tabs. The card occupies its own tab and stays at the bottom. [Orca plugin manifest](https://github.com/stablyai/orca/blob/v1.4.280/docs/reference/plugin-manifest.md) · [Orca plugin host API](https://github.com/stablyai/orca/blob/v1.4.280/docs/reference/plugin-host-api.md)

Run `orca plugin install .` from the checkout to install or update the local plugin. Orca prints the approval fingerprint for that exact version. Opening **Навайбкожено** in the right activity bar or running `orca plugin open local.project-lines --panel lines` selects the card.
