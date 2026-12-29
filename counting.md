# Project line count

The number on the card is the current number of nonblank lines of first-party source, including comments, in the selected local Git worktree. When a project begins as a clone, its starting code contributes zero. New files and added or rewritten lines on top of that starting point contribute immediately, including uncommitted edits. Removing code removes it from the total. The secondary figures show contributing files and source languages. This is a measure of code developed in the project. Git does not identify the human or AI that typed an individual line.

## Project origin

An explicit `git config orcaLines.baseline <commit>` takes priority. Otherwise the worker looks for the initial commit or clone in the shared Git reflog. A locally initialized repository counts its own code from the first commit. A clone starts from its imported tree. Each worktree contributes its own current files.

Git can expire the original entry while keeping the entire branch history. To recover a local start after expiry, the worker checks for a complete history, a first-parent root committed at or after creation of the shared Git directory, and local branch logs created before the remote tracking logs. It compares the birth times of the two **directories** under `logs/refs`. Reflog expiry rewrites the files inside them. This order survives repeated expiry, pushes and a later fetch that creates `origin/HEAD`. The check uses the same shared Git directory in every linked worktree and writes no project settings.

An owner moving an existing project into a newer Git directory can explicitly count from an empty tree with `git config --local orcaLines.baseline :empty`. This opt-in belongs only to that repository and its linked worktrees. It preserves the usual vendored, generated and per-file import exclusions. Use `git config --local --unset orcaLines.baseline` to resume automatic detection.

This inference depends on the filesystem and Git's files backend. A shallow history, missing or indistinguishable directory birth times, or a root predating this checkout leaves the origin uncertain. With a remote the worker then uses the merge base with upstream, or requests an explicit baseline if none is available. Copied repositories, backdated commits and rewritten history can obscure the original boundary.

Fast-forward updates recorded as pulls in a clone bring inherited code into the project. The card excludes those incoming lines while keeping surviving lines from local commits, even after they have been pushed. A fetch alone leaves the working tree and its count intact. Git cannot reliably identify the source of code brought in through manual merges, rebases, copied directories or expired reflogs. An explicit baseline or import attribute records the owner's intended boundary in those cases.

Git supplies file lists, ignore rules, source attributes, rename/copy information and line diffs. Submodules, nested clones, symlinks, dependencies, generated output, binary assets and documentation are outside the count. Mark other imported or generated directories with `linguist-vendored` or `linguist-generated` in `.gitattributes`. For an adapted file, the optional attribute `orca-imported-at=<full commit>` excludes the version originally imported and counts later changes.

An ordinary filesystem rename of inherited source with a small edit is credited like the same rename after staging: only the new or rewritten lines count. Git recognizes renames by similarity. A shallow clone can lack an adapted file’s original import commit; when the clone baseline contains that path, its version supplies the comparison instead.

## History

The worker follows the current branch's first-parent Git history by committer time. For each completed interval it counts the last committed tree on that branch, using the same nonblank-line, language and import rules as the current reading. The current worktree's attribution rules also apply to historical paths. Marking a directory as vendored excludes its earlier imports from the graph. An adapted file starts earning lines after its recorded adoption point.

The top plot begins at the last known total before the displayed range. Subsequent points show actual remaining lines at the end of each interval. The lower plot shows the difference between consecutive totals. Its zero belongs only to the bars. For example, if the first visible change removes 30 of 120 lines, the line falls from 120 to 90 and the bar extends down to −30. A merge counts the net change at the point where it reached this branch. Adding and deleting the same lines within an interval nets to zero. The current interval includes uncommitted files and edits at the moment of the summary. Git has no historical timestamps for intermediate working-tree edits.

The 24-hour view uses hourly intervals. The seven- and 30-day views use local calendar days. The full-history view begins with the first available commit after the baseline and groups long histories into at most 30 intervals. If shallow history supplies neither a previous tree nor a known baseline, that earlier value is unknown. The plot leaves a gap and the readout uses a dash for an unavailable value or delta.

## Directory totals

The same per-file count supplies the headline, language totals and directory index. Each file contributes to every ancestor along its relative path. A module laid out as a directory therefore has its own expandable branch. Every directory count equals the sum of its immediate children, regardless of how many children are visible. Zero-contribution paths are omitted. The worker returns up to 48 children per page, ordered by lines and then name, and resolves expansion requests against the in-memory index for that exact workspace snapshot.

## Local history cache

The worker keeps a compact first-parent timeline and up to 1,024 committed totals per worktree and branch. It keeps exact commit times for the recent 48 hours and the last commit per older local calendar day. All four periods can use this index. A fast-forward reads only the revision range after the saved tip and checks the first-parent boundary before appending. A rewritten branch, clock reversal or time zone change rebuilds the timeline. A new period can require measurements of additional commits.

Git supplies the commit IDs and file attributes. Project Lines checks the baseline, incoming commits, working and indexed attribute files, local and global Git rules, shallow boundaries and replacement refs before reusing totals. A rule change invalidates older measurements, including counts of paths that no longer exist. The chart always takes its last point from the current summary. The live worktree scan and origin checks remain independent of the history cache.

The trusted worker uses Node's filesystem API for a disposable local cache under `$XDG_CACHE_HOME/orca-project-lines`, defaulting to `~/.cache/orca-project-lines`. These files use hashed names, owner-only permissions and atomic replacement. Each file is limited to 8 MiB. They hold commit IDs, timestamps, time zone, digests and counts. They exclude source, filenames, user identities, messages, credentials and working changes. The cache is separate from both the repository and Orca settings. Removing these cache files is safe. The next fresh worker rebuilds missing or damaged entries. If the cache directory is unwritable, the worker can still serve the chart.
