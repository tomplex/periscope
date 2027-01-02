"""Pane introspection: tmux window listing + Claude TUI parsing + focus
tracking + spinner/agent smoothing.

The smoothing dicts (`_spinner_last_seen`, `_agent_last_seen`) absorb
single-frame capture-pane glitches so the dashboard's "thinking"
indicator and agent classification don't flicker. The focus dicts
(`_focused_at`, `_acted_at`, etc.) drive the stream view's recency
ordering.
"""

import hashlib
import re
import time
from itertools import dropwhile

from periscope import tmux
from periscope.config import AGY_EFFORT_LEVELS, INPUT_CTL_SESSION
from periscope.tmux import _ANSI_SGR_RE

# Server-tracked "last user-focused" per target.
# Tmux's window_activity bumps on any output (Claude streaming, build logs, dev
# servers, etc), which surprises users expecting "last accessed" semantics.
# We instead record when each window most recently became the active window in
# its session, plus any time the user acts on it via the dashboard.
_focused_at: dict[str, int] = {}
# `_acted_at` is a *user-action-only* recency stamp. Unlike `_focused_at` it
# does NOT bump on tmux active-window changes (which fire when Tom switches
# between sessions in his terminal, not when he engages a window via the
# periscope UI). The grid view's within-session card sort and the stream view
# both order by this. Bumped from the periscope-side handlers only:
#   - /ws/pane WS-connect (modal-open is the canonical "opened in periscope")
#   - /api/send, /api/paste-image, /api/rename
#   - /api/open, /api/window/new (creation through periscope)
# In-memory cache only; the persistent counterpart lives in
# _STATE["windows"][pid]["acked_at"] and is the source of truth for the
# done-vs-idle split (see /api/state). Reset on process restart; the
# persisted value carries forward.
_acted_at: dict[str, int] = {}
# When the parser observed a working/needs-input → idle transition, stamped
# `now`. Paired with `_acted_at` to split idle into "done" (Claude finished
# something the user hasn't acknowledged) vs "idle" (acknowledged or never
# busy). Persisted alongside acked_at under each pid's state.json entry.
_completed_at: dict[str, int] = {}
# Previous parsed state per pid, used to detect the working/needs-input →
# idle edge that drives `_completed_at`. Keyed by pid (not target) so a
# session rename doesn't lose the prior state and refire the transition.
_prev_state: dict[str, str | None] = {}
# When the pane entered needs-input, stamped on that edge and cleared when it
# leaves. Keyed by pid like `_prev_state`. Published as `needs_since` so a
# question's age survives a browser reload (the rail's wait colours, 10 minutes in).
# Persisted per pid too (window_view): a restart that re-stamped a pane still
# waiting gave it a new episode, and the native banner keyed on it replayed.
_needs_since: dict[str, int] = {}
# Structured-agent transition baselines.  Unlike `_prev_state`, these carry
# session/turn identity so an idle edge from a different turn can never finish
# stale work.  Values are (provider, session_id, turn_id, state).
_agent_transition_baseline: dict[str, tuple[str, str, str, str]] = {}
_active_per_session: dict[str, str] = {}

# Per-target spinner hysteresis. Tmux capture-pane occasionally catches Claude's
# TUI mid-redraw, dropping the spinner line for one cycle even when Claude is
# still working. We remember the last positive detection per target and treat
# it as sticky for SPINNER_GRACE_S so cards + modal subtitles don't flicker.
_spinner_last_seen: dict[str, tuple[str, float]] = {}
SPINNER_GRACE_S = 4.0

# Per-target "is this a Claude pane" stickiness. Detection is via CC's
# composer or STATUS_RE (parse_pane), but CC's interactive dialogs (e.g.
# AskUserQuestion) take over the screen and temporarily hide that line — we
# don't want the card to flip back to "shell" while the user is mid-prompt.
_agent_last_seen: dict[str, tuple[str, float]] = {}
AGENT_STICKY_S = 120.0


def smooth_spinner(target: str, current: str | None) -> str | None:
    """Side effect: records/expires this target's entry in `_spinner_last_seen`
    for hysteresis — not idempotent, repeated same-arg calls can differ."""
    now = time.time()
    if current:
        _spinner_last_seen[target] = (current, now)
        return current
    last = _spinner_last_seen.get(target)
    if last and now - last[1] < SPINNER_GRACE_S:
        return last[0]
    _spinner_last_seen.pop(target, None)
    return None


def smooth_agent(pane_id: str, current: str | None) -> str | None:
    """Smooth transient agent-detection gaps for one stable tmux pane.

    A positive detection always wins, including a provider change. Missing
    detection retains the last provider briefly while dialogs/redraws hide
    identifying UI.
    """
    now = time.time()
    if current:
        _agent_last_seen[pane_id] = (current, now)
        return current
    last = _agent_last_seen.get(pane_id)
    if last and now - last[1] < AGENT_STICKY_S:
        return last[0]
    _agent_last_seen.pop(pane_id, None)
    return None


def forget_agent(pane_id: str, agent: str | None = None) -> None:
    """Drop sticky identity, optionally only when it belongs to ``agent``."""
    last = _agent_last_seen.get(pane_id)
    if last and (agent is None or last[0] == agent):
        _agent_last_seen.pop(pane_id, None)


def smooth_parsed(*, pane_id: str, parsed: dict) -> dict:
    """Apply the shared pane normalization ladder in-place."""
    parsed["spinner"] = smooth_spinner(pane_id, parsed.get("spinner"))
    parsed["agent"] = smooth_agent(pane_id, parsed.get("agent"))
    if not parsed["agent"]:
        # Preserve capture errors so _view_cache never freezes a failed capture
        # as a quiet shell and the frontend can label it unknown with w.error.
        if parsed.get("state") != "error":
            parsed["state"] = "shell"
    elif parsed.get("state") in ("shell", "error"):
        # Sticky agent identity survived a capture error or an unrecognized
        # screen (no composer/status): state is unknown, never shell/idle.
        parsed["state"] = "unknown"
    if parsed.get("agent") and parsed.get("spinner") and parsed.get("state") not in ("working", "needs-input"):
        parsed["state"] = "working"
    return parsed


def note_focus(target: str) -> None:
    _focused_at[target] = int(time.time())


def note_action(target: str) -> None:
    """Stamp a periscope-side user action. Separate from `note_focus`: the
    stream view orders by *only* actions the user took through periscope,
    not tmux activity. Callers that bump focus due to a user action should
    bump both; tmux-derived bumps go through `note_focus` alone."""
    _acted_at[target] = int(time.time())


def drop_target_focus(target: str) -> None:
    """Drop a single window target's focus/acted bookkeeping. Shared by every
    per-target kill site (session_delete, cleanup_archive, window_move,
    window_delete) so the per-target cleanup rule lives in one place — a
    per-session prefix sweep would wipe a surviving workspace-tagged pane's
    state still living in that session."""
    _focused_at.pop(target, None)
    _acted_at.pop(target, None)


def update_focus_from_windows(windows: list[dict]) -> None:
    """Walk the freshly-listed windows and stamp focus times when the active
    window for a session changes."""
    by_session_active: dict[str, str] = {}
    for w in windows:
        if w.get("active"):
            by_session_active[w["session"]] = f"{w['session']}:{w['index']}"
    for session, target in by_session_active.items():
        prev = _active_per_session.get(session)
        if prev != target or target not in _focused_at:
            note_focus(target)
            _active_per_session[session] = target


def record_state_transition(pid: str, target: str, state: str | None, now_ts: int, persisted_since: int = 0) -> None:
    """Record this poll's parsed `state` for `pid`. On a working/needs-input
    → idle edge, stamp `target`'s completed-at to `now_ts` — the signal that
    Claude finished something the user hasn't acknowledged. No-op when `pid`
    is empty. Lets window_view drive the done-vs-idle edge without touching
    `_prev_state` / `_completed_at` directly. `persisted_since` is the
    needs-input stamp state.json holds for `pid`: a pane first sighted
    waiting by this process continues that episode rather than starting one."""
    if not pid:
        return
    prev = _prev_state.get(pid)
    if prev in ("working", "needs-input") and state == "idle":
        _completed_at[target] = now_ts
    if state == "needs-input":
        _needs_since.setdefault(pid, persisted_since if prev is None and persisted_since else now_ts)
    else:
        _needs_since.pop(pid, None)
    _prev_state[pid] = state


def needs_since_for(pid: str) -> int:
    """When `pid` entered needs-input, or 0 when it isn't waiting."""
    return _needs_since.get(pid, 0)


def record_agent_state_transition(
    pid: str,
    target: str,
    *,
    provider: str,
    session_id: str,
    turn_id: str,
    state: str,
    now_ts: int,
) -> None:
    """Record a *valid* structured agent observation.

    Completion requires exact provider/session/turn continuity.  Callers must
    not invoke this for unknown evidence; preserving the last valid baseline
    across a temporary evidence gap is what permits a later same-turn idle
    edge without allowing the gap itself to synthesize completion.
    """
    if not pid or state not in {"working", "idle"}:
        return
    identity = (provider, session_id, turn_id)
    prev = _agent_transition_baseline.get(pid)
    if prev and prev[:3] == identity and prev[3] == "working" and state == "idle":
        _completed_at[target] = now_ts
    _agent_transition_baseline[pid] = (*identity, state)


def clear_agent_state_transition(pid: str) -> None:
    """Forget structured transition state when pane/agent identity ends."""
    if pid:
        _agent_transition_baseline.pop(pid, None)


def recency_stamps_for(target: str) -> dict:
    """In-memory focus / action / completion stamps for `target` — each 0
    when never observed in this process. The persisted counterparts live in
    state.json under the window's pid."""
    return {
        "focused_at": _focused_at.get(target, 0),
        "acted_at": _acted_at.get(target, 0),
        "completed_at": _completed_at.get(target, 0),
    }


# One statusLine script's output — primary source for context % and model when
# present. Other scripts' (or none) fall back to the composer for Claude
# detection (THI-434) and to the cached transcript for context % and model
# (usage.annotate_cost_pressure / activity._worker_tick, THI-437):
#   "  24% | ↑235k ↓479 | $17.04 | Opus 4.7 (1M context)"
STATUS_RE = re.compile(r"^\s*(?P<context>\d+)%\s*\|\s*↑\S+\s+↓\S+\s*\|\s*\$[\d.,]+\s*\|\s*(?P<model>.+?)\s*$")

# Branch / PR / CI used to come from a custom statusline rendered in the line
# above STATUS_RE. We now pull those from the pane's cwd directly (git +
# `gh pr list`), independent of any statusline customization.

# Active-op detection — two patterns covering the variations Claude Code's
# TUI shows for a running operation. Both are used with `.match()` so the
# spinner glyph must be at line start (after optional indent); this rejects
# prose embeds where a previous response or user message quotes the marker
# mid-sentence.
#
# An active marker is always `<non-ASCII glyph> <verb-phrase>` followed by
# either a trailing `…`, a `(timing/tokens)` parenthetical, or both.
# Glyph enumeration is intentionally avoided (Claude rotates through
# ✻ ✶ ✷ ✳ ✦ ⏺ … and adds new ones over time) — `[^\x00-\x7f]` matches any.
#
# SPINNER_RE handles the ellipsis form, single- OR multi-word phrase:
#   "✻ Envisioning…"
#   "✳ Wiring resolve_pids into endpoints…(910m 2 · ↓ 14.78 tokens · ...)"
# The phrase character class excludes `(` so it can't grow into parens —
# without that, tool-call headers like `⏺ Bash(cd /Users/tom/… --skip-glo…)`
# would match (the `…` inside the bash invocation isn't an active marker).
SPINNER_RE = re.compile(r"^\s*[^\x00-\x7f]\s+(?P<phrase>[^(\n…]+?)…")

# ACTIVE_OP_RE handles the parens form (no trailing `…`):
#   "● Bootstrapping packages (7m 29s · ↑ 22.1k tokens · thought for 2s)"
# The `↑/↓ Nk tokens` is the live uplink/downlink meter — present only while
# the op is running. Completion drops the arrow (`Done (5 tool uses · 25.5k
# tokens · 21s)`), so completed lines don't match. Distinguishable from
# STATUS_RE because the status line has both arrows on the same line, no
# `tokens` word, and no parens around the metering.
ACTIVE_OP_RE = re.compile(r"^\s*[^\x00-\x7f]\s+\S+.*\([^)]*[↑↓]\s*[\d.]+\w*\s+tokens[^)]*\)")

# Past-tense indicator: when Claude finishes a thinking phase, the spinner
# line transforms from `<glyph> Verbing…` into `<glyph> Verb-past for Xs`
# (e.g. `Cooked for 3m 42s`, `Brewed for 31s`, `Thought for 10s`). Same glyph
# rotation, different verb form.
#
# Used as a positional "stop searching" boundary: when iterating from the
# bottom, hitting this line before any active marker means Claude is idle
# and any active-marker-shape lines higher up are stale (from scrollback,
# or from the assistant's own response quoting the marker form verbatim in
# code blocks). The shape is specific enough — `<glyph> <Verb-past> for
# <digits><h|m|s>` — that prose embeds are very unlikely to match.
IDLE_INDICATOR_RE = re.compile(r"^\s*[^\x00-\x7f]\s+(?:\w+ed|Thought)\s+for\s+\d+\s*[hms]")

# Pull out a verb-shaped word for the card label (`envisioning…`,
# `planning…`). Falls back to the first word if there's no clean verb.
SPINNER_VERB_RE = re.compile(r"\b([A-Z]\w+(?:ing|ed))\b")

# Needs-input: the numbered-choice permission dialog. `❯ 1.` plus the
# "Esc to cancel" footer is Claude-Code-specific; either alone false-positives
# (shells use ❯ as a prompt; "Esc to cancel" appears in transient toasts).
# Claude's choice dialogs always render a single footer line that combines
# navigation hints with the cancel marker — e.g. one of:
#   "Enter to select · Esc to cancel"
#   "Enter to select · ↑/↓ to navigate · Esc to cancel"
#   "Submit · Esc to cancel"
# Matching the whole footer pattern on a single line is much more specific
# than scanning for the marker and a numbered option anywhere in the tail:
# prose responses (or shell output) that happen to mention both in different
# places will no longer false-positive. The dialog's options can sit far
# above the footer, so we don't need to find them — the footer is sufficient.
NEEDS_INPUT_FOOTER_RE = re.compile(
    r"(?:Enter\s+to\s+\w+|↑/↓|Submit\b).*Esc\s+to\s+cancel",
)

# A permission dialog (Bash, Write, Edit, …), which a native banner's Allow
# answers by sending `1` (routes/pane_actions.py): a wrong match approves the
# wrong request, so every rule below fails closed. Its footer, "Esc to cancel ·
# Tab to amend" in 2.1.280, is outside NEEDS_INPUT_FOOTER_RE's family, so it's
# known by its own shape (parse_permission_dialog).
PERMISSION_QUESTION_RE = re.compile(r"^\s*Do you want to .+\?\s*$")
# ❯ is the cursor; the user may have moved it off option 1.
PERMISSION_YES_RE = re.compile(r"^\s*(?:❯\s*)?1\.\s+Yes\b")
DIALOG_CANCEL_RE = re.compile(r"\bEsc\s+to\s+cancel\b")
# The full-width rule Claude draws above the dialog, at column 0: a reply's hr
# is indented under its ⏺, a command's line under its gutter.
DIALOG_RULE_RE = re.compile(r"^─{20,}\s*$")
# A file tool's question names its path, relative to the cwd.
_SHOWN_PATH_RE = re.compile(r"^\s*Do you want to (?:create|overwrite|make this edit to) (.+?)\?\s*$")
# A turn, a finished spinner, a tool result: scrollback, never dialog. The
# search for the rule stops at one, so a rule-less screen can't pull the
# `⏺ Bash(…)` above it into the "dialog".
_SCROLLBACK_RE = re.compile(r"^\s*[⏺✻⎿]")
# Non-empty rows the question can sit above the footer: the options wrap
# (Bash's "always allow access to <dir>" does), but not past this.
_QUESTION_REACH = 16
# Non-empty rows option `1.` can sit above a choice/AskUserQuestion footer:
# four options with descriptions wrap taller than a permission prompt.
_CHOICE_REACH = 24
_CHOICE_OPT1_RE = re.compile(r"^\s*(?:❯\s*)?1\.\s+")
# AskUserQuestion tab strip above the question (`☐ Database`, `← ☐ Q1 ☑ Q2 →`).
_CHOICE_TAB_RE = re.compile(r"^\s*[☐☑✔←→]")
_QUESTION_CHARS = 300
# Rows the rule can sit above the question. A taller dialog (a long heredoc,
# a big preview) gets no Allow: a 409 that reveals the pane.
_RULE_REACH = 60
# Tools whose dialog Allow can verify (dialog_matches). Mirrors
# pane_permission_hook.VERIFIABLE_TOOLS: the hook runs on bare python3 and
# can't import this.
VERIFIABLE_TOOLS = ("Bash", "Edit", "Write")
_FILE_HEADERS = {"Write": ("Create file", "Overwrite file"), "Edit": ("Edit file",)}
# A Bash dialog's command and description sit at this indent or deeper. A
# leading Tip row sits at less, and a pane under ~84 columns wraps it onto a
# second shallow row that no `Tip:` test would catch. Without a leading Tip,
# a shallow row above the command is unknown chrome and stays in the block.
_COMMAND_INDENT = 3
# Rows Claude draws below a Bash dialog's description, shallower than the
# command: "This command requires approval" sits there for `python3 -c …`
# (tests/fixtures/permission_dialogs/bash_requires_approval.txt), and counted
# into the block it made every such Allow a 409. Only these exact rows, only
# at the block's end, are skipped; any other shallow row there stays in the
# block, so unknown chrome still fails closed.
_TRAILING_CHROME = frozenset({"This command requires approval"})
# A multi-line command's `│ ` gutter; a blank command line leaves a bare `│`.
_GUTTER_RE = re.compile(r"^│(?=\s|$)")
# Mirrors pane_permission_hook._HIDDEN_RE (a test pins the two): the hook
# strips bidi, zero-width and other invisible controls from its key, so the
# screen side strips the same set. Escapes, never raw characters (trojan source).
_HIDDEN_RE = re.compile("[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]")
_WS_RE = re.compile(r"\s+")
# Every CSI (colon-form SGR included) and OSC (OSC 8 hyperlinks included).
# capture() keeps escapes (-e), and _ANSI_SGR_RE's `[\d;]*m` leaves a
# `\x1b[4:3m` on ❯ or a linkified path in place, breaking the line's shape.
_ESCAPE_RE = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)")

RECAP_RE = re.compile(r"※ recap:\s*(?P<text>.+?)(?=\n\s*[─❯]|\Z)", re.DOTALL)
PROMPT_LINE_RE = re.compile(r"^❯\s*(?P<input>.*)$")

# Tool-call header in scrollback: `<glyph> Word(args)`. Used as one of
# three "Claude started a new turn after this past-tense indicator" signals
# in the question-mark needs-input detection. Distinguished from spinner /
# active-op / prose by the no-space-before-`(` pattern.
TOOL_CALL_RE = re.compile(r"^[^\x00-\x7f]\s+\w+\(")

# A tool result (`⎿ …`). An API error is a tool result (rate limit) or an
# assistant `⏺` line (stream cut, THI-436). A collapsed tool group
# (`  Called fdy 6 times (ctrl+o to expand)`) prints no `⎿` (THI-455); its
# capital excludes a result's `… +3 lines` row and `› Message from @…`.
TOOL_RESULT_RE = re.compile(r"^\s*⎿\s+")
API_ERROR_RE = re.compile(r"^\s*[⎿⏺]\s+API Error:(?:\s+(?:HTTP\s+)?(?P<code>[45]\d{2})\b)?")
COLLAPSED_TOOL_GROUP_RE = re.compile(r"^\s+[A-Z]\w* .*\(ctrl\+o to expand\)\s*$")


def all_pane_ids() -> set[str]:
    """Every live pane id across all sessions, from the poll's list-panes
    snapshot. `list_windows` keeps one pane per window (the active one), so a
    split window's background panes are invisible to it; channel-alert GC keys
    on pane id, so using the window set there would delete a background Claude
    pane's alerts every poll. This is the full set."""
    return {p["pane_id"] for p in tmux.panes_snapshot()}


def list_windows() -> list[dict]:
    """One row per window, read off its active pane — the pane `pane_*`
    resolves against in `list-windows` — from a FRESH `list-panes -a`: callers
    that just created or stamped a window read it back at once, so this never
    serves the snapshot. The call replaces the snapshot that all_pane_ids and
    session_status read for the rest of the poll."""
    rows = []
    for p in tmux.list_panes():
        # One row per window: its active pane. Hide periscope's internal
        # session from every caller — the control-mode input client's session
        # is scaffolding, not user-visible tmux state.
        if p["pane_active"] != "1" or p["session_name"] == INPUT_CTL_SESSION:
            continue
        rows.append(
            {
                "session": p["session_name"],
                "index": int(p["window_index"]),
                "name": p["window_name"],
                "active": p["window_active"] == "1",
                # The active pane's cwd.
                "cwd": p["pane_current_path"],
                # Empty for unmanaged windows — `resolve_pids` mints one on
                # first sighting and stamps it onto the window.
                "pid_raw": p["@periscope_id"],
                # pane_id (%N) is tmux's stable handle for the active pane within
                # the current server lifetime — the addressing key for channel pushes.
                "pane_id": p["pane_id"],
                # window_activity is tmux's last-output timestamp. Used ONLY as a
                # skip-recapture hint in window_view; it must NEVER feed focus
                # (invariant #1 — focus is keyed on window_active above).
                "activity": int(p["window_activity"] or 0),
                # window_id (@N) is tmux's stable handle for the WINDOW. Unlike
                # session:index it survives move-window/renumbering, so it is the
                # only safe target for writing @periscope_id back (see pids._resolve_one).
                "window_id": p["window_id"],
                "pane_pid": p["pane_pid"],
                "current_command": p["pane_current_command"],
                # "<epoch> <dir>" on windows an open created (pids.stamp_options);
                # open_ops trusts it over the live cwd while the pane is fresh.
                "opened": p["@periscope_opened"],
                "panes": int(p["window_panes"] or 0),
            }
        )
    return rows


# ── parse_pane: per-signal detectors + orchestrator ─────────────────────
# parse_pane runs eight independent passes over a pane's captured buffer,
# then resolves a single state. Each pass is its own `_detect_*` helper so
# the next "Claude tweaked its TUI" fix lands in one named place; parse_pane
# itself is just the orchestration + the state-priority ladder.


def _split_buffers(content: str) -> tuple[list[str], list[str], list[str]]:
    """Split capture() output into (raw_rows, plain_rows, lines).

    `content` includes escape sequences (capture -e). `raw_rows` keeps
    them — the prompt-line ghost-text check needs the fg-color info to tell
    real input from Claude's greyed-out suggestion. `plain_rows` strips
    them, OSC 8 hyperlinks included (a linkified ticket reached the done
    banner as `\\x1b]8;id=…`, THI-416); `lines` is the non-empty plain rows.
    """
    raw_rows = content.rstrip("\n").split("\n")
    plain_rows = [_strip_escapes(row) for row in raw_rows]
    lines = [p for p in plain_rows if p.strip() != ""]
    return raw_rows, plain_rows, lines


def _is_chrome_line(line: str) -> bool:
    """True if `line` is Claude-TUI chrome rather than real content:
      ─ / ❯ / ⏵     separator, empty prompt, auto-mode footer hint
      STATUS_RE      `XX% | ↑Nk ↓N | $cost | model` status line
      title bar      `<repo> | <branch> | <diff> | github.com/<path>…`
                     (Claude Code renders this inline above the convo)
      SPINNER/ACTIVE active spinner line — the verb is already the card's
                     state label, so re-rendering it as a snippet is noise
    Used to walk past chrome when hunting the closest real content line.
    """
    s = line.strip()
    if s.startswith(("─", "❯", "⏵")):
        return True
    if STATUS_RE.match(line):
        return True
    if "github.com/" in line and line.count("|") >= 3:
        return True
    return bool(SPINNER_RE.match(line) or ACTIVE_OP_RE.match(line))


def _detect_status(lines: list[str]) -> dict | None:
    """Claude Code's bottom status line ("X% | ↑n ↓n | $cost | model"),
    searched in the last 4 non-empty lines. Its presence signals "this is
    a Claude pane" (as does the composer, _detect_composer) and yields the
    context+model fields. Returns the regex groupdict, or None if absent.

    Branch/PR/CI used to be parsed from a custom statusline rendered above
    this — periscope now derives them from the pane's cwd via git/gh.
    """
    for line in reversed(lines[-4:]):
        m = STATUS_RE.match(line)
        if m:
            return m.groupdict()
    return None


def _detect_spinner(lines: list[str]) -> str | None:
    """Active-operation verb for the card label, or None when idle.

    Scans the last 15 lines bottom-up; whichever signal is closest to the
    prompt wins. IDLE_INDICATOR_RE (past-tense `✻ Brewed for Xs`) stops the
    search so stale/quoted markers higher up (scrollback, or the assistant
    quoting the marker form in a code block) don't false-positive. Verb
    extraction falls back to "working" when there's no clean
    [A-Z]\\w+(ing|ed) match — a phrase like "3 reasons why" used to surface
    "3…" via a first-word fallback, which was uninformative noise.
    """
    for line in reversed(lines[-15:]):
        if IDLE_INDICATOR_RE.match(line):
            break
        m = SPINNER_RE.match(line)
        if m:
            phrase = m.group("phrase").strip()
            vm = SPINNER_VERB_RE.search(phrase)
            return vm.group(1) if vm else "working"
        if ACTIVE_OP_RE.match(line):
            vm = SPINNER_VERB_RE.search(line)
            return vm.group(1) if vm else "working"
    return None


def _detect_needs_input(lines: list[str]) -> bool:
    """True when Claude's numbered-choice permission-dialog footer is in
    the last few lines. The footer is a single line at the bottom while a
    dialog is active; restricting to a tight tail avoids matching prose
    that merely discusses dialog UI.
    """
    return any(NEEDS_INPUT_FOOTER_RE.search(line) for line in lines[-5:])


def _strip_escapes(text: str) -> str:
    return _ESCAPE_RE.sub("", text)


def _squash(text: str) -> str:
    """All whitespace and hidden controls removed, as for the hook's match
    key: a long command wraps mid-word onto an indented row, so only a
    whitespace-free compare survives the wrap."""
    return _WS_RE.sub("", _HIDDEN_RE.sub("", text))


def _bash_key(squashed: str) -> str:
    # The hook keys a digest, so the WHOLE command never sits in the key:
    # commands carry tokens, and periscope.db is 0644. Its display summary
    # still holds the head and tail (pane_permission_hook.match_key).
    return "sha256:" + hashlib.sha256(squashed.encode()).hexdigest()


def _is_shallow(row: str) -> bool:
    """Indented less than a Bash dialog's command and description."""
    return len(row) - len(row.lstrip()) < _COMMAND_INDENT


def _find_dialog_rule(rows: list[str], anchor: int) -> int | None:
    """Row index of the column-0 dialog rule above `anchor` within
    `_RULE_REACH` rows, stopping at any scrollback marker."""
    for i in range(anchor - 1, max(anchor - 1 - _RULE_REACH, -1), -1):
        if DIALOG_RULE_RE.match(rows[i]):
            return i
        if _SCROLLBACK_RE.match(rows[i]):
            return None
    return None


def parse_permission_dialog(content: str) -> dict | None:
    """The permission dialog ending a capture, or None. Returns its `text`
    (header row to footer row), `header` ("Bash command", "Create file", …),
    `body` (the non-empty rows between header and question),
    `question`, and `shown_path` (a file tool's question path, else None).

    Read bottom up, each step failing closed:
    - the footer is the LAST line and matches `Esc to cancel`, but not
      AskUserQuestion's "Enter to select · … · Esc to cancel", whose
      "Do you want to …?" + `❯ 1. Yes` otherwise pass for a permission dialog;
    - the nearest question above it has `1. Yes` right under it;
    - the full-width rule is above that, with no scrollback in between. The
      rule bounds the body: the scrollback's `⏺ Bash(touch probe.txt)` quotes
      a command too, and must never vouch for a different dialog."""
    rows = [row.rstrip() for row in _strip_escapes(content).split("\n")]
    filled = [i for i, row in enumerate(rows) if row.strip()]
    if not filled:
        return None
    footer = filled[-1]
    if not DIALOG_CANCEL_RE.search(rows[footer]) or NEEDS_INPUT_FOOTER_RE.search(rows[footer]):
        return None
    question = None
    for i in reversed(filled[-1 - _QUESTION_REACH : -1]):
        if PERMISSION_QUESTION_RE.match(rows[i]):
            question = i
            break
        if DIALOG_RULE_RE.match(rows[i]) or _SCROLLBACK_RE.match(rows[i]):
            return None
    if question is None or not PERMISSION_YES_RE.match(rows[question + 1]):
        return None
    rule = _find_dialog_rule(rows, question)
    if rule is None:
        return None
    inner = [i for i in filled if rule < i < question]
    if not inner:
        return None
    shown = _SHOWN_PATH_RE.match(rows[question])
    return {
        "text": "\n".join(rows[i] for i in filled if rule < i <= footer),
        "header": rows[inner[0]].strip(),
        "body": [rows[i] for i in inner[1:]],
        "question": rows[question].strip(),
        "shown_path": shown.group(1) if shown else None,
    }


def permission_dialog(content: str) -> str | None:
    """The permission dialog ending a capture, as its text from header to
    footer, or None (parse_permission_dialog)."""
    parsed = parse_permission_dialog(content)
    return parsed["text"] if parsed else None


def _extract_choice_question(plain_rows: list[str]) -> str | None:
    """The verbatim question shown in an AskUserQuestion / numbered-choice
    dialog ending `plain_rows`, or None.

    Bounded strictly between the column-0 dialog rule above and option `1.`
    below, skipping AskUserQuestion's tab strip (`☐ …`) and chrome rows so
    scrollback or footer lines can never leak through."""
    rows = [row.rstrip() for row in plain_rows]
    filled = [i for i, row in enumerate(rows) if row.strip()]
    if not filled:
        return None
    footer = next((i for i in reversed(filled[-5:]) if NEEDS_INPUT_FOOTER_RE.search(rows[i])), None)
    if footer is None:
        return None
    footer_pos = filled.index(footer)
    opt1 = None
    for i in reversed(filled[max(0, footer_pos - _CHOICE_REACH) : footer_pos]):
        if _CHOICE_OPT1_RE.match(rows[i]):
            opt1 = i
            break
        if DIALOG_RULE_RE.match(rows[i]) or _SCROLLBACK_RE.match(rows[i]):
            return None
    if opt1 is None:
        return None
    rule = _find_dialog_rule(rows, opt1)
    if rule is None:
        return None
    parts = [
        rows[i].strip()
        for i in filled
        if rule < i < opt1
        and not _CHOICE_TAB_RE.match(rows[i])
        and not _is_chrome_line(rows[i])
        and not _is_turn_chrome(rows[i])
    ]
    if not parts:
        return None
    return " ".join(" ".join(parts).split())[:_QUESTION_CHARS] or None


def dialog_matches(parsed: dict | None, tool: str, match_key: str | None) -> bool:
    """Whether a parsed permission dialog asks exactly what the hook recorded
    (pane_permission_hook.match_key), so Allow's `1` approves that request
    and no other. No key, or a tool whose dialog isn't verified (NotebookEdit,
    WebFetch, MCP tools, …), never matches.

    Bash: the digest of the command + description block, gutter and
    whitespace squashed, EQUALS the key. The block starts after a leading Tip
    and its wrap, at the first row that isn't shallow, and ends before any
    shallow `_TRAILING_CHROME` rows at its foot. Never a prefix or a
    substring: `git push origin main` vouched for `… --force`, two `cd <repo>
    && …` share their first 40 characters, and every `python3 - <<'EOF'` its
    first line.
    Accepted limit: squashing loses whitespace-only differences and the
    command/description boundary (`rm -rf / tmp/x` squashes as `rm -rf
    /tmp/x`), which the wrapped screen can't recover; the single-row rule and
    the request id narrow it.
    Write / Edit: the header names the tool, and the question's path is a
    `/`-boundary suffix of the absolute key (the dialog shows it relative to
    the cwd); the boundary stops `notes.md` vouching for `old-notes.md`. The
    body (a preview, a diff) is never consulted: it can mention any file.
    Accepted limits: a file tool matches by FILE, not by change, so two
    pending edits to one file are interchangeable (the banner's consent is
    file-level); and a relative path is suffix-matched, so a cwd change
    within one wait could pair a stale row with a same-named file elsewhere
    (that takes a hook miss, a cd and a same name in one needs-input
    episode)."""
    if not (parsed and isinstance(match_key, str) and match_key and tool in VERIFIABLE_TOOLS):
        return False
    if tool == "Bash":
        if parsed["header"] != "Bash command":
            return False
        rows = parsed["body"]
        if rows and rows[0].lstrip().startswith("Tip:"):
            rows = list(dropwhile(_is_shallow, rows))
        while rows and _is_shallow(rows[-1]) and rows[-1].strip() in _TRAILING_CHROME:
            rows = rows[:-1]
        block = "".join(_GUTTER_RE.sub("", row.lstrip()) for row in rows)
        return _bash_key(_squash(block)) == match_key
    shown = parsed["shown_path"]
    return parsed["header"] in _FILE_HEADERS[tool] and bool(shown) and ("/" + match_key).endswith("/" + shown)


def dialog_open(content: str) -> bool:
    """Whether a Claude dialog may be up in a capture. Text typed into one
    picks an option — `1 sounds good` + Enter answers "Yes" — so POST
    /api/pane/reply refuses while one is open. Fails closed: an `Esc to
    cancel` anywhere in the last three lines counts, so a dialog
    parse_permission_dialog can't read (its question wrapped in a narrow
    pane, a new footer) still blocks a reply. A false positive only costs a
    409 that reveals the pane."""
    lines = [row for row in _strip_escapes(content).split("\n") if row.strip()]
    return (
        _detect_needs_input(lines)
        or parse_permission_dialog(content) is not None
        or any(DIALOG_CANCEL_RE.search(line) for line in lines[-3:])
    )


_SGR_SPLIT_RE = re.compile(r"(\x1b\[[0-9;]*m)")
# Ghost suggestions are drawn dim, bright-black, or a mid grey: 256-color
# ramp entries 238-247 (levels 68-158), or an RGB grey of 64-160. Anything
# else after the prompt is treated as typed, a near-black grey included: that
# is a draft in a dark theme's text colour, and reading a draft as a
# suggestion lets a send be appended to it and submitted with it.
_GHOST_FLOOR = 64
_GHOST_256 = frozenset({8, *range(238, 248)})


def _sgr_fg(params: list[str], fg: tuple | None, dim: bool) -> tuple[tuple | None, bool]:
    """Apply one SGR sequence's params to the (fg, dim) state."""
    i = 0
    while i < len(params):
        p = params[i] or "0"
        if p == "0":
            fg, dim = None, False
        elif p == "2":
            dim = True
        elif p == "22":
            dim = False
        elif p == "39":
            fg = None
        elif p in ("38", "48"):
            mode = params[i + 1] if i + 1 < len(params) else ""
            n = 1 if mode == "5" else 3 if mode == "2" else 0
            args = params[i + 2 : i + 2 + n]
            if p == "38" and len(args) == n and n and all(a.isdigit() for a in args):
                fg = ("256", int(args[0])) if n == 1 else ("rgb", *map(int, args))
            i += 1 + (n + 1 if n else 0)
            continue
        elif p.isdigit() and (30 <= int(p) <= 37 or 90 <= int(p) <= 97):
            fg = ("basic", int(p))
        i += 1
    return fg, dim


def _ghost_colored(fg: tuple | None, dim: bool) -> bool:
    if dim or fg == ("basic", 90):
        return True
    if fg and fg[0] == "256":
        return fg[1] in _GHOST_256
    if fg and fg[0] == "rgb":
        return max(fg[1:]) - min(fg[1:]) <= 24 and min(fg[1:]) >= _GHOST_FLOOR and max(fg[1:]) <= 160
    return False


# Claude Code's placeholder for a pasted block, drawn grey like a suggestion but
# very much a draft — and possibly the whole of it.
_PASTE_PLACEHOLDER_RE = re.compile(r"\[Pasted text #\d+")


def _input_is_ghost(raw: str) -> bool:
    """True when EVERY glyph after the `❯` is drawn like Claude Code's
    greyed-out suggestion: dim, bright-black, or dark grey.

    Decided positively, so anything unrecognized counts as typed. The old rule
    ("typed input switches to a second fg color") broke on Claude Code 2.1.280,
    which draws a draft in the default fg, the same as the ❯. A draft read as
    ghost text, and the per-pane /effort picker pasted onto it and submitted
    it. Reading a ghost suggestion as a draft only costs a refused send.

    Every glyph, not the first: a draft can open with a grey paste placeholder
    and continue in the default fg.
    """
    if _PASTE_PLACEHOLDER_RE.search(_ANSI_SGR_RE.sub("", raw)):
        return False
    fg: tuple | None = None
    dim = False
    after_prompt = False
    seen = False
    for part in _SGR_SPLIT_RE.split(raw):
        if part.startswith("\x1b["):
            fg, dim = _sgr_fg(part[2:-1].split(";"), fg, dim)
            continue
        for ch in part:
            if not after_prompt:
                after_prompt = ch == "❯"
            elif not ch.isspace():
                if not _ghost_colored(fg, dim):
                    return False
                seen = True
    return seen


def _detect_pending_input(raw_rows: list[str], plain_rows: list[str]) -> str | None:
    """Text typed at the `❯` prompt but not yet submitted, or None.

    Ghost-text filter: Claude Code shows a greyed-out suggestion in the input
    slot when nothing's typed, which looks like input in plain text. It is
    told apart by color (_input_is_ghost). A row with no SGR escapes at all
    (e.g. test fixtures) carries no color info, so the visible text is trusted.

    Caller invokes this only when no dialog is open — `❯ 1.` would
    otherwise read as the dialog's selection line, not user typing.
    """
    for raw, plain in zip(reversed(raw_rows), reversed(plain_rows), strict=False):
        if not plain.strip():
            continue
        m = PROMPT_LINE_RE.match(plain.strip())
        if not m:
            continue
        input_text = m.group("input").strip()
        if not input_text:
            return None
        return None if _input_is_ghost(raw) else input_text
    return None


# Non-empty rows the footer under the composer's lower rule may take: the
# mode hint, warnings, a status line (live 2.1.280 panes show 2-4). A Claude
# that exited leaves its last frame above the shell's output and prompt,
# which push the count past this once the shell has printed anything.
_FOOTER_REACH = 6
# Right after exit they don't: "Press Ctrl-C again to exit", this line, the
# resume command and the prompt is four rows (THI-434, from live scrollback).
_EXITED_RE = re.compile(r"^Resume this session with:")
# The footer reach for telling a Claude pane from a shell, where nothing is
# typed into the pane on the strength of it: background agents list under the
# status line one row each (7 rows with 3 of them, live), and a reply's
# tighter _FOOTER_REACH would read those panes as shells.
_DETECT_FOOTER_REACH = 12
# How much of a reply's start the composer must show back before its Enter:
# enough to tell it from anything else, short enough for the first row.
_HOLDS_PREFIX = 24
# Non-empty rows above the composer's top rule searched for a dialog drawn
# over the screen mid-redraw: Claude rewrites only the rows that change, so a
# capture can catch a dialog's top half above a composer still intact below.
_DIALOG_TOP_REACH = 16


def _dialog_above(rows: list[str]) -> bool:
    """Whether the rows above a composer show part of a dialog: its own
    full-width rule (a reply's hr is indented, never at column 0), an `Esc to
    cancel`, or a `1. Yes` option under its cursor or right under a "Do you
    want to …?". A bare "Do you want to …?" doesn't count: that's how Claude
    asks in prose, which is what a reply answers."""
    above = [row for row in rows if row.strip()][-_DIALOG_TOP_REACH:]
    for i, row in enumerate(above):
        if DIALOG_RULE_RE.match(row) or DIALOG_CANCEL_RE.search(row):
            return True
        if PERMISSION_YES_RE.match(row) and (
            row.lstrip().startswith("❯") or (i and PERMISSION_QUESTION_RE.match(above[i - 1]))
        ):
            return True
    return False


# The composer's top rule: plain, or a named session's with the name at its
# right end (`──── thi-416-banner ─`), which hid the composer and handed the
# footer to last_line (THI-416). The lower rule and a dialog's stay plain.
_COMPOSER_TOP_RE = re.compile(r"^─{20,}(?: [^─]+ ─+)?\s*$")


def _composer_rows(content: str, footer_reach: int = _FOOTER_REACH) -> list[tuple[str, str]] | None:
    """(raw, plain) of the non-empty rows between the LAST two full-width
    rules, where Claude draws its composer, or None when there is no such
    pair, more than `footer_reach` rows follow it, Claude's exit line follows
    it, or part of a dialog shows above it (_dialog_above)."""
    raw_rows = content.rstrip("\n").split("\n")
    plain_rows = [_strip_escapes(row).rstrip() for row in raw_rows]
    rules = [i for i, row in enumerate(plain_rows) if DIALOG_RULE_RE.match(row)]
    if not rules:
        return None
    bottom = rules[-1]
    top = next((i for i in reversed(range(bottom)) if _COMPOSER_TOP_RE.match(plain_rows[i])), None)
    if top is None:
        return None
    footer = [row for row in plain_rows[bottom + 1 :] if row.strip()]
    if len(footer) > footer_reach or any(_EXITED_RE.match(row) for row in footer):
        return None
    if _dialog_above(plain_rows[:top]):
        return None
    return [(raw_rows[i], plain_rows[i]) for i in range(top + 1, bottom) if plain_rows[i].strip()]


def _detect_composer(content: str) -> bool:
    """Whether Claude's composer, `❯` (or shell mode's `!`) between its two
    full-width rules, sits at the bottom of the pane. Claude's own chrome,
    unlike the status line, which is whatever the user's statusLine script
    prints: STATUS_RE knows one script's, so every other pane read as a
    shell (THI-434)."""
    rows = _composer_rows(content, _DETECT_FOOTER_REACH)
    return bool(rows) and rows[0][1].lstrip().startswith(("❯", "!"))


def _last_rule_index(lines: list[str], rule: re.Pattern[str] = DIALOG_RULE_RE) -> int:
    """Index of the last full-width rule in `lines`, the composer's lower one
    when _detect_composer found it; -1 when there is none."""
    for i in range(len(lines) - 1, -1, -1):
        if rule.match(_strip_escapes(lines[i])):
            return i
    return -1


def composer_ready(content: str) -> bool:
    """Whether Claude's composer sits at a plain, empty `❯` prompt, so a
    paste + Enter (POST /api/pane/reply) is a new message and nothing else.

    Decided positively, so anything unrecognised is "not ready": the composer
    is the one non-empty row between the LAST two full-width rules, with no
    more than a footer's worth of rows (mode hint, warnings, a status line)
    below them; it opens with `❯`, and after it there's nothing or only
    Claude's dim/grey suggestion (_input_is_ghost, on the -e capture). Shell
    mode swaps the `❯` for `!` (2.1.280), and Enter then RUNS the text as a
    shell command; a fresh session has no scrollback `❯` row for
    _detect_pending_input to fall through to, so that scan can't be the
    gate. A draft, a pasted block, a multi-row composer, a dialog (one rule,
    no composer) or any other leading glyph all read as not ready: a false
    "not ready" costs a 409 that reveals the pane."""
    rows = _composer_rows(content)
    if not rows or len(rows) != 1:
        return False
    raw, plain = rows[0]
    row = plain.lstrip()
    if not row.startswith("❯"):
        return False
    return not row[1:].strip() or _input_is_ghost(raw)


def composer_holds(content: str, text: str) -> bool:
    """Whether the composer now holds `text`, pasted a moment ago into the
    empty composer composer_ready saw: the second look POST /api/pane/reply
    takes before its Enter, because a dialog that renders in between takes
    focus, and Enter on it confirms `1. Yes`.

    The composer rows (as composer_ready finds them) must open with `❯`,
    drawn as typed rather than as a suggestion, and read, whitespace
    squashed since a long reply wraps, as the start of `text`; or show the
    `[Pasted text #N …]` placeholder Claude collapses a long paste into,
    which can only be this paste in a composer that was empty. A dialog has
    no composer rows, and a shell-mode `!` row isn't `❯`."""
    rows = _composer_rows(content)
    if not rows:
        return False
    raw, plain = rows[0]
    head = plain.lstrip()
    if not head.startswith("❯") or _input_is_ghost(raw):
        return False
    shown = head[1:] + "".join(row for _raw, row in rows[1:])
    if _PASTE_PLACEHOLDER_RE.match(shown.strip()):
        return True
    want = _squash(text)[:_HOLDS_PREFIX]
    return bool(want) and _squash(shown).startswith(want)


def _extract_recap(lines: list[str]) -> str | None:
    """The most recent `※ recap:` block — whitespace-collapsed, capped at
    400 chars — or None.
    """
    full = "\n".join(lines)
    matches = list(RECAP_RE.finditer(full))
    if not matches:
        return None
    recap = matches[-1].group("text").strip()
    return re.sub(r"\s+", " ", recap)[:400]


# Claude draws hints like `new task? /clear to save 433.4k tokens` flush right,
# just above the composer. A reply's prose is indented 2 under its ⏺, a list a
# few more.
_RIGHT_ALIGNED_INDENT = 20


def _is_turn_chrome(line: str) -> bool:
    """True for the turn's own lines that aren't the reply: its `✻ Brewed for
    42s · done 1:27 PM` or `✻ Waiting for 1 background agent` line, a `⎿` tool
    result or tip, a right-aligned hint. Not in _is_chrome_line: the asked-
    question check reads the line above the `✻` indicator through it."""
    s = line.strip()
    if s.startswith(("✻", "⎿")) or IDLE_INDICATOR_RE.match(line):
        return True
    return len(line) - len(line.lstrip()) >= _RIGHT_ALIGNED_INDENT


# A collapsed tool group (`⏺ Read 3 files (ctrl+o to expand)`) or an MCP call
# (`⏺ periscope - notify (MCP)(kind: …)`): tool headers TOOL_CALL_RE misses.
_TOOL_HEADER_MARKS = ("(ctrl+o to expand)", "(MCP)(")


def _last_meaningful_line(rows: list[str]) -> str:
    """What a done banner says when the transcript can't (THI-416): the newest
    reply on screen from its start, its first paragraph's wrapped rows joined.
    Its last row was the banner once, half a sentence ("that use it would
    fail."). "" when the newest ⏺ is a tool call: the turn ended without words.
    With no ⏺ on screen, the closest line from the bottom that isn't chrome or
    the turn's own (_is_turn_chrome). `rows` keeps blank rows: they end the
    paragraph.
    """
    for i in range(len(rows) - 1, -1, -1):
        s = rows[i].strip()
        if not s.startswith("⏺"):
            continue
        if TOOL_CALL_RE.match(s) or any(mark in s for mark in _TOOL_HEADER_MARKS):
            return ""
        # Claude wraps a reply itself, each continuation row indented under ⏺.
        para = [s.removeprefix("⏺").strip()]
        for row in rows[i + 1 :]:
            if not row.startswith("  ") or not row.strip() or _is_chrome_line(row) or _is_turn_chrome(row):
                break
            para.append(row.strip())
        return " ".join(para)[:300]
    for row in reversed(rows):
        s = row.strip()
        if s and not _is_chrome_line(row) and not _is_turn_chrome(row):
            return s[:200]
    return ""


def _is_right_aligned(line: str) -> bool:
    return len(line) - len(line.lstrip()) >= _RIGHT_ALIGNED_INDENT


def _extract_asked_question(rows: list[str]) -> str | None:
    """The verbatim question paragraph ending Claude's last visible reply above
    `IDLE_INDICATOR_RE`, or None when Claude didn't end with `?`.

    Anchors on the past-tense indicator (`✻ Brewed for Xs`): it always
    sits immediately after a finished assistant turn, with post-reply
    chrome (TodoWrite list, separator, prompt) below it. Two gates:
      1. The latest indicator must be followed by chrome only. A submitted
         user reply (`❯ <text>`), tool call (`⏺ Word(...)`), or tool
         result (`⎿ …`) below it means the conversation moved past the
         question and the indicator is stale (Claude is mid-new-turn).
      2. The closest non-chrome line above the indicator must end with `?`
         (stopping on `✻` or `⎿` so a tool-ending or empty turn cannot walk
         back into an earlier turn's question) and not be a tool header.
    No indicator visible (rare — pane scrolled past the last turn) →
    None; better to miss the case than to false-positive on something further
    up the buffer.

    Caller invokes this only for Claude panes with no dialog open, over
    `body_rows` (above the composer's lower rule, preserving blank lines).
    """
    idle_idx = None
    for i in range(len(rows) - 1, -1, -1):
        if IDLE_INDICATOR_RE.match(rows[i]):
            idle_idx = i
            break
    if idle_idx is None:
        return None
    # Gate 1: nothing meaningful between the indicator and the bottom.
    # "Meaningful" is narrow on purpose — TodoWrite list rows render below
    # the indicator as end-of-turn chrome and must NOT count. Only three
    # patterns prove a NEW turn started after the indicator:
    #   - `❯ <text>` — submitted user reply or pending typing.
    #   - `<glyph> Word(...)` — tool-call header.
    #   - `⎿ …` — tool-result indicator.
    for row in rows[idle_idx + 1 :]:
        s = row.strip()
        if not s:
            continue
        if s.startswith("❯") and len(s) > 1 and s.lstrip("❯").strip():
            return None
        if s.startswith("⎿"):
            return None
        if TOOL_CALL_RE.match(s):
            return None
    # Gate 2: the closest non-chrome line above the indicator ends with `?`.
    # Stop on `✻` and `⎿` rather than skipping them via `_is_turn_chrome` so a
    # tool-ending or empty turn cannot walk back into an earlier turn's `?`.
    end_idx = None
    for i in range(idle_idx - 1, -1, -1):
        row = rows[i]
        s = row.strip()
        if not s or _is_chrome_line(row) or _is_right_aligned(row):
            continue
        if s.startswith(("✻", "⎿")) or IDLE_INDICATOR_RE.match(row):
            return None
        if s.endswith("?") and not TOOL_CALL_RE.match(s) and not any(m in s for m in _TOOL_HEADER_MARKS):
            end_idx = i
        break
    if end_idx is None:
        return None
    para: list[str] = []
    for i in range(end_idx, -1, -1):
        row = rows[i]
        s = row.strip()
        if not s or _is_chrome_line(row) or _is_turn_chrome(row):
            break
        if TOOL_CALL_RE.match(s) or any(m in s for m in _TOOL_HEADER_MARKS):
            break
        if s.startswith("⏺"):
            head = s.removeprefix("⏺").strip()
            if head:
                para.append(head)
            break
        para.append(s)
    if not para:
        return None
    para.reverse()
    return " ".join(" ".join(para).split())[:_QUESTION_CHARS] or None


def _detect_api_error(lines: list[str]) -> tuple[bool, int | None]:
    """`(True, status_code | None)` when Claude has written nothing since the
    newest API Error line: no `⎿` tool result, `⏺` line or collapsed tool
    group below it.

    A rate-limit error ends the turn until the user nudges it (`keep
    going`); after a stream cut Claude Code may carry on by itself. Either
    way, output below the error means the API answered and the pane isn't
    blocked.

    Caller invokes this only for Claude panes — prose mentioning "API
    Error" in a shell pane (logs, grep output) must not trip it.
    """
    for line in reversed(lines):
        m = API_ERROR_RE.match(line)
        if m:
            code = m.group("code")
            return True, int(code) if code else None
        if TOOL_RESULT_RE.match(line) or COLLAPSED_TOOL_GROUP_RE.match(line) or line.lstrip().startswith("⏺"):
            return False, None
    return False, None


# The gaps in Antigravity's footer row: a hint, a gap, then a right-aligned
# `mode · model · effort`. An indented hint has a gap before it too.
_AGY_GAP_RE = re.compile(r"\s{2,}")
# That footer's last part, which a statusLine script's row does not have.
# ` · 1 task(s) · /tasks` follows the effort while a background task runs.
_AGY_FOOTER_RE = re.compile(rf"^[^·]+ · [^·]+ · (?:{'|'.join(AGY_EFFORT_LEVELS)})(?: · |$)")
# A braille spinner frame, two spaces, then the step text: the progress row
# above the composer (`⣽  Running command... 1s`, `⡿  2/4 steps · …`).
_AGY_SPINNER_RE = re.compile(r"^[⠁-⣿]\s{2}\S")
# What agy stacks between the progress row and the composer: the task list
# (indented), a `└ Tip:` line, a queued message (`▸ …`).
_AGY_STATUS_ROW_RE = re.compile(r"^[\s└▸▶]")


def _agy_composer_top(rows: list[str]) -> int | None:
    """Index of the rule above Antigravity's composer, or None. rows[-1] is
    the footer. Between it and the composer sit the composer's bottom rule
    and, while a background task runs, that task's panel under a rule of its
    own. The composer's rules span the pane; the 60-column separators in the
    transcript above are no part of it."""
    lower = len(rows) - 2
    if lower < 2 or not DIALOG_RULE_RE.match(rows[lower]):
        return None
    width = len(rows[lower].strip())
    for _ in range(2):
        upper = next((i for i in range(lower - 1, -1, -1) if DIALOG_RULE_RE.match(rows[i])), None)
        if upper is None or len(rows[upper].strip()) != width:
            return None
        if rows[upper + 1].startswith(">"):
            return upper
        lower = upper
    return None


def _agy_layout(content: str) -> tuple[list[str], int, int | None] | None:
    """An Antigravity screen as (rows with the footer last, index of the rule
    above the composer, index of the progress row or None), or None with no
    composer on screen. The progress row is looked for upward from the
    composer, through the rows agy stacks between the two and no further."""
    rows = _strip_escapes(content).splitlines()
    while rows and not rows[-1].strip():
        rows.pop()
    top = _agy_composer_top(rows)
    if top is None:
        return None
    for i in range(top - 1, -1, -1):
        if _AGY_SPINNER_RE.match(rows[i]):
            return rows, top, i
        if not _AGY_STATUS_ROW_RE.match(rows[i]):
            break
    return rows, top, None


def antigravity_state(content: str) -> str:
    """working / idle / unknown for a pane the process table says is
    Antigravity, read from the chrome around its composer (agy 1.5.24):

      working  a progress row (spinner) above the composer
      idle     no progress row, and the footer hint "? for shortcuts" or
               none (typing, or a statusLine script's row in place of the
               footer)

    The screen is the source because Antigravity's own conversation index
    trails it by ~30 s in both directions. The hint cannot say working: "esc
    to cancel" showed for 2 s over an idle composer with no progress row
    (read as working, a false done), and a turn with a queued message shows
    "Press up to edit queued messages" instead. Every other screen is
    "unknown": window_view records no transition for it, so chrome
    Antigravity redraws costs the state, not a false done. A script's row
    weakens that: it hides the hint, so an overlay reads as idle."""
    layout = _agy_layout(content)
    return "unknown" if layout is None else _agy_state(*layout)


def antigravity_composer_shown(content: str) -> bool:
    """True when agy draws its composer, which takes a paste. Its sign-in screen and its folder-trust dialog have
    none: an Enter there picks an option."""
    return _agy_layout(content) is not None


def codex_composer_ready(content: str) -> bool:
    """True when Codex draws its composer and its startup dialogs are over. It draws the composer before them too, and
    an Enter in its folder-trust dialog trusts the folder. Only the later screen has ` for agents` in its last row."""
    rows = [row for row in _strip_escapes(content).splitlines() if row.strip()]
    return bool(rows) and " for agents" in rows[-1]


def _agy_state(rows: list[str], top: int, progress: int | None) -> str:
    parts = _AGY_GAP_RE.split(rows[-1].strip())
    hint = parts[0] if len(parts) > 1 and _AGY_FOOTER_RE.match(parts[-1]) else ""
    if progress is not None:
        return "unknown" if hint == "? for shortcuts" else "working"
    if hint:
        return "idle" if hint == "? for shortcuts" else "unknown"
    # No hint to contradict it: a progress row that _agy_layout could not reach is not idle.
    for row in reversed(rows[:top]):
        if _AGY_SPINNER_RE.match(row):
            return "unknown"
        if _AGY_WORK_ROW_RE.match(row):
            break
    return "idle"


# The banner agy prints when it starts: a logo beside this line, the account
# and the model under it. What an earlier agy or the shell left in the
# scrollback sits above it.
_AGY_BANNER_RE = re.compile(r"\bAntigravity CLI \d")
# Rows that are work: a tool or thinking step, or a prompt that is no slash
# command. A banner alone, or `> /model` and its reply, is none.
_AGY_WORK_ROW_RE = re.compile(r"^(?:[●○] |> (?!/))")


def antigravity_screen(content: str) -> tuple[list[str], list[str]] | None:
    """What a running Antigravity shows of its work, as (conversation rows,
    progress block), or None when the screen holds none that can be told
    apart: a state antigravity_state reads as unknown (no composer, an
    overlay over agy's own footer, a progress row it cannot find), or no work
    yet.

    The conversation starts under the last banner in the capture: above it is
    the shell's output from before agy ran, or an earlier agy's last screen,
    and neither is this agy's work (the banner's own rows carry the account's
    email). With the banner scrolled out, every row is this agy's. An agy run
    with its logo hidden prints no banner to start from.

    The progress block is the progress row, less its spinner frame, and the
    task list under it; it is empty between turns. A `└ Tip:` line and a
    queued message sit there too and are neither. The block animates (frame,
    step timer), so "did the work move" is asked of the conversation rows."""
    layout = _agy_layout(content)
    if layout is None:
        return None
    rows, top, progress = layout
    if _agy_state(*layout) == "unknown":
        return None
    end = top if progress is None else progress
    start = max((i + 1 for i in range(end) if _AGY_BANNER_RE.search(rows[i])), default=0)
    while 0 < start < end and rows[start].strip():
        start += 1
    conversation = [row.rstrip() for row in rows[start:end]]
    if not any(_AGY_WORK_ROW_RE.match(row) for row in conversation):
        return None
    if progress is None:
        return conversation, []
    tasks = [row.rstrip() for row in rows[progress + 1 : top] if row[:1].isspace()]
    return conversation, [rows[progress][1:].strip(), *tasks]


def _resolve_state(
    agent: str | None,
    needs_input: bool,
    asked_question: bool,
    spinner: str | None,
) -> str:
    """State priority: needs-input wins over working (a spinner glyph can
    linger in scrollback above the dialog), working wins over idle. `idle`
    is the parse-level neutral state — /api/state may refine it to `done`
    when there's an unacknowledged completion stamp.
    """
    if not agent:
        return "shell"
    if needs_input or asked_question:
        return "needs-input"
    if spinner:
        return "working"
    return "idle"


def parse_pane(content: str) -> dict:
    """Parse a captured tmux pane into the dashboard's per-pane signals.

    Orchestration only: each signal is detected by its own `_detect_*`
    helper above; the state-priority ladder lives in `_resolve_state`.
    """
    raw_rows, plain_rows, lines = _split_buffers(content)

    status = _detect_status(lines)
    composer = _detect_composer(content)
    agent = "claude" if status is not None or composer else None
    # Under the composer's lower rule is footer: mode hints, warnings and the
    # statusLine script's output, which can read as a spinner (a script's
    # line truncated to `🤖 op…`) or as the last reply. Content is above it.
    body = lines[: _last_rule_index(lines) + 1] if composer else lines
    footer = "\n".join(lines[len(body) :])

    # Without the composer, where a long draft would use up the rows that it reads.
    spinner = _detect_spinner(body[: _last_rule_index(body[:-1], _COMPOSER_TOP_RE)] if composer else body)

    # A permission dialog's footer ("Esc to cancel · Tab to amend" in 2.1.280)
    # is outside NEEDS_INPUT_FOOTER_RE's family, so it's read by its own shape
    # (THI-435); the loose "Esc to cancel" dialog_open takes also fires on toasts.
    choice_dialog = _detect_needs_input(lines)
    perm_dialog = parse_permission_dialog(content)
    needs_input = choice_dialog or perm_dialog is not None
    # The dialog footer is Claude-specific UI; seeing it means the pane IS
    # Claude even if the composer and status line didn't show (the dialog
    # occupies the bottom rows where they normally live).
    if needs_input:
        agent = "claude"

    # `❯ 1.` is the dialog's selection line, not user typing — skip
    # pending-input detection entirely when a dialog is open.
    pending_input = None if needs_input else _detect_pending_input(raw_rows, plain_rows)

    recap = _extract_recap(lines)
    # The same cut over every row: blank rows end the reply's first paragraph.
    body_rows = plain_rows[: _last_rule_index(plain_rows) + 1] if composer else plain_rows
    last_line = _last_meaningful_line(body_rows)

    asked_q = _extract_asked_question(body_rows) if agent == "claude" and not needs_input else None
    asked_question = asked_q is not None
    api_error, api_error_code = _detect_api_error(body) if agent == "claude" else (False, None)

    question: str | None = None
    if choice_dialog:
        question = _extract_choice_question(plain_rows)
    elif perm_dialog is not None:
        question = perm_dialog["question"][:_QUESTION_CHARS] if perm_dialog["shown_path"] else None
    elif asked_q is not None:
        question = asked_q

    state = _resolve_state(agent, needs_input, asked_question, spinner)

    return {
        "agent": agent,
        "state": state,
        "spinner": spinner,
        # The spinner line goes away while an answer streams.
        "writing": spinner is None and "esc to interrupt" in footer,
        "plan_mode": "plan mode on" in footer,
        "needs_input": needs_input or asked_question,
        "asked_question": asked_question,
        "question": question,
        "pending_input": pending_input,
        "recap": recap,
        "last_line": last_line,
        "api_error": api_error,
        "api_error_code": api_error_code,
        "context_pct": int(status["context"]) if status else None,
        "model": status["model"].strip() if status else None,
    }
