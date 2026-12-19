# Changelog

All notable changes to GitTree are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/) and versions use [Semantic Versioning](https://semver.org/).

## [1.10.0] — 2026-12-19

### Changed

- **New Yaya illustration.** Replaced the drawn mascot with the user-supplied pink-haired cat-ear illustration. It is used as a circular avatar in the Start page, GitHub connection/empty states, welcome visual, and graph key nodes; README banner/hero references were updated and the old mascot component was removed.
- **Light/night avatars with feature extraction.** Extracted head-and-shoulders crops from both supplied illustrations for small UI avatars (44–92px), while keeping the full illustration for the Start hero. Light and night artwork switch automatically with the app theme; navigation glyph accents use the extracted hair/bow/eye palette.
- **README visual rewrite.** Added a glasses-free 3D style Yaya cover, the light/night portrait pair, palette badges, a dedicated UI component board (`docs/assets/ui-kit.svg`), a vertical graph illustration, Mermaid architecture flow, refreshed screen gallery and a more readable version-focused structure.

## [1.9.0] — 2026-12-19

### Changed

- **Vertical version graph and Q-style guide nodes.** The project graph now runs vertically from older to newer versions, with the default branch centered and development lines alternating left/right. Release, Tag, Merge and the selected node use the new pink-haired cat-ear guide “芽芽” at 44–52 px; ordinary commits use larger geometric symbols (22–24 px) with source badges. Node hit areas and edge hit-testing were made more robust so clicking avatars/symbols opens details reliably.
- **Full-screen elastic layout.** Page roots now absorb the available workspace width (`content-area > *` flex fill) so the Start page and GitHub workspace no longer shrink to their content when the window is maximized; the vertical graph is centered inside its full-width scroller.
- **Narrow icon navigation rail.** Replaced the wide repository sidebar with a 78 px icon rail and custom two-tone SVG glyphs (start, cloud, project, parallel, records, settings). Local project switching moved to a compact topbar selector with right-click repository actions; on narrow screens the selector collapses while the rail remains usable.
- **Graph performance and key animations.** Added viewport culling for nodes and edges (visible range follows scroll, zoom and container resize), so a long vertical graph only mounts what is on screen. Added restrained edge-draw animation for parent links, selection pop and release/merge particles around Yaya; all animations continue to respect reduced-motion preferences.
- **Layout extraction and benchmark.** Moved vertical graph layout into a DOM-free `src/lib/graph-layout.ts` module used by both the renderer and tests. Added a 2,000-commit benchmark test; the measured layout pass is under 10ms on the development machine (budget 2,000ms). Start page now includes a small Yaya guide bubble.
- **Interactive guide feedback.** Start page action cards and recent-project cards update Yaya’s expression and speech bubble on hover/focus; the guide returns to its default greeting on leave. Graph and navigation transitions respect reduced-motion settings.

## [1.8.0] — 2026-12-19

### Changed

- **Beginner-friendly onboarding refactor.** The app now opens on a visual Start page with a three-step flow and three primary actions (open a local project, view a cloud project, continue recent work). Sidebar and page names use everyday language (“项目”, “云端项目”, “并行工作”, “记录”), while GitHub connection, graph, node-detail and sync labels explain concepts as “版本 / 开发线 / 协作请求 / 合并点 / 改动记录”. Technical commands remain available inside preview/detail sections.

### Documentation

- Rewrote README around the project background and strengths, with a custom pink/mint banner, original mascot, Mermaid architecture/workflow diagram, version-graph illustration, refreshed current-theme screenshots, feature map, quick-start guide and security notes.

## [1.7.1] — 2026-12-18

### Changed

- **Simplified GitHub workspace.** Removed the always-visible left repository rail (which left large blank areas for single-repository users); repository switching is now a compact top-bar menu and the graph gains the full workspace width.
- **Less noisy version graph.** Release/Tag/Branch/PR labels are collision-aware and stacked to avoid overlap; the layout reserves room for labels and hides Commit labels at default zoom so graphical nodes stay primary.
- **Clearer node-detail hierarchy.** Change details are now separate labelled blocks (“Release 说明”, “提交说明”, “Pull Request”, “代码改动”) with distinct borders; long descriptions collapse by default with an “展开全文” control; the drawer is wider and long values wrap cleanly.

## [1.7.0] — 2026-12-18

### Added

- **On-demand commit details (phase 3 completion).** Selecting a Commit/Merge node now fetches GitHub's file list, addition/deletion counts and patch text only when needed; the detail drawer renders each file as a collapsible diff. Commit details are cached in `github-cache.json` and fall back to the cached copy with a warning when offline.
- **Conflict file display in sync management.** The Worktree analysis card now lists conflicting file names directly, in addition to the conflict count and abort-merge action.
- **Non-default remote branch precision.** During repository refresh/history expansion, up to ten active non-default branch heads not already present in the default-branch cache are fetched with `sha=<branch>` and merged by SHA. This improves remote/local/both classification for local commits on feature branches; branch fetch failures retain the cache and defer the incremental cursor.
- **Auto-fetch preference (safe default).** A persisted `autoFetchEnabled` preference defaults to off. When explicitly enabled, the main process runs `git fetch --prune` every five minutes for associated local repositories only; it never runs Pull, Push, Merge or reset. The preference is exposed in the sync-management modal with a clear explanation and an IPC validator.

_Core GitHub workflow is complete; optional future enhancements include an in-app conflict resolution editor and large-repository viewport virtualization._

## [1.6.0] — 2026-12-18

### Added

- **Local/remote commit fusion (phase 4 core).** GitHub repositories now auto-associate local clones by parsing GitHub HTTPS/SSH/git remote URLs; manual override is persisted in the GitHub cache. A GitHub repository can map to multiple local clones and all of their Worktrees are listed independently.
- **Fused graph sources.** Local history is read read-only through the existing Git CLI runner; identical SHAs are deduplicated and marked remote / local / both. Local-only commits and their parent topology are included in the same version graph, with a source filter, source labels in node details, local association panel and manual association modal.
- **Tests.** Remote URL parsing, local-only commit fusion, source deduplication and service auto/manual association overrides.
- **Manual sync and safety confirmation (phase 5 core).** Per-Worktree analysis shows current branch, upstream, ahead/behind, uncommitted changes, conflicts and ongoing merge state, with a sync suggestion. Pull (fast-forward only), Push, Merge, Fetch and abort-merge are never automatic: each produces a preview plan with command, impact, recoverability, warnings and blocking reasons; execution requires a one-time confirmation token, is revalidated against current state, and expires after ten minutes. Dirty Worktrees block Pull/Merge, diverged branches block fast-forward Pull and normal Push, and force-with-lease is a separately labelled high-risk action requiring explicit acknowledgement. Merge conflicts are reported with file names and can be aborted through a separate confirmed action.
- **Sync UI and tests.** A `同步管理` modal lists every associated local clone/Worktree with suggestions and preview/confirmation panels; tests cover dirty/diverged blocking, force-with-lease risk, stale confirmation rejection, one-time confirmation, merge conflicts and abort-merge.
- **Phase 6 visual identity and polish (core).** Light/dark theme tokens moved to a warm pink + mint palette with refined contrast and shadows; added the original GitTree mascot for welcome, GitHub connection and empty states; added restrained card/drawer animations, reduced-motion compatibility, responsive graph/detail stacking, and kept graph layout memoized with zoom-dependent commit labels. Welcome and GitHub connection screenshots now reflect the updated visual system.

_Further polish continues: on-demand commit file/diff loading, auto-sync preference and an in-app conflict-resolution view._

## [1.5.0] — 2026-12-18

### Added

- **GitHub project workspace (phase 2, in development).** A new GitHub page with PAT connection, encrypted local credential storage via Electron `safeStorage`, authenticated account display, accessible repository browsing/search, manual `owner/repo` addition, repository list/removal, repository overview, cached releases, tags, branches, commits (last 60 days) and pull requests, manual refresh, five-minute foreground background refresh, incremental ETag/`since` requests, and offline cache fallback.
- **GitHub backend.** Main-process-only GitHub API client (pagination, timeout, retry, rate-limit/auth/not-found errors), atomic `github-cache.json` cache, RendererAPI/preload IPC methods and Zod validation. Tokens are not written to state JSON, cache, logs or renderer responses.
- **GitHub tests.** Client pagination/auth/error mapping, secure vault storage, service cache/offline behavior, incremental refresh and GitHub IPC validation.
- **Version evolution graph (phase 3 core).** A backend graph builder turns cached Release, Tag, Branch, PR, Merge and Commit data into a three-level graph with parent topology, Release → Tag → Commit links, Branch head links, PR → Merge links, a default two-month window, missing-parent accounting and progressive history expansion. The GitHub page now renders an SVG timeline with branch lanes, smooth edges, zoom, drag/scroll pan, branch filtering, return-to-latest, loading older history and a node detail drawer with basic info, summaries and navigable related nodes.

_Local/remote commit fusion, sync management and the full visual redesign remain in progress (phases 4–6)._

## [1.4.1] — 2026-12-18

### Added

- **Single-file portable Windows EXE.** Added an `electron-builder` `portable` target (`npm run package:exe`) that produces `GitTree-<version>-win32-x64-portable.exe` as a standalone release asset, alongside the existing directory zip.
- **Portable data directory.** Packaged portable builds use `PORTABLE_EXECUTABLE_DIR` to keep `data/state.json`, Worktrees and Chromium profile beside the original portable exe instead of the temporary extraction directory.
- **Portable smoke test.** `npm run test:portable` copies the single EXE to an isolated directory, launches it, verifies it creates and persists `data` beside itself, and terminates the process tree.
- **Release/CI assets.** Release workflow now builds, checksums (`*.exe.sha256`) and uploads both the directory zip and the portable EXE; CI runs both packaging and smoke paths.

### Changed

- Added `electron-builder` as a dev dependency with project-local cache under `.deps/electron-builder`.
- README installation, data-location, build and release sections document the portable EXE and its checksum.

### Testing

- Portable EXE built locally (about 105.7 MB) and startup/data-path smoke passed.
- Backend tests remain at 58; E2E, directory packaged smoke and portable smoke all pass.

## [1.4.0] — 2026-12-18

_Task identity and cleanup reliability: persistent Worktree bindings, automatic path-change re-association, a global orphan-task panel, and a persistent cleanup queue. `schemaVersion` is now 3._

### Added

- **Worktree binding table.** `state.json` schema v3 stores `worktreeBindings` (repository, worktree ID, path, branch, main marker, active flag, last confirmation time). Every successful repository refresh reconciles bindings and backfills matching existing tasks; a v2 → v3 migration backs up the original file and keeps all existing data.
- **Automatic task re-association.** The main worktree maps by role and linked worktrees map by a unique same-repository + same-branch match; unambiguous matches migrate task `worktreeId` values automatically. Ambiguous, detached, or legacy tasks are not guessed.
- **Global task maintenance panel.** A topbar entry opens “任务维护”, listing orphan tasks with original binding information and offering manual target-worktree re-association or deletion.
- **Persistent cleanup queue.** When Git deletion/prune succeeds but task cleanup cannot be persisted, the operation returns success with a non-fatal warning and records pending worktree cleanups (attempt count and last error). Retries run on startup, after successful repository refresh, and from a manual “立即重试” button; processing is idempotent.
- **New IPC/preload APIs and validation.** `tasks:orphans`, `tasks:reassign`, `tasks:targets`, `tasks:cleanup-queue` and `tasks:cleanup-retry` are exposed with Zod argument schemas.

### Fixed

- **Path-moved task loss.** Tasks now follow their worktree when the path changes and a unique binding match exists, including after application restart; repository relocation no longer leaves only the main worktree handled.
- **Misleading cleanup failures.** Git success followed by a task-state write failure no longer makes the user retry a deletion that would return `WORKTREE_NOT_FOUND`; pending cleanup is tracked and retried.
- **Existing compatibility.** Task records keep the same structure and four statuses; schema v1/v2 data is migrated with backup, and v3 data is protected from older clients by read-only protection.

### Testing

- Backend tests extended to 58, including v2 → v3 migration, real Git worktree repair/path-move re-association, orphan listing/reassignment/deletion, cleanup warning persistence, manual/refresh/startup queue retries and new IPC validation.
- E2E covers the global task-maintenance panel entry in addition to the task CRUD panel flow.

## [1.3.0] — 2026-12-18

_Completes the Worktree task feature end to end: task management UI, preload and validated IPC channels. `schemaVersion` stays at 2; task data remains local to `data/state.json`._

### Added

- **Task management UI.** The Worktree detail panel now lists tasks and supports creating (title, description, initial status), expanding a task to record `lastOpenedAt`, changing status, editing title/description and deleting with a confirmation dialog.
- **Task IPC and preload API.** Added `tasks:list/create/update/status/remove/open` channels, Zod argument schemas, preload methods and `RendererApi.tasks`; title/description/status/id validation is enforced before reaching AppService.
- **Task re-association on repository relocation.** The main worktree's tasks now follow the new `worktreeId` when the repository path changes, in the same persisted Store mutation as the repository path update (with rollback on write failure).

### Fixed

- **Keyboard and focus behavior.** `Ctrl+K`/`Ctrl+N` search/create signals no longer replay when switching pages; quick theme toggles ignore duplicate clicks while a save is pending; remote-branch worktree creation no longer treats the derived local branch name as user-edited; branch tabs, segmented controls and radio groups support arrow/Home/End navigation.
- **Accessibility and UI details.** Toast live region is always mounted; context menus restore focus unless a modal takes over; Worktree rows no longer nest interactive buttons inside a button role; repository list buttons retain button semantics; form fields have programmatic labels; secondary text contrast is improved.

### Changed

- **Packaged smoke test is self-contained.** `test:packaged` now creates its own minimal fixture and can run without a prior E2E run.
- **CI and release hardening.** CI now packages and smoke-tests the portable app. The Release workflow separates a read-only build job from a minimal `contents: write` publish job and passes the tag through an environment variable instead of interpolating it into PowerShell.
- Backend tests remain at 52 (expanded task IPC validation) and E2E now covers the task panel flow.

## [1.2.1] — 2026-12-18

### Fixed

- **Repository removal with an unreadable worktree list.** `collectRepositoryWorktreeIds()` now aborts instead of falling back to only the main-worktree ID. When the complete worktree set cannot be scanned, `removeRepository()` rejects with `REPOSITORY_SCAN_FAILED` before any mutation, keeping the repository record, `lastRepoId` and all main/linked-worktree tasks untouched. After repository access is restored, removal succeeds and clears all associated tasks together with the repository record in one Store persist. Read-only protection, task schema and `schemaVersion` remain unchanged.
- **State read failures other than ENOENT.** `Store.load()` now enters read-only protection with a warning instead of treating an unreadable `state.json` as a first launch; the original file can no longer be overwritten with defaults.
- **Failed state writes roll back.** Task mutations are serialized and roll back their in-memory snapshot when the atomic write fails; settings, repository add/relocate/last-repository and repository removal also restore their in-memory state on write failure. The task queue preserves the existing concurrent update/delete behavior.
- **Read-only protection covers all mutating Service entry points.** Task, settings, repository, worktree, branch and log mutations now return `STATE_READ_ONLY` in protected mode; logs are not mutated in memory while protected. `Store.persist()` remains a no-op for future-schema data.
- **Prune accounting and cleanup.** Prune now compares the worktree lists before and after Git prune, cleans tasks only for records that were actually removed (including broken `.git` pointer entries), and returns the actual removed count. Locked records that survive prune keep their tasks.
- **Refresh and concurrency races.** Cancelling a refresh detaches the doomed in-flight entry so an immediate refresh starts fresh; `refreshAll` skips repositories removed mid-scan; `mapWithConcurrency` waits for in-flight work before rejecting; repository relocation/removal and task creation share the per-repository mutation lock.
- **Git error classification.** Git subprocesses force an English locale so existing failure mapping remains reliable; `removeWorktree` missing-worktree errors are matched before the generic repository-unavailable rule.
- **Security hardening.** Packaged builds ignore `VITE_DEV_SERVER_URL`; main-frame IPC also validates the sender URL; `will-redirect` is blocked unless trusted; batch launchers verify `.cmd`/`.bat` targets before invoking `cmd.exe`.
- **Windows reserved names.** Names such as `CON.txt`, `COM1.log`, `CONIN$` and `COM¹.log` are now rejected as worktree folder names.
- **UI data and focus fixes.** Settings debounce saves are flushed when leaving the page and reset cancels pending saves; warning confirmations no longer autofocus the confirm action; startup refresh uses the bounded `refreshAll` path without duplicate active-repository scans; log selection follows the active filter; clean statistics include clean locked worktrees; remote-branch merge state distinguishes unknown; branch sorting is separated from filtering; reduced-motion mode stops infinite animations.
- Backend tests extended to 52 tests, covering the removal scan-failure path, state read/write failures, refresh cancellation, concurrency settling, reserved names and the single-query task validation.

### Performance

- **Task creation validation.** `createTask()` now performs one lightweight `git worktree list` and target-directory check instead of a full repository refresh (which ran status/log for every worktree). On a local seven-worktree fixture the median time dropped from 708.9 ms to 116.8 ms (about 6.1× faster).
- Removed confirmed dead helpers, duplicate commit hash rendering and unused CSS tokens/rules; no features or compatibility paths were removed.

## [1.2.0] — 2026-12-18

_GitTree v1.2 first phase: local multi-task management backend. Electron IPC, preload and the renderer UI are intentionally unchanged; task operations are available through `Store` and `AppService` only. `schemaVersion` stays at 2._

### Added

- **Task storage operations in `Store`.** Private task collection with copy-only reads (`getTasksByWorktree`, `getTaskById`, `tasks`), add, update, delete and bulk delete for a worktree; all mutations go through the existing atomic serialized `persist()` mechanism, duplicate task IDs are rejected, and read-only protection mode returns a structured `STATE_READ_ONLY` error without touching `state.json`.
- **Task management API in `AppService`.** `listTasks`, `createTask`, `updateTask`, `updateTaskStatus`, `deleteTask` and `markTaskOpened`, with `CreateWorktreeTaskInput` / `UpdateWorktreeTaskInput` in the shared types. One worktree can own many tasks; each task belongs to exactly one worktree.
- **Task validation and timestamps.** Task creation refreshes the repository and requires an existing, non-missing worktree. Title is trimmed and limited to 1–100 characters, description to 2000 characters, status defaults to `todo`, and invalid statuses are rejected. Creation sets `createdAt`/`updatedAt`; title/description/status updates advance `updatedAt`; `markTaskOpened` only updates `lastOpenedAt`; update inputs cannot change task ID, worktree ID, `createdAt` or `lastOpenedAt`.

### Changed

- **Worktree lifecycle cleanup.** Tasks are removed only after `git worktree remove` succeeds; failed Git deletions (for example dirty or locked worktrees) keep their tasks. Prune clears tasks only for stale worktrees that are confirmed removed by a fresh worktree list after `git worktree prune`; scan failures or inaccessible repositories keep all tasks, and locked/prunable records that survive prune keep their tasks.
- **Repository removal and relocation.** Removing a repository deletes its worktree tasks and the repository record in a single persisted Store mutation; tasks of other repositories are untouched. Relocating a repository preserves all task data. Linked-worktree IDs stay stable, so tasks remain associated after relocation.
- Backend tests extended for the task backend and lifecycle behaviour (45 tests total), still using real temporary Git repositories.

## [1.1.0] — 2026-12-18

_GitTree v1.1 first phase: local Worktree task metadata data layer. Task CRUD UI, IPC endpoints and task panels are planned for later phases._

### Added

- **Worktree task metadata types.** `WorktreeTask` and `WorktreeTaskStatus` (`todo`, `in-progress`, `review`, `completed`) in the shared types, with `id`, `worktreeId`, `title`, `description`, `status`, `createdAt`, `updatedAt` and `lastOpenedAt`.
- **Persisted task storage.** `state.json` now stores a top-level `tasks: WorktreeTask[]` collection. Tasks live only in GitTree's own data file; no Git repository, `.git` metadata or worktree directory is touched.

### Changed

- **Schema version 2.** `CURRENT_SCHEMA_VERSION` is now 2. The new v1 → v2 migration adds `tasks: []`; the existing v1.0.1 data (repositories, settings, operation logs, `lastRepoId`) is preserved, and the original file is backed up as `state.backup-v1-*.json` before rewriting.
- Missing `tasks` data defaults to an empty list and never blocks existing repository/worktree features. Invalid task entries (unknown status, missing required fields, duplicate IDs) are dropped while valid tasks are kept. A non-array `tasks` field is treated as a migration failure and leaves the original file untouched in read-only protection mode.
- Backend tests extended with Worktree task types, v1.0.1 → v2 migration, fresh installs, task round-trips and task-specific migration failure cases (33 tests total).

## [1.0.1] — 2026-12-17

### Fixed

- **Minimum Git version raised to 2.36.0.** GitTree reads worktrees with `git worktree list --porcelain -z`, and `-z` was added in Git 2.36.0. The environment check, all blocking messages and the documentation now consistently require 2.36.0; older versions show the detected version and the required version, and every Git operation is blocked with a `GIT_VERSION` error instead of failing with a generic Git message.
- **Worktree scans are bounded.** A refresh now builds worktree status with at most 4 concurrent tasks, and `refreshAll()` refreshes at most 2 repositories at a time. Same-repository refreshes still share one in-flight task, and a refresh started after a mutation cancels the stale scan first.
- **Main-frame navigation whitelist.** Production only allows the bundled `dist/index.html` URL; development compares protocol, hostname and port of the Vite dev server instead of using string prefixes.
- **Persistence now migrates state files instead of assuming one layout.** `state.json` uses `schemaVersion`; legacy `{ "version": 1 }` files are backed up and rewritten in place. Failed migrations and files from newer GitTree versions are never overwritten — the original file stays untouched and the app starts in a read-only protection mode with a visible warning. Corrupt JSON is still preserved as `state.corrupt-*.json`.

### Security

- **Hardened IPC boundary.** The single `handle()` wrapper in the main process now verifies that every invocation comes from the main frame of GitTree's own window, then validates positional arguments with Zod before any business code runs. Unknown channels, wrong argument counts, unexpected object keys and wrong primitive types are rejected without coercion.
- **Production Content Security Policy.** `script-src 'self'`, `style-src 'self'`, `connect-src 'none'`, `object-src 'none'`, `frame-src 'none'`, `base-uri 'none'` and related directives are injected into production HTML; the development CSP separately permits only the local Vite HMR WebSocket and its inline refresh preamble.
- Window-open requests and `<webview>` attachment remain denied.

### Changed

- **Incremental service split (phase 1).** Pure parsing and helper code moved out of `service.ts` into `worktree-parser.ts`, `branch-parser.ts`, `git-capabilities.ts`, `path-utils.ts` and `concurrency.ts`. The public `AppService` interface is unchanged; repository/worktree/branch business-service extraction is intentionally left for a later release.
- **Automated delivery.** Added Windows CI (typecheck, backend tests, build, Electron E2E) and a tag-driven release workflow that packages the portable app, produces `GitTree-<version>-win32-x64.zip` plus a SHA256 file, and publishes a GitHub Release.
- Local packaging reuses `.deps/electron` when present and otherwise lets `@electron/packager` fetch Electron normally, so the same script works on CI.

## [1.0.0] — 2026-12-17

### Added

- Initial public release: local-first Git Worktree manager built with Electron, React and TypeScript.
- Repository management, worktree listing/creation/deletion/cleanup, branch management, status dashboard, operation logs, local settings and light/dark themes.
- Safety checks for uncommitted changes, unmerged branches, branch occupancy, locked/missing worktrees, and two-step confirmation for force operations.
- Portable Windows x64 build, automated real-Git integration tests and Playwright-driven Electron end-to-end tests.
