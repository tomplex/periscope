# periscope — notes for Claude

## What this is

A FastAPI server (`periscope/` package, `server.py` entry shim) plus a
Preact frontend (`static/src/` → committed `static/dist/app.js`) that gives a
dashboard over the host's tmux sessions. `uv run server.py` reads its
dependencies from the PEP-723 header in `server.py` and serves `static/` as-is.

Bolted on alongside the dashboard:
- **`history/`** — indexes every Claude Code conversation under
  `~/.claude/projects/` into SQLite + FTS5 (`/history`, `/api/history/*`);
  verbs and hook installation in `history/README.md`.
- **`channel_shim.py`** + `periscope/channels.py` — an in-process MCP server
  over a unix socket; each Claude pane spawns the shim, which proxies
  stdio↔socket so periscope can offer tools (`notify`, `link_pr`,
  `link_linear`, `set_name`, `spawn_claude`, …) and push notifications back
  into the pane.

## Reference docs — read BEFORE touching the area

The long-form material lives in `docs/`. Each file is the canonical account of
the failures that shaped that area; the module table below says which one
applies. Read the relevant doc before editing, not after the tests go red.

| Touching | Read first |
|---|---|
| `pids.py`, `panes.py`, `tmux_mirror.py`, `routes/ws.py`, `tmux.py`, `store.py`, `channels.py`, `prompt_spawn.py`, `tracks.py`, `routes/send.py`, `routes/pane_actions.py` | `docs/invariants.md` — 20 numbered invariants, each citing the incident (cursor-before-body, `-N` on capture-pane, `@periscope_id` by window id, rebind TTLs, session-id-first identity, `report` always lands, a remote key press re-checked against the screen and sent by `%id`, …) |
| `app.py`, `server.py`, `periscope/__init__`, anything importing `server` | `docs/architecture-notes.md` — the `server.py`/`periscope/` split invariants (no `from server import`), `_STATE` rebind, frontend migration notes |
| `open_ops.py`, `routes/open.py`, `routes/linear.py`, `branch_spawn.py`, `OpenOmnibox`, `LauncherModal`, `worktree_spawn.py` | `docs/unified-open.md` — the two open surfaces, cwd-based create-or-focus, server-side rail placement |
| the `claude` zsh wrapper, `CLAUDE_WRAPPER_PROFILE`, `ANTHROPIC_MODEL`, `--effort`, `session_status.py`, `resurrect.py` | `docs/wrapper-profiles.md` — profile/account/model are env-carried, never argv; effort is the one flag (the env var locks `/effort`) |
| `resurrect.py`, `tmux_persist.py`, `bin/periscope install-tmux` | `docs/tmux-persistence.md` — save-file rewrite, periscope-driven continuum save, healthz `resurrect` block |
| `channels.py`, `channel_shim.py`, `turns.py`, `pane_session_hook.py`, `codex_pane_session_hook.py`, `pane_permission_hook.py` | `docs/channels.md` — MCP tools, shim reconnect protocol, pane→session mapping (live sid first, `pane_sessions` fallback), the `PermissionRequest` recorder behind a banner's Allow / Deny (its match key; prints nothing, fails open) |
| `narrator.py`, `rename_ai.py`, `/api/rename`, `/api/name-pin` | `docs/narrator.md` — regeneration rules, humans win renames, name pinning |
| `launch_policy.py`, `usage.py` (`choose_launch`), `poke.py`, the spawn/resume paths in `routes/sessions.py` and `resume.py` (incl. move-account), `open_ops.py`, `channels.py`, `prompt_spawn.py`, the `spawn_model` / `spawn_account` settings, header pin pickers, `UsagePill` / `usageSummary.js` | `docs/account-routing.md` — earliest-reset routing, walls vs. session pressure, what `auto`/`default` mean, the session poke, the move-anyway override, the 💤 waste marker |
| `idle_close.py`, `closed_panes`, resume of a closed pane | `docs/superpowers/specs/2026-11-19-idle-close-design.md` — what counts as idle (never the transcript's mtime), the verdict order, the re-check before each kill, the chained pid stamp |
| `reviews.py`, `routes/reviews.py`, `static/src/review/*`, `skills/walkthrough/SKILL.md` (symlinked into each account's `skills/` by `bin/periscope install-skill`) | `docs/superpowers/specs/2026-10-26-review-walkthrough-design.md` — D1 periscope never mutates git/GitHub, D2 files under `~/.claude/reviews` with one writer per file, D6 queue sourced from `gh` with panes joined on; the walkthrough view's layout and `reviewed.json`: `docs/superpowers/specs/2026-10-29-walkthrough-two-column-design.md` |
| `static/src/critter/`, `static/src/chrome/{Tamagotchi,clawdDuty,clawdWatch,clawdClick,critters}.js*`, `GET /api/pane/work` (`turns.session_work`), `build_critters.py` | `docs/superpowers/specs/2026-12-29-critter-board-design.md` — the order of what the critter shows, which event sets off which motion, the text line; the engine is a copy of busy-clawd (`critter/engine/README.md`) |
| `src-tauri/` | `docs/tauri-shell.md` — build via `.app` not `cargo tauri dev`, webview recycling |
| `static/src/notify/`, `notifications.rs`, `tauri.js` `notify` / `onNotificationOpened` / `onNotificationAction`, `NotifySettings` | `docs/superpowers/specs/2026-10-21-native-notifications-design.md` (its revision sections first) — one pass per applied state (`stateSeq`), grace counted in passes, keys that survive a restart, webview/shell version skew; buttons: `2026-10-26-native-notifications-2b-design.md` (its "Revised in implementation (PR 2)" section first) — categories are data the webview registers, one per variant whose buttons all apply; Allow / Deny / Reply / Ask agent to fix POST to `routes/pane_actions.py`, which re-checks the pane when pressed |
| `bin/periscope update`, `updater.py`, `bin/release`, `CHANGELOG.md`, the launchd plist | `docs/updating.md` — updates target the newest release tag (never `main`'s tip), why pull+restart is not `update`, the bootout guards |
| `tests/conftest.py`, any test that touches the activity DB or spawns the shim | `docs/testing.md` — the no-leaked-thread invariant (CPython 3.14 sqlite segfault), `.venv` drift, `WORKTREES_DIR` landmine |
| `pyproject.toml` `[tool.ruff]`/`[tool.ty]`, `biome.json` | `docs/linting.md` — which rules are off and why |

## Running

```sh
uv run server.py     # http://127.0.0.1:17374/
npm install && npm run dev   # frontend HMR at http://127.0.0.1:5174/, backend on :17375
```

`npm run dev` runs `dev.sh`: `uv run server.py` + vite under one process
group (ctrl+c kills both), with `PERISCOPE_DEV=1` (uvicorn `--reload`) and
`PERISCOPE_PORT=17375` — the dev backend never reclaims prod, never binds the
MCP socket, never runs the Claude-spending activity worker (`config.is_prod()`).
Vite builds the committed `static/dist/app.js`; production serves that bundle
with no build step at boot.

## Tests

```sh
uv run pytest -q                          # full suite (~1868 tests)
uv run pytest tests/test_channel_shim.py  # shim reconnect protocol (spurious failures → `uv sync`, see docs/testing.md)
uv run pytest tests/test_tmux_mirror.py   # mirror protocol + pyte convergence oracle (real tmux on -L periscope-mirror-test)
npm test                                  # vitest over the Preact app's pure helpers (~1177 tests)
```

Tests live under `tests/` mirroring the package (`tests/test_<module>.py`,
`tests/routes/test_<route>.py`). Add cases to the existing modules — each one
tracks a regression class that has bitten repeatedly (`parse_pane` every time
Claude tweaks its TUI; the shim smoke test every SDK break). Don't open a
parallel framework.

**Tests must not spawn real background threads that touch the activity DB.**
The autouse `_no_plan_usage_refresh` fixture and `fresh_activity_db`'s
lock-held teardown enforce it; patching one call site is not enough. Details
and the segfault it prevents: `docs/testing.md`.

## Linting & type-checking

```sh
bin/check            # ruff check + ruff format --check + ty + biome, report-only — the gate is kept at ZERO violations
bin/check --fix      # ruff --fix + ruff format + biome --write, then check
```

`.pre-commit-config.yaml` runs the same (`uv tool run pre-commit install`);
`.github/workflows/ci.yml` runs it plus vitest, a `static/dist` freshness
check, and pytest on every push/PR. Python is `ruff format`ted (line-length
120); Biome is a linter only — its formatter is OFF, keeping the terse
hand-written UI style. Rule rationale: `docs/linting.md`.

## Architecture

```
browser
 ├── /            → static/index.html → Preact app (static/dist/app.js)
 │       split view (rail + detail); polls /api/state every 3s into a signals store
 │       polls /api/reviews every 10s into the `reviews` signal (header badge, queue)
 │       terminals open WS /ws/pane → xterm.js mirror of the live tmux pane
 └── /history     → static/history.html + history.js (search UI)

FastAPI (single process)
 ├── /api/*       all REST endpoints
 ├── /ws/pane     terminal bridge (capture-pane snapshot + control-mode mirror w/ reconcile frames)
 └── unix socket  /tmp/periscope-mcp.sock — in-process MCP server ← channel_shim.py (per Claude pane)
```

### Server (`periscope/` package + `server.py` shim)

`server.py` is an ~85-line shim (PEP-723 header, pidfile reclaim, signal
install, `uvicorn.run("periscope.app:app")`). **Nothing inside `periscope/`
imports from `server`** — the shim runs as `__main__`, and a second import
would double-load every global.

| Module | Role |
|---|---|
| `app.py` | `FastAPI()` + lifespan + `include_router` loop + StaticFiles (served `no-cache`, ETag-revalidated) |
| `config.py` | Cross-cutting paths + constants; `instance_file()` keeps prod/dev stores apart |
| `log.py` | Logging + `_bg` / `_task` crash wrappers — every thread/task goes through these so crashes surface |
| `pidfile.py` | Single-instance reclaim (reloader child counts as the same instance) |
| `forks.py` | Audit-hook fork counter + each poll's cost (`/api/state` `build_stats`, the resource popover's poll block; the full map on `/api/healthz`) |
| `gh.py` | Every `gh` call: token read every 10 minutes, telemetry and update check off |
| `tmux.py` / `tmux_input.py` / `tmux_mirror.py` | Subprocess wrappers / persistent control-mode input client / control-mode pane mirror with reconcile frames |
| `store.py` | `state.json` layer (`_STATE`, load/write, migrations) |
| `channels.py` | In-process MCP server + tool implementations |
| `panes.py` / `window_view.py` | `parse_pane` + spinner smoothing + focus tracking / the per-window dict the dashboard renders |
| `tracks.py` / `tabs.py` / `workspaces.py` / `projects.py` | Track registry (rail groups) / FILE-PREVIEW tabs on a pane card (not rail tabs) / legacy workspace rows / project registry |
| `worktrees.py` / `worktree_spawn.py` / `repo_locks.py` / `gitutil.py` | Worktree cache + affiliation / spawn + two-window layout / per-repo git lock + per-dir open lock / shared git helpers |
| `pids.py` | `@periscope_id` mint / stamp / rebind / resolve — pane identity |
| `session_status.py` | Authoritative Claude-session state from `<config_dir>/sessions/<pid>.json` |
| `resources.py` | Memory footprint + CPU per owner (each pane, server, webview, elsewhere) through libproc on the tick's process snapshot; `measure()` feeds `/api/state` |
| `turns.py` | Pane transcript view (`GET /api/pane/turns`) and what a session does now, for the critter (`session_work`, `GET /api/pane/work`) |
| `bg_commander.py` | Background command jobs + status sync |
| `poke.py` | Daily session poke: one Haiku message per account with a 5h limit at 08:00 so the 5h window resets ~13:00; verified, logged, prod-only |
| `idle_close.py` | Nightly close of idle Claude panes: the rules, the 04:00 sweep and its tick, the closed records' retention, the preview; prod-only, off by default |
| `backup.py` | Boot copy of `state.json` + `periscope.db` before boot deletes rows; prod-only. Recovery: `docs/tmux-persistence.md` |
| `resurrect.py` / `tmux_persist.py` | Save-file `--resume` rewrite + `save_now()` / provisioning the tmux side of continuation-over-reboot |
| `git_pr.py` / `usage.py` / `launch_policy.py` / `cost_pressure.py` | Git state + PR cache / plan usage + `choose_launch` shell / pure account-and-model routing policy / per-pane context-cost pressure |
| `narrator.py` / `rename_ai.py` | Per-pane AI status lines + divergence renames / Anthropic SDK plumbing |
| `open_ops.py` | Unified-open core (path/branch/PR descriptors → create-or-focus → rail placement); no HTTP |
| `resume.py` | Guarded Claude `--resume` path (`resume_claude`, `RESUME_SESSION`) shared by `routes/sessions.py`, `routes/linear.py`, and `channels.py` |
| `prompt_spawn.py` | Spawn Claude, agy or Codex in a tmux window with an initial prompt (addressed by `#{window_id}` across waits) |
| `branch_spawn.py` | Claude, agy or Codex with a prompt in a branch's worktree, once per (repo, branch): the spawn path and the one guard that `/api/reviews/prepare` and `/api/linear/start` share |
| `updater.py` | Self-update: newest-release check (counts + changelog notes) + detached spawn of `bin/periscope update` |
| `reviews.py` | Review walkthroughs: on-disk convention under `~/.claude/reviews/<repo>/<slug>`, GitHub-sourced queue (my PRs + review-requested, panes joined on), staleness, comments |
| `routes/*.py` | One APIRouter per file |

### Frontend (`static/src/` → `static/dist/`)

Preact + `@preact/signals`, built by Vite. **Rebuild (`npm run build`) and
commit `static/dist/` whenever `static/src/` changes** — boot has no build step.

| Area | Modules |
|---|---|
| entry / state | `main.jsx`, `store.js` (transient signals), `prefs.js` (server-prefs cache — the persistence boundary), `poll.js` (the single `/api/state` loop) |
| chrome | `chrome/{Header,FilterBar,UsagePill,ResourcePill}.jsx` (`chrome/resources.js`: the resource pill's pure formatting) |
| split view | `split/{Split,Rail,RailRows,Detail,…}.jsx` + `split/railTree.js` — the only view. Rail is TRACK-anchored: Track → (derived Branch) → Pane; branch rows are derived from live `w.branch`, not entities |
| critter | `critter/{paneWork,news,session,words,draw}.js` + `CritterScene.jsx` (what the open session does, played by the picked critter), `critter/engine/` (busy-clawd's engine), `chrome/Tamagotchi.jsx` (the button and its text line) |
| review | `review/{Walkthrough,ReviewsQueue}.jsx` + `walkthrough.js` (the PR walkthrough view, the cross-track reviews queue, their pure helpers) |
| terminal | `terminal/{Terminal,TerminalSearch}.jsx` + `terminalCore.js` (imperative xterm + `/ws/pane`) |
| overlays | `overlays/*.jsx` + `hooks/useEscape.js`; `OpenOmnibox` (⌘K) is the command palette, `open/classify.js` its pure classifier |
| notifications | `notify/{detect,copy,burst,persist}.js` (pure: what's news, its words, grouping, resume) + `notify/actions.js` (each banner category's buttons and what a press does) + `notify/feed.js` (the effect, badge, click routing); started from `Split.jsx` |
| still vanilla | `history.js` + `util.js` (the `/history` SPA), `sw.js`, `vendor/xterm.*` (replace wholesale, never edit) |

## Status-line parsing

A pane is Claude when its composer (`❯` between two full-width rules) sits at
the bottom, or `STATUS_RE` matches. The status line is whatever the user's
statusLine script prints, so `STATUS_RE` reads one script's format (context %,
model) and is optional. **If Claude changes its composer chrome every window
without that status line looks like a shell** — fix `_composer_rows` /
`_detect_composer` first when triaging that, and add a case to
`tests/test_panes.py`.

A pane is Codex or Antigravity when its process tree holds `codex` or `agy`
(`agent_processes.agent_process_for_pane`). **An Antigravity pane stuck on
`unknown` means agy redrew its composer chrome**, or that its `statusLine`
script prints more than one row: `panes.antigravity_state` reads only the
screens under `tests/fixtures/antigravity/<agy version>/`.
Capture the new screen there (`tmux capture-pane -p -e`) and add its case to
`tests/test_panes.py`. The screen stays the source: agy's own conversation
index trails it by ~30 s.

**A Codex start that fails with "took no prompt" on a signed-in Codex with no
open dialog means Codex changed its last row**: `panes.codex_composer_ready` reads the screens
under `tests/fixtures/codex/<version>/`.

## Conventions

- Comments explain *why*, not what — terse, pointing at the failure that
  motivated the code (the pipe-pane, cursor-sync, and bracketed-paste comments
  are the template).
- `uv run server.py` must keep working — dependencies stay in the PEP-723 header.
- `.env` holds the local Anthropic API key only; never commit.
- Routes report errors with `raise HTTPException(status, detail)` — never
  `return {"ok": False}`. Real status codes. `ok`, where present, means "this
  operation succeeded" — don't reuse it for batch/delivery status.
- Session/index are query params, not path segments (session names contain `/`).
- Two persistent stores (`state.json`, `periscope.db`) are read wholesale at
  boot and written wholesale — **never let two instances share one**
  (`config.instance_file()`); a running server will clobber hand edits within
  seconds, so prefer `/api/prefs/*`.

### Commit as you go — always

Every meaningful change gets its own commit, immediately. The git log IS the
audit trail: `git bisect` / one-line `git revert` are the recovery path and
both need small atomic commits. Commit straight to `main`; single-line
messages; split unrelated concerns; don't ask "should I commit?".

## Development workflow (prod + dev split)

- **Prod** — launchd (`com.tom.periscope`), port 17374, runs `main` from this
  checkout. Never edit files in the prod tree. `bin/periscope {start|stop|restart|status|tail}`.
- **Dev** — a worktree on port 17375 with its own `state-dev.json` +
  `periscope-dev.db` (seeded once from prod). Doesn't bind the MCP socket —
  Claude's channels always talk to prod.

Standard loop:

1. **Push `main` first** — `EnterWorktree` branches from `origin/main`, and
   local `main` is routinely ahead.
2. `EnterWorktree(name: …)` → `.claude/worktrees/<name>`.
3. `PERISCOPE_PORT=17375 PERISCOPE_DEV=1 uv run server.py`; edit, test at
   :17375, commit as you go; `npm run build` + commit `static/dist/` if
   `static/src/` changed.
4. `ExitWorktree(action: "keep")`, then `git merge <branch>` on `main`. The
   harness refuses `git -C ~/dev/periscope …` from inside a worktree, so the
   merge can't happen without leaving first.
5. `bin/periscope restart` — always respawns prod from `~/dev/periscope`
   (the plist pins `WorkingDirectory`); step 4 is what makes the code live
   on this machine. Other installs get it from the next release (see
   Releases).
6. `git worktree remove .claude/worktrees/<name>` + `git branch -d <branch>`
   — both refuse while anything is unmerged; that refusal is the safety
   net, don't `--force` past it.

`bin/periscope install` generates the launchd plist and loads it;
`bin/periscope update` is fast-forward to the newest release + re-provision +
restart (see `docs/updating.md` for why `git pull` + `restart` is not
equivalent).

## Releases

A release is a `vX.Y.Z` tag on `main`, and it is the only thing other installs
receive: their Update button targets the newest tag, never `main`'s tip
(`docs/updating.md`). Merging to `main` + `bin/periscope restart` updates this
machine alone.

Cut one when asked with the `release` skill (`skills/release/SKILL.md`,
linked into each account by `bin/periscope install-skill`): it drafts the
`## vX.Y.Z — YYYY-MM-DD` section at the top of `CHANGELOG.md`, waits for the
requester's OK on the notes, then runs `bin/release X.Y.Z`, which bumps the
versions, commits, tags and pushes. Done when `git ls-remote --tags origin
vX.Y.Z` prints the tag.

Feature merges leave `CHANGELOG.md` alone: it holds released sections only,
written at release time — `bin/release-notes` requires the version being cut
to be the file's first `## ` heading.
