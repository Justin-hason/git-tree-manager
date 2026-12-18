# Changelog

All notable changes to GitTree are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/) and versions use [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed

- **Repository removal with an unreadable worktree list.** `collectRepositoryWorktreeIds()` now aborts instead of falling back to only the main-worktree ID. When the complete worktree set cannot be scanned, `removeRepository()` rejects with `REPOSITORY_SCAN_FAILED` before any mutation, keeping the repository record, `lastRepoId` and all main/linked-worktree tasks untouched. After repository access is restored, removal succeeds and clears all associated tasks together with the repository record in one Store persist. Read-only protection, task schema and `schemaVersion` remain unchanged.
- Backend tests extended for the removal scan-failure path (46 tests total), using real temporary Git repositories.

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
