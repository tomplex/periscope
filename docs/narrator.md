# Narrator (semantic pane status + auto-rename)

`periscope/narrator.py`, driven by the activity worker's 30s tick (prod
only). Per Claude pane: when the session JSONL changes (≥90s apart), one
Haiku call returns `{"status", "rename"}` — the status line surfaces in
the rail and detail header (`status_line`/`status_at` merged into
`/api/state` windows from the `pane_status` table); a non-null rename
applies via `tmux rename-window` with a `'rename'` activity event.

Antigravity panes go through the same pass, from a different source
(`_antigravity_source`). agy keeps no transcript periscope can read (its
conversation files are protobuf in SQLite), so the material is the pane's
screen above the composer, split by `panes.antigravity_screen`:

- **Session = the agy process** (`antigravity:<start time>`). A restarted agy
  is a fresh thread. A conversation switched inside one running agy is not:
  its goal carries until the model revises it.
- **Size = a digest of the conversation rows**, stored in `jsonl_size`. The
  progress block (spinner, step timer, task list) is left out of the digest:
  it moves every second of a turn and would regenerate a pane every interval
  whether or not the work moved. It is still sent to the model.
- **No composer on screen, no narration**: a login menu or an overlay says
  nothing about the work, and the previous line stays. Under a `statusLine`
  script, an overlay that leaves the composer on screen reads as idle and is
  narrated.

Invariants worth knowing before touching it:

- **A rejected API key turns the narrator off until a restart.** The key is
  read once at start, so after one 401 each later call would fail too. Without
  the stop, 5 panes retry every 30s and each one logs a traceback.
- **The prompt asks for shorter texts than the parser accepts.** Haiku sometimes
  goes over the length it is asked for, and the line is still good; the page clips
  or wraps it. In a sample of 240 prompts without the arc, branch and track, 8% of
  the `status` texts were over 72 characters (the longest had 90), and 16% of the
  `rail` texts were over 28 (the longest had 43). The parser takes up to 120 and 60.
  A longer `rail` is dropped. A longer `status` rejects the answer: the log gives
  the reason, the length and the first 200 characters, the pane keeps its previous
  status, and the next tick tries again.
- **Regeneration is session-id-first, size-second.** `/clear` mints a new
  smaller JSONL; a pure "grew" check would freeze the pre-clear status
  forever. Placeholder rows (`session_id` NULL, written by rename-route
  stamps) must NOT count as a session switch or they'd wipe the cooldown
  they exist to carry.
- **Humans win renames.** All three manual rename surfaces stamp
  `pane_status.renamed_at` (30-min cooldown); `seen_name` catches
  tmux-native renames; and `_generate` re-reads the live window name +
  row immediately before applying (a tick spans multi-second Haiku
  calls — the snapshot goes stale).
- **A deliberate name is PINNED, not cooled down.** `windows[pid].name_pinned`
  (state.json, `_IMMUNITY_FIELDS`) makes `narrator.is_name_pinned` return the
  `locked=True` that shuts `rename_decision` off entirely. Four writers:
  `/api/rename` (Tom typed it, including the rail's double-click), the
  `set_name` MCP tool (a pane naming itself), `spawn_claude(name=…)` (a
  lead naming its worker), and `/api/linear/start`'s `name` (another app
  naming the Claude it starts). A cooldown was the wrong shape for all of them —
  nothing re-asserts a deliberate name, so `RENAME_COOLDOWN_S` expiring
  unnoticed let the orchestrator pane drift through five generated names in
  one afternoon and put one worker on the orchestrator's own role name, so the
  dashboard misidentified both. The pin is NOT scoped to the name matching
  (the old `spawn_name` lock was): it marks the window as hand-named, so a
  later rename keeps it. Released only by `POST /api/name-pin {pinned: false}`
  — the 🔒 in the rail row's hover actions, distinct from the ★ beside it,
  which pins the tab into the rail's PINNED section and touches no name.
- **No cwd fallback** when a pane has no `pane_sessions` row — on a
  shared cwd a wrong-session status is worse than none; the hook
  self-corrects on the next prompt.
- **The lifespan tests mock `activity.run_worker`.** The real worker's
  first tick runs immediately, and in tests `PORT` defaults to 17374 — an
  unmocked worker executes a LIVE narrator tick (real Haiku, real
  renames of real windows) on every pytest run. This actually happened.
