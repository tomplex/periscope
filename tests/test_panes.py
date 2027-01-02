"""Pane introspection: regexes + parse_pane + smoothing + focus tracking
+ list_windows.

The four datasets (REGEX_CASES, PARSE_CASES, GHOST_CASES, LAST_LINE_CASES)
were originally maintained in `test_parse_pane.py` at the repo root as a
flat case matrix; Peel 5 folded them into pytest here. New variations
should be appended to the matching dataset rather than dropped into a
new test function — the failure-collection runners (one per dataset)
preserve the "report every failing case in one go" property the original
file had.
"""

import hashlib
import re
import subprocess
import textwrap
from pathlib import Path

import pytest

import pane_permission_hook as hook
import periscope.tmux as tmux_mod
from periscope import panes, session_status
from periscope.config import INPUT_CTL_SESSION
from periscope.panes import (
    ACTIVE_OP_RE,
    AGENT_STICKY_S,
    SPINNER_GRACE_S,
    SPINNER_RE,
    _acted_at,
    _active_per_session,
    _agent_last_seen,
    _focused_at,
    _spinner_last_seen,
    antigravity_composer_shown,
    antigravity_screen,
    antigravity_state,
    codex_composer_ready,
    composer_holds,
    composer_ready,
    dialog_matches,
    dialog_open,
    list_windows,
    note_action,
    note_focus,
    parse_pane,
    parse_permission_dialog,
    permission_dialog,
    smooth_agent,
    smooth_parsed,
    smooth_spinner,
    update_focus_from_windows,
)
from tests.conftest import needs_tmux

# ── Regex-level cases ───────────────────────────────────────────────────
# Each row: (tag, line, should_match_either_regex).
#   A* = active markers (should match)
#   N* = negative cases (must not match)

REGEX_CASES: list[tuple[str, str, bool]] = [
    # === Active markers — ellipsis form, single- and multi-word phrases ===
    ("A1", "✻ Envisioning…", True),
    ("A2", "✶ Bootstrapping…", True),
    ("A3", "✳ Wiring resolve_pids into endpoints…", True),
    ("A4", "✳ Wiring resolve_pids into endpoints…(910m 2 · ↓ 14.78 tokens · thought for 10s)", True),
    # === Active markers — parens form with ↑ or ↓ arrow ===
    ("A5", "● Bootstrapping packages (7m 29s · ↑ 22.1k tokens · thought for 2s)", True),
    ("A6", "● Researching codebase (3m 12s · ↑ 5.2k tokens · thought for 8s)", True),
    ("A7", "  ●  Bootstrapping packages (7m · ↑ 1k tokens · ...)", True),
    ("A8", "✶ Combining results from agents (1m · ↓ 800 tokens · thought for 3s)", True),
    # === Tool-call headers (ellipsis is INSIDE parens — not active) ===
    ("N1", "⏺ Bash(cd /Users/tom/… --skip-glo…)", False),
    ("N2", "⏺ Glob(some/path/…)", False),
    # === Completed operation lines (parens but no arrow) ===
    ("N3", "  ⎿  Done (18 tool uses · 117.7k tokens · 2m 37s)", False),
    ("N4", "   Done (5 tool uses · 25.5k tokens · 21s)", False),
    # === Agent headers (parens but no token meter inside) ===
    ("N5", "● Agent(Combined review Task 2.2) Haiku 4.5", False),
    ("N6", "● Agent(Implement Task 2.3) Haiku 4.5", False),
    # === Other prose-in-parens that isn't an activity meter ===
    ("N7", "● Found 2 new diagnostic issues in 1 file (ctrl+o to expand)", False),
    # === Pane status line (has arrows but no parens-around-tokens) ===
    ("N8", "  32%  |  ↑130k ↓74  |  $34.87  |  Opus 4.7 (1M context)", False),
    # === Prose embedding the marker mid-sentence (anchoring guards) ===
    ("N9", "That literal ● Bootstrapping packages (... ↑ 22.1k tokens · thought for 2s) line ended up...", False),
    ("N10", "  Recap: the line ●  Bootstrapping packages (... ↑Nk tokens) was caught", False),
    (
        "N11",
        "OK   active=True  verb=Bootstrapping  ●  Bootstrapping packages (7m 29s · ↑ 22.1k tokens · thought for 2s)",
        False,
    ),
    # === Subtask / tool-output lines without a leading glyph ===
    ("N12", "     Running…", False),
    ("N13", "  ⎿  ◼ Task 2.3: Wire resolve_pids into /api/state", False),
    ("N14", "  ⎿  ◻ Task 2.4: Post-poll GC of stale id-only entries", False),
    ("N15", "      … +5 pending, 7 completed", False),
    # === Past-tense thought indicators ===
    ("N16", "✻ Brewed for 31s", False),
    ("N17", "✻ Brewed for 7m 16s", False),
]


# ── parse_pane end-to-end cases ─────────────────────────────────────────
# Each row: (tag, pane_content, expected_state, expected_spinner).
# expected_spinner=None means "spinner must be None"; pass a string to assert
# the verb extraction landed on that exact word.

STATUS_LINE = "  17% | ↑30k ↓74 | $0.50 | Opus 4.7 (1M context)"
# THI-434: the status line is whatever the user's statusLine script prints, and
# STATUS_RE only knows the one above. This is another script's, from a live pane.
CUSTOM_STATUS_LINE = (
    "  📁 periscope 🌿 main ?3 ✅ CI:pass  |  🧠█░░░░░░░░░ 13% 📨 2 📤 381"
    " | session: 134.0k in / 381 out 💰 $2.33 🤖 opus ⚡xhigh"
)
# The full-width rules Claude draws above and below its composer.
RULE = "─" * 60
# A named session's top rule carries the name at its right end (2.1.x, -e).
NAMED_RULE = f"\x1b[38;5;244m{'─' * 50}\x1b[39m \x1b[38;5;244mthi-416-banner\x1b[39m \x1b[38;5;244m─"
# An OSC 8 hyperlink, how a reply's or statusline's link reaches capture -e.
OSC_LINK = "\x1b]8;id=1;https://linear.app/t/issue/THI-416\x1b\\THI-416\x1b]8;;\x1b\\"

PARSE_CASES: list[tuple[str, str, str, str | None]] = [
    # The screenshot Tom hit: multi-word phrase + trailing `…` + ↓-arrow
    # parens with garbled timing. Used to read as "waiting" because neither
    # old regex matched. Now should detect via SPINNER_RE.
    (
        "screenshot",
        textwrap.dedent(f"""\
        Agent(Combined review Task 2.2) Haiku 4.5
          ⎿  Done (18 tool uses · 117.7k tokens · 2m 37s)
          (ctrl+o to expand)

          Agent(Implement Task 2.3) Haiku 4.5
          ⎿  Bash(sed -n '1626,1720p' server.py)
             Running…
             Bash(sed -n '940,945p' server.py)
             Running…
             … +10 tool uses (ctrl+o to expand)

        ✳ Wiring resolve_pids into endpoints…(910m 2 · ↓ 14.78 tokens · thought for 10s)
          ⎿  ◼ Task 2.3: Wire resolve_pids into endpoints
             ◻ Task 2.4: Post-poll GC
              … +5 pending, 7 completed

        ❯
        {STATUS_LINE}
    """),
        "working",
        "Wiring",
    ),
    # Idle Claude pane — status line present, no active marker.
    (
        "idle",
        textwrap.dedent(f"""\
        Some prior assistant output.

        ✻ Brewed for 7m 16s

        ❯
        {STATUS_LINE}
    """),
        "idle",
        None,
    ),
    # No status line at all = shell pane.
    (
        "shell",
        textwrap.dedent("""\
        $ ls
        foo.py bar.py
        $ cat foo.py
        print('hello')
        $
    """),
        "shell",
        None,
    ),
    # Prose embedding the active marker mid-sentence — was the self-quote
    # false-positive that took two iterations to fix via .match() anchoring.
    (
        "prose-embed",
        textwrap.dedent(f"""\
        The previous fix added ACTIVE_OP_RE to catch the marker.

        That literal ● Bootstrapping packages (... ↑ 22.1k tokens · thought for 2s) line ended up in scrollback.

        ✻ Brewed for 3s

        ❯
        {STATUS_LINE}
    """),
        "idle",
        None,
    ),
    # Old single-word ellipsis form (the original spinner case).
    (
        "old-ellipsis",
        textwrap.dedent(f"""\
        ✻ Envisioning…

        ❯
        {STATUS_LINE}
    """),
        "working",
        "Envisioning",
    ),
    # Parens form with ↑ arrow (the form added in iteration 2).
    (
        "parens-up",
        textwrap.dedent(f"""\
        ● Researching codebase (3m 12s · ↑ 5.2k tokens · thought for 8s)
          tool calls below the marker

        ❯
        {STATUS_LINE}
    """),
        "working",
        "Researching",
    ),
    # IDLE_INDICATOR_RE acts as a positional "stop searching" boundary.
    # Code-block marker quotes from the assistant's own response sit ABOVE
    # the past-tense indicator and must not false-positive as working.
    # (Iteration 6 — the bug that showed `working 3…` because a stale phrase
    # starting with a digit got picked up by the old first-word fallback.)
    (
        "idle-with-code-block-marker",
        textwrap.dedent(f"""\
        Look at these Claude TUI active marker examples:

        ✻ Envisioning…
        ✶ Bootstrapping…
        ✳ Wiring resolve_pids into endpoints…(910m 2 · ↓ 14.78 tokens · thought for 10s)
        ● Bootstrapping packages (7m 29s · ↑ 22.1k tokens · thought for 2s)

        normal-0 jumped #2 → #1, e151d2dc jumped #5 → #3, both real semantic wins.

        ✻ Cooked for 3m 42s

        ❯
        {STATUS_LINE}
    """),
        "idle",
        None,
    ),
    # Past-tense lines in the bottom rows for each verb form we know about.
    (
        "idle-brewed",
        textwrap.dedent(f"""\
        ● Some prior response.
        ✻ Brewed for 31s
        ❯
        {STATUS_LINE}
    """),
        "idle",
        None,
    ),
    (
        "idle-thought",
        textwrap.dedent(f"""\
        ● Some prior response.
        ✻ Thought for 10s
        ❯
        {STATUS_LINE}
    """),
        "idle",
        None,
    ),
    (
        "idle-pondered",
        textwrap.dedent(f"""\
        ● Some prior response.
        ✻ Pondered for 2m 15s
        ❯
        {STATUS_LINE}
    """),
        "idle",
        None,
    ),
    # Active marker present BELOW an older past-tense line from a prior
    # turn — iteration hits the active marker first (it's closer to the
    # bottom), so we correctly report working.
    (
        "active-after-old-brewed",
        textwrap.dedent(f"""\
        First turn response.
        ✻ Brewed for 30s

        Second turn started.
        ✳ Working on the next task…
          ⎿  subtask 1
             subtask 2

        ❯
        {STATUS_LINE}
    """),
        "working",
        "Working",
    ),
    # Verb fallback: an active marker with a digit-starting phrase used to
    # surface `3…` via the first-word fallback. Now falls back to "working".
    (
        "verb-fallback",
        textwrap.dedent(f"""\
        ✻ 3 items remaining…

        ❯
        {STATUS_LINE}
    """),
        "working",
        "working",
    ),
    # Question-mark needs-input: Claude's last reply ends with `?`, no dialog
    # open, no active spinner. Should promote idle → needs-input so the card
    # shows the pane is awaiting a human reply.
    (
        "question-mark-trailing",
        textwrap.dedent(f"""\
        ⏺ I checked the codebase. Should I delete the obsolete helper?

        ✻ Brewed for 3s

        ❯
        {STATUS_LINE}
    """),
        "needs-input",
        None,
    ),
    # Question mark with the question on a wrapped continuation line, last
    # visible line is the `?`-terminated sentence (not the leading prose).
    (
        "question-mark-continuation",
        textwrap.dedent(f"""\
        ⏺ Two paths here:
          - keep it as-is
          - rewrite the function
          Which one do you prefer?

        ✻ Thought for 8s

        ❯
        {STATUS_LINE}
    """),
        "needs-input",
        None,
    ),
    # Question mark NOT in the last line — `?` appears in the middle of the
    # reply but the reply ends with a statement. Must NOT trip needs-input.
    (
        "question-mark-not-trailing",
        textwrap.dedent(f"""\
        ⏺ Did you know X? Anyway, here is the answer: foo.

        ✻ Brewed for 2s

        ❯
        {STATUS_LINE}
    """),
        "idle",
        None,
    ),
    # Tool-call header below the question — Claude proceeded to act, so the
    # question is no longer the most recent line above the prompt. The last
    # content line (the tool-call header) doesn't end with `?`.
    (
        "question-followed-by-tool-call",
        textwrap.dedent(f"""\
        ⏺ Should I delete this file?

        ⏺ Bash(rm file.py)
          ⎿  removed file.py

        ✻ Brewed for 1s

        ❯
        {STATUS_LINE}
    """),
        "idle",
        None,
    ),
    # Shell panes: a `?` in normal output (man page snippet, error text)
    # must NOT promote to needs-input — only Claude panes get this treatment.
    (
        "question-mark-shell",
        textwrap.dedent("""\
        $ man bash | head -3
        What are you looking for?
        $
    """),
        "shell",
        None,
    ),
    # Stale indicator: Claude asked a question, the user replied, Claude is
    # now mid-new-turn (Bash tool call running). The OLD past-tense indicator
    # is still the latest visible one — but a submitted `❯ <text>` reply and
    # tool-call lines below it prove the conversation moved past the
    # question. Must NOT flag needs-input.
    (
        "question-stale-indicator-user-replied",
        textwrap.dedent(f"""\
        ⏺ Ready to execute. Same subagent-driven flow?

        ✻ Brewed for 11m 1s

        ❯ execute it, subagent-driven

        ⏺ Bash(git -C /Users/tom/dev/periscope status --short)
          ⎿  ?? .private-journal/
             … +3 lines (ctrl+o to expand)

        ❯
        {STATUS_LINE}
    """),
        "idle",
        None,
    ),
    # TodoWrite list rendered below the past-tense indicator. The actual
    # question lives ABOVE the indicator; bottom-up scanning without anchor
    # would land on the last todo row (ends with `)`) and miss the `?`.
    # This is the real-world failure case from `lookup-undermatch-audit`.
    (
        "question-with-todo-below-indicator",
        textwrap.dedent(f"""\
        ⏺ I have enough to present the design. Walking through it in sections.

          1. Scope & architecture
          - In scope: cache write path, read path, version bump
          - Out of scope: refresh cadence (separate spec)

          Reaction to the scope before I move to the next section?

        ✻ Crunched for 8m 51s

          5 tasks (1 done, 1 in progress, 3 open)
          ✔ Create worktree for lookup-substrate redesign
          ◼ Brainstorm lookup layer redesign
          ◻ Write spec for lookup layer redesign
          ◻ Run spec-reviewer + share via LGTM
          ◻ Spec lookup cache refresh cadence (separate)

        ❯
        {STATUS_LINE}
    """),
        "needs-input",
        None,
    ),
    # THI-434: a status line STATUS_RE can't read. The composer between
    # Claude's two rules is Claude's own, whatever the statusLine script.
    (
        "custom-statusline-idle",
        textwrap.dedent(f"""\
        ⏺ Done.

        ✻ Brewed for 5s

        {RULE}
        ❯
        {RULE}
        {CUSTOM_STATUS_LINE}
          ⏵⏵ auto mode on (shift+tab to cycle) · ← 2 agents
    """),
        "idle",
        None,
    ),
    (
        "custom-statusline-working",
        textwrap.dedent(f"""\
        ✽ Schlepping… (21s · ↓ 1.3k tokens)
        {RULE}
        ❯
        {RULE}
        {CUSTOM_STATUS_LINE}
          ⏵⏵ auto mode on (shift+tab to cycle) · ← 2 agents
    """),
        "working",
        "Schlepping",
    ),
    # Background agents list themselves under the status line, one row each,
    # so the footer outgrows the 6 rows a reply allows (live pane, 3 agents).
    (
        "custom-statusline-background-agents",
        textwrap.dedent(f"""\
        ✻ Waiting for 3 background agents to finish
        {RULE}
        ❯
        {RULE}
        {CUSTOM_STATUS_LINE}
          ⏵⏵ auto mode on (shift+tab to cycle) · ← 2 agents
          ⏺ main
          ◯ general-purpose  Checking victory pull_data.py bq_env
          ◯ general-purpose  Updating contrast tokens in head.html
          ◯ general-purpose  Testing compact_json script escaping
          ⧉  wusa-artifact-weekly
    """),
        "idle",
        None,
    ),
    # What Claude leaves on exit (a live 2.1.280 pane's scrollback): its last
    # frame, composer and all, then the resume hint and the shell's prompt.
    (
        "exited-leaves-its-composer",
        textwrap.dedent(f"""\
        ✻ Cooked for 11s · done 1:58 PM

        {RULE}
        ❯
        {RULE}
          Press Ctrl-C again to exit

        Resume this session with:
        claude --resume 66bbba62-eef3-4417-bd6d-7f2cd292c5b3
        ➜  periscope git:(main) ✗
    """),
        "shell",
        None,
    ),
]


# ── Ghost-text filter cases ─────────────────────────────────────────────
# Each row: (tag, content_with_ansi, expected_pending_input).
# These fixtures embed SGR escapes (`\x1b[38;5;Nm`) — what tmux capture-pane
# -e emits. parse_pane drops `pending_input` only when every glyph after the
# prompt is drawn like Claude Code's ghost suggestion: dim, bright-black, or
# dark grey (panes._input_is_ghost). Anything else counts as typed.

GHOST_CASES: list[tuple[str, str, str | None]] = [
    # Ghost text only — single fg color across the prompt line. The
    # visible text is Claude Code's suggestion, not user input.
    ("ghost-leave-it", f"\x1b[38;5;239m❯ leave it\x1b[39m\n{STATUS_LINE}\n", None),
    # Real input — prefix is dim grey, typed text switches to bright fg.
    ("real-input", f"\x1b[38;5;239m❯ \x1b[38;5;231mhello world\x1b[39m\n{STATUS_LINE}\n", "hello world"),
    # Empty prompt — no text after `❯ `, no pending input regardless of color.
    ("empty-prompt", f"\x1b[38;5;239m❯ \x1b[39m\n{STATUS_LINE}\n", None),
    # Backward-compat: a fixture with no SGR escapes at all (existing tests
    # don't include them). Trust the visible text — can't distinguish ghost
    # from real without color info.
    ("no-ansi-trust-visible", f"❯ some text the user typed\n{STATUS_LINE}\n", "some text the user typed"),
    # Realistic shape from periscope:4 capture: bg color escape mixed in
    # with fg escapes. Only fg codes count toward the distinct-color check.
    (
        "real-with-bg-color",
        f"\x1b[38;5;239m\x1b[48;5;237m❯ \x1b[38;5;231mreal user input\x1b[39m\n{STATUS_LINE}\n",
        "real user input",
    ),
    # Claude Code 2.1.280: a typed draft shares the prompt glyph's DEFAULT fg
    # (39), with a no-break space after ❯. The old "≥2 fg colors" rule read
    # this as ghost text, and the per-pane /effort picker pasted onto the
    # draft and submitted it. Ghost text is the one that's dim or grey.
    ("default-fg-draft", f"\x1b[39m❯\xa0half a thought\n{STATUS_LINE}\n", "half a thought"),
    # Dim (SGR 2) suggestion after the prompt — ghost, not input.
    ("dim-ghost", f"\x1b[39m❯\xa0\x1b[2mtry the tests\x1b[22m\n{STATUS_LINE}\n", None),
    # Bright-black (90) suggestion — ghost too.
    ("bright-black-ghost", f"\x1b[90m❯ try the tests\x1b[39m\n{STATUS_LINE}\n", None),
    # A paste placeholder is drawn grey like a suggestion but IS the draft,
    # whether the user typed on after it or not. Deciding from the first
    # glyph alone would read either as ghost and let a slash command be
    # appended to the paste and submitted.
    (
        "paste-placeholder-then-typed",
        f"\x1b[39m❯\xa0\x1b[38;5;240m[Pasted text #1 +40 lines]\x1b[39m and fix it\n{STATUS_LINE}\n",
        "[Pasted text #1 +40 lines] and fix it",
    ),
    (
        "paste-placeholder-alone",
        f"\x1b[39m❯\xa0\x1b[38;5;240m[Pasted text #1 +40 lines]\x1b[39m\n{STATUS_LINE}\n",
        "[Pasted text #1 +40 lines]",
    ),
    # Grey prefix then default-fg text, with no placeholder: the ghost rule is
    # all-or-nothing, so one typed glyph makes it a draft.
    ("grey-then-default-fg", f"\x1b[39m❯\xa0\x1b[38;5;240mdraft\x1b[39m continues\n{STATUS_LINE}\n", "draft continues"),
    # A mid-grey RGB suggestion is ghost text...
    ("rgb-grey-ghost", f"\x1b[39m❯\xa0\x1b[38;2;102;102;102mtry the tests\x1b[39m\n{STATUS_LINE}\n", None),
    # ...but a near-black one is a draft in a dark text colour, whether RGB or
    # the 256-color ramp's dark end: below the grey floor counts as typed.
    ("rgb-black-draft", f"\x1b[39m❯\xa0\x1b[38;2;0;0;0mhalf a thought\x1b[39m\n{STATUS_LINE}\n", "half a thought"),
    (
        "rgb-dark-grey-draft",
        f"\x1b[39m❯\xa0\x1b[38;2;40;40;40mhalf a thought\x1b[39m\n{STATUS_LINE}\n",
        "half a thought",
    ),
    ("256-near-black-draft", f"\x1b[39m❯\xa0\x1b[38;5;233mhalf a thought\x1b[39m\n{STATUS_LINE}\n", "half a thought"),
]


# ── last_line filter cases ─────────────────────────────────────────────
# Each row: (tag, content, expected_last_line). last_line is what a done
# banner falls back to when the transcript can't say (THI-416), so it must be
# the reply: no TUI chrome (footer, title bar) and none of the turn's own (its
# `✻ … for 31s` line, `⎿` results and tips, right-aligned hints).

LAST_LINE_CASES: list[tuple[str, str, str]] = [
    # Auto-mode footer at the bottom — must be filtered. Falls through to
    # the actual response content above.
    (
        "filter-auto-mode",
        textwrap.dedent(f"""\
        Some recent response text from the assistant.
        ✻ Brewed for 31s
        ❯
        ─────────────────────
        {STATUS_LINE}
        ⏵⏵ auto mode on (shift+tab to cycle)
    """),
        "Some recent response text from the assistant.",
    ),
    # Auto-mode footer with the "← for agents" suffix — same filter.
    (
        "filter-auto-mode-agents",
        textwrap.dedent(f"""\
        Some recent response text.
        ✻ Cooked for 1m 15s
        ❯
        {STATUS_LINE}
        ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents
    """),
        "Some recent response text.",
    ),
    # Title bar at top + auto-mode at bottom — both filtered.
    (
        "filter-title-bar",
        textwrap.dedent(f"""\
        periscope | main | +3 -26 4m * | github.com/tomplex/periscope/compare/master...main
        Assistant said something useful here.
        ✻ Brewed for 5s
        ❯
        {STATUS_LINE}
        ⏵⏵ auto mode on (shift+tab to cycle)
    """),
        "Assistant said something useful here.",
    ),
    # Active spinner line shouldn't surface as snippet (duplicate of state
    # label). Falls through to whatever's below the spinner.
    (
        "filter-active-spinner",
        textwrap.dedent(f"""\
        ✳ Wiring resolve_pids into endpoints…
          ⎿  ◼ Task 2.3: subtask line
             ◻ Task 2.4: another subtask
        ❯
        {STATUS_LINE}
        ⏵⏵ auto mode on (shift+tab to cycle)
    """),
        "◻ Task 2.4: another subtask",
    ),
    # THI-416, shapes from live 2.1.x panes. A named session's composer:
    # Claude prints the name in the top rule, which used to hide the composer
    # and hand the footer (statusline, ⧉ row) to last_line. The reply's
    # linkified ticket is an OSC 8 hyperlink in the -e capture.
    (
        "named-session-footer",
        "⏺ I fixed the banner.\n"
        f"  It now reads the reply for {OSC_LINK}, not the footer.\n\n"
        "✻ Brewed for 37s · done 2:19 PM\n\n"
        f"{NAMED_RULE}\n\x1b[39m❯\xa0\x1b[2mmerge it\x1b[0m\n{RULE}\n"
        f"{CUSTOM_STATUS_LINE} {OSC_LINK}\n"
        "  ⏵⏵ auto mode on (shift+tab to cycle) · ← 2 agents\n"
        "  ⧉  dashboard-latest · client-health-preview\n",
        "I fixed the banner. It now reads the reply for THI-416, not the footer.",
    ),
    # The start of the reply, not its last row: a banner read "that use it
    # would fail.", the tail of a wrapped sentence. The first paragraph, its
    # wrapped rows joined, holds the first sentence.
    (
        "reply-start-not-its-last-row",
        textwrap.dedent(f"""\
        ⏺ Bash(gh pr create --draft)
          ⎿  https://github.com/o/r/pull/12

        ⏺ I opened draft PR #12 with the keep-open label. CI is running in the
          background; this is the first time the tests run anywhere.

          - What it does: the banner now reads the reply.
          - Not yet verified: a real macOS banner.

          I'll report the CI result when the checks finish. Otherwise the scopes
          that use it would fail.

        ✻ Brewed for 2m 3s · done 12:28 PM
        {RULE}
        ❯
        {RULE}
        {CUSTOM_STATUS_LINE}
    """),
        "I opened draft PR #12 with the keep-open label. CI is running in the background; "
        "this is the first time the tests run anywhere.",
    ),
    # A turn that ended in a tool call said nothing after it: no words beat a
    # tool header or its output (the banner then says "Finished.").
    (
        "turn-ended-in-a-tool-call",
        textwrap.dedent(f"""\
        ⏺ Pushing now.

        ⏺ Bash(git push origin main)
          ⎿  To github.com:o/r.git
             a1b2c3d..e4f5a6b  main -> main

        ✻ Brewed for 9s · done 12:28 PM
        {RULE}
        ❯
        {RULE}
    """),
        "",
    ),
    (
        "turn-ended-in-an-mcp-call",
        textwrap.dedent(f"""\
        ⏺ Done.

        ⏺ periscope - notify (MCP)(kind: "done", message: "Pushed")
          ⎿  {{"ok": true}}
        {RULE}
        ❯
        {RULE}
    """),
        "",
    ),
    # A tool result or tip under the reply, and the turn's waiting line.
    (
        "tool-result-and-tip",
        textwrap.dedent(f"""\
        ⏺ Pushed the branch.
          ⎿  Allowed by auto mode classifier
          ⎿  Tip: You can control how big a workflow is just by prompting.
        ✻ Waiting for 1 background agent to finish
        {RULE}
        ❯
        {RULE}
        {CUSTOM_STATUS_LINE}
    """),
        "Pushed the branch.",
    ),
    # The right-aligned hint Claude draws just above the composer.
    (
        "clear-hint-above-composer",
        "⏺ Which option do you want?\n\n"
        "✻ Cogitated for 5m 33s · done 3:22 PM\n"
        f"{' ' * 62}new task? /clear to save 433.4k tokens\n"
        f"{RULE}\n❯\n{RULE}\n{CUSTOM_STATUS_LINE}\n",
        "Which option do you want?",
    ),
]


# ── API error cases ─────────────────────────────────────────────────────
# Each row: (tag, content, expected_api_error, expected_code).
# Claude Code renders rate-limit / transport failures as a normal `⎿` tool
# result whose body starts with "API Error:". We flag panes whose MOST
# RECENT tool result is an error so the dashboard can show a stuck-on-
# retry pane at a glance. A subsequent successful tool result clears it,
# and so does a `⏺` reply to a prompt sent after the error.

API_ERROR_CASES: list[tuple[str, str, bool, int | None]] = [
    # The screenshot Tom hit: three consecutive rate-limit hits, the user
    # repeatedly typed `keep going`, and the bottom shows Claude resuming.
    # The `⏺` under the last `keep going` is a reply → the errors belong to
    # earlier turns, flag off (THI-455).
    (
        "rate-limited-resumed",
        textwrap.dedent(f"""\
        Reshaping the query — payload columns are huge.

          Called fdy 5 times (ctrl+o to expand)
          ⎿  API Error: Server is temporarily limiting requests (not your usage limit) · Rate limited

        ✻ Worked for 7m 22s

        ❯ keep going

          Called fdy 10 times (ctrl+o to expand)
          ⎿  API Error: Server is temporarily limiting requests (not your usage limit) · Rate limited

        ✻ Crunched for 1m 56s

        ❯ keep going
          ⎿  API Error: Server is temporarily limiting requests (not your usage limit) · Rate limited

        ✻ Brewed for 0s

        ❯ keep going

          Called fdy (ctrl+o to expand)

        ⏺ Skipping reminder. One last lookup — there's a closest_store_by_address variant I haven't traced yet.
        {STATUS_LINE}
    """),
        False,
        None,
    ),
    # The same pane before anything answers the nudge: `keep going` alone
    # doesn't clear it.
    (
        "rate-limited-nudged",
        textwrap.dedent(f"""\
        ❯ keep going
          ⎿  API Error: Server is temporarily limiting requests (not your usage limit) · Rate limited

        ✻ Brewed for 0s

        ❯ keep going

        ✻ Crunching…
        {STATUS_LINE}
    """),
        True,
        None,
    ),
    # The nudged turn has so far printed only a collapsed tool group: the
    # API answered → off.
    (
        "rate-limited-resuming-calls",
        textwrap.dedent(f"""\
        ❯ keep going
          ⎿  API Error: Server is temporarily limiting requests (not your usage limit) · Rate limited

        ✻ Brewed for 0s

        ❯ keep going

          Called fdy 6 times (ctrl+o to expand)

        ✻ Crunching…
        {STATUS_LINE}
    """),
        False,
        None,
    ),
    # A long error's `… +N lines` row is part of the error, not output after it.
    (
        "error-truncated-result",
        textwrap.dedent(f"""\
          Called fdy (ctrl+o to expand)
          ⎿  API Error: 500 {{"type":"error","error":{{"type":"api_error","message":"Internal server error"}}}}
             … +3 lines (ctrl+o to expand)

        ✻ Brewed for 2s

        ❯
        {STATUS_LINE}
    """),
        True,
        500,
    ),
    # API Error appeared, but Claude retried and a fresh tool result
    # succeeded after it. Bottom-up scan hits the success first → flag off.
    (
        "recovered-after-error",
        textwrap.dedent(f"""\
        ⏺ Bash(curl https://api.example.com/data)
          ⎿  API Error: Server is temporarily limiting requests (not your usage limit) · Rate limited

        ⏺ Bash(curl https://api.example.com/data)
          ⎿  {{"ok": true}}

        ✻ Brewed for 3s

        ❯
        {STATUS_LINE}
    """),
        False,
        None,
    ),
    # Vanilla idle pane, no error anywhere → flag off (regression guard).
    (
        "no-error",
        textwrap.dedent(f"""\
        ⏺ Some normal response.

        ✻ Brewed for 5s

        ❯
        {STATUS_LINE}
    """),
        False,
        None,
    ),
    # Shell pane that happens to mention "API Error" in prose must NOT
    # trip the flag — only Claude panes get the treatment.
    (
        "shell-mentions-api-error",
        textwrap.dedent("""\
        $ grep -r "API Error" .
        ./logs/yesterday.log: ⎿  API Error: foo
        $
    """),
        False,
        None,
    ),
    # API error, then a `⏺` reply in the same turn: the API answered → off.
    (
        "error-then-only-text",
        textwrap.dedent(f"""\
          ⎿  API Error: Server is temporarily limiting requests · Rate limited

        ⏺ Retrying that lookup…

        ✻ Brewed for 1s

        ❯
        {STATUS_LINE}
    """),
        False,
        None,
    ),
    # THI-436: a stream cut mid-response renders as an assistant `⏺` line,
    # not a `⎿` tool result — and a successful tool result sits above it,
    # which the `⎿`-only scan stopped at and read as "recovered".
    (
        "assistant-glyph-stream-cut",
        textwrap.dedent(f"""\
        ⏺ Bash(uv run pytest -q tests/test_panes.py)
          ⎿  412 passed in 3.1s

        ⏺ API Error: The response stopped arriving. The response above may be incomplete.

        ✻ Brewed for 4m 37s · done 9:29 AM

        ❯
        {STATUS_LINE}
    """),
        True,
        None,
    ),
    # The same error under a status line STATUS_RE can't read (THI-434): the
    # pane must still count as Claude for the error to count at all.
    (
        "assistant-glyph-custom-statusline",
        textwrap.dedent(f"""\
        ⏺ API Error: The response stopped arriving. The response above may be incomplete.

        ✻ Brewed for 4m 37s · done 9:29 AM

        {RULE}
        ❯
        {RULE}
        {CUSTOM_STATUS_LINE}
          ⏵⏵ auto mode on (shift+tab to cycle) · ← 2 agents
    """),
        True,
        None,
    ),
    # Same error, nudged, and the resumed turn's tool call succeeded → off.
    (
        "assistant-glyph-recovered",
        textwrap.dedent(f"""\
        ⏺ API Error: The response stopped arriving. The response above may be incomplete.

        ✻ Brewed for 4m 37s · done 9:29 AM

        ❯ keep going

        ⏺ Bash(uv run pytest -q tests/test_panes.py)
          ⎿  412 passed in 3.1s

        ✻ Brewed for 6s

        ❯
        {STATUS_LINE}
    """),
        False,
        None,
    ),
    # THI-455, from a live pane: collapsed tool calls leave no `⎿` to clear
    # the flag, and a later prompt got a full reply → off.
    (
        "collapsed-calls-later-reply",
        textwrap.dedent(f"""\
        ❯ compare the clinic rankings from both sheets

          Called faraday_internal 2 times (ctrl+o to expand)

        ⏺ API Error: The response stopped arriving. The response above may be incomplete.

          Called faraday_internal 2 times (ctrl+o to expand)

        ⏺ Rankings by headroom count are nearly identical and track catchment size.

        ❯ add the clinic names to these codes

          Called faraday_internal (ctrl+o to expand)

        ⏺ Here are the clinic codes from the comparison with their names.

        ✻ Churned for 34s · done 8:33 AM

        {RULE}
        ❯ add this comparison to the handoff
        {RULE}
        {CUSTOM_STATUS_LINE}
          ⏵⏵ auto mode on (shift+tab to cycle) · ← 2 agents
    """),
        False,
        None,
    ),
    # The same pane when that turn ended: Claude Code carried on after the
    # stream cut with no prompt in between → off.
    (
        "stream-cut-recovered-in-turn",
        textwrap.dedent(f"""\
        ❯ compare the clinic rankings from both sheets

          Called faraday_internal 2 times (ctrl+o to expand)

        ⏺ API Error: The response stopped arriving. The response above may be incomplete.

          Called faraday_internal 2 times (ctrl+o to expand)

        ⏺ Rankings by headroom count are nearly identical and track catchment size.

        ✻ Brewed for 2m 10s · done 8:07 AM

        {RULE}
        ❯
        {RULE}
        {CUSTOM_STATUS_LINE}
    """),
        False,
        None,
    ),
    # Status-coded errors expose their real HTTP code on api_error_code.
    (
        "overloaded-529",
        textwrap.dedent(f"""\
          ⎿  API Error: 529 {{"type":"error","error":{{"type":"overloaded_error","message":"Overloaded"}}}}

        ✻ Brewed for 1s

        ❯
        {STATUS_LINE}
    """),
        True,
        529,
    ),
    (
        "rate-limit-429",
        textwrap.dedent(f"""\
          ⎿  API Error: 429 {{"type":"error","error":{{"type":"rate_limit_error","message":"Rate limit exceeded"}}}}

        ✻ Brewed for 1s

        ❯
        {STATUS_LINE}
    """),
        True,
        429,
    ),
    (
        "assistant-glyph-503",
        textwrap.dedent(f"""\
        ⏺ API Error: 503 Service Unavailable

        ✻ Brewed for 1s

        ❯
        {STATUS_LINE}
    """),
        True,
        503,
    ),
    (
        "http-prefixed-502",
        textwrap.dedent(f"""\
          ⎿  API Error: HTTP 502 Bad Gateway

        ✻ Brewed for 1s

        ❯
        {STATUS_LINE}
    """),
        True,
        502,
    ),
    (
        "bad-request-400",
        textwrap.dedent(f"""\
          ⎿  API Error: 400 {{"type":"error","error":{{"type":"invalid_request_error","message":"Bad request"}}}}

        ✻ Brewed for 1s

        ❯
        {STATUS_LINE}
    """),
        True,
        400,
    ),
    # A non-HTTP number or unit-attached value must not be misread as a status code.
    (
        "non-status-number",
        textwrap.dedent(f"""\
          ⎿  API Error: 500ms timeout waiting for upstream

        ✻ Brewed for 1s

        ❯
        {STATUS_LINE}
    """),
        True,
        None,
    ),
    # Bottom-up scan reports the newest error's code (or None), never an older one.
    (
        "newest-error-overrides-earlier-code",
        textwrap.dedent(f"""\
          ⎿  API Error: 529 {{"type":"error","error":{{"type":"overloaded_error","message":"Overloaded"}}}}

        ✻ Brewed for 1s

        ❯ keep going

        ⏺ API Error: The response stopped arriving. The response above may be incomplete.

        ✻ Brewed for 2s

        ❯
        {STATUS_LINE}
    """),
        True,
        None,
    ),
]


# ── Folded runners (one test per dataset) ───────────────────────────────


def test_regex_cases():
    failures = []
    for tag, line, want in REGEX_CASES:
        s_m = SPINNER_RE.match(line)
        a_m = ACTIVE_OP_RE.match(line)
        got = bool(s_m or a_m)
        via = "SPINNER" if s_m else "ACTIVE" if a_m else "-"
        if got != want:
            failures.append(f"[{tag}] match={got} want={want} via={via}  {line[:80]}")
    assert not failures, "\n".join(failures)


def test_parse_cases():
    failures = []
    for tag, content, want_state, want_spinner in PARSE_CASES:
        result = parse_pane(content)
        ok_state = result["state"] == want_state
        ok_spinner = result["spinner"] == want_spinner
        if not (ok_state and ok_spinner):
            failures.append(
                f"[{tag}] state={result['state']!r} (want {want_state!r})  "
                f"spinner={result['spinner']!r} (want {want_spinner!r})"
            )
    assert not failures, "\n".join(failures)


def test_ghost_cases():
    failures = []
    for tag, content, want_pending in GHOST_CASES:
        result = parse_pane(content)
        got = result.get("pending_input")
        if got != want_pending:
            failures.append(f"[{tag}] pending_input={got!r} (want {want_pending!r})")
    assert not failures, "\n".join(failures)


def test_last_line_cases():
    failures = []
    for tag, content, want in LAST_LINE_CASES:
        result = parse_pane(content)
        got = result.get("last_line")
        if got != want:
            failures.append(f"[{tag}] last_line={got!r} (want {want!r})")
    assert not failures, "\n".join(failures)


def test_api_error_cases():
    failures = []
    for tag, content, want_err, want_code in API_ERROR_CASES:
        result = parse_pane(content)
        got_err = result.get("api_error")
        got_code = result.get("api_error_code")
        if got_err != want_err or got_code != want_code:
            failures.append(
                f"[{tag}] api_error={got_err!r} (want {want_err!r})  api_error_code={got_code!r} (want {want_code!r})"
            )
    assert not failures, "\n".join(failures)


# ── Smoothing + focus tracking + list_windows ──────────────────────────


@pytest.fixture(autouse=True)
def reset_panes_state():
    """Clear in-memory pane state between tests."""
    _focused_at.clear()
    _acted_at.clear()
    _spinner_last_seen.clear()
    _agent_last_seen.clear()
    _active_per_session.clear()
    yield
    _focused_at.clear()
    _acted_at.clear()
    _spinner_last_seen.clear()
    _agent_last_seen.clear()
    _active_per_session.clear()


def test_smooth_spinner_returns_current_when_present():
    out = smooth_spinner("foo:0", "Envisioning")
    assert out == "Envisioning"
    assert "foo:0" in _spinner_last_seen


def test_smooth_spinner_returns_last_seen_within_grace_when_current_none():
    smooth_spinner("foo:0", "Envisioning")
    # Within grace window — should return the cached value.
    out = smooth_spinner("foo:0", None)
    assert out == "Envisioning"


def test_smooth_spinner_returns_none_after_grace_expires(mocker):
    mocker.patch(
        "periscope.panes.time.time",
        side_effect=[100.0, 100.0 + SPINNER_GRACE_S + 1.0],
    )
    smooth_spinner("foo:0", "Envisioning")
    out = smooth_spinner("foo:0", None)
    assert out is None


def test_smooth_agent_positive_passes_through():
    assert smooth_agent("%1", "claude") == "claude"
    assert "%1" in _agent_last_seen


def test_smooth_agent_none_after_stickiness_expires(mocker):
    mocker.patch(
        "periscope.panes.time.time",
        side_effect=[100.0, 100.0 + AGENT_STICKY_S + 1.0],
    )
    smooth_agent("%1", "claude")
    assert smooth_agent("%1", None) is None


def test_smooth_agent_sticky_within_window(mocker):
    """A momentary missed detection retains the provider."""
    mocker.patch("periscope.panes.time.time", side_effect=[100.0, 100.5])
    smooth_agent("%1", "claude")
    assert smooth_agent("%1", None) == "claude"


def test_smooth_agent_provider_swap_overwrites_stickiness():
    smooth_agent("%1", "claude")
    assert smooth_agent("%1", "codex") == "codex"
    assert smooth_agent("%1", None) == "codex"


def test_smooth_agent_isolated_by_pane_id():
    smooth_agent("%1", "claude")
    assert smooth_agent("%2", None) is None


def test_smooth_parsed_sticky_agent_on_unrecognized_screen_is_unknown():
    smooth_agent("%1", "claude")
    parsed = {"agent": None, "state": "shell", "spinner": None}
    smooth_parsed(pane_id="%1", parsed=parsed)
    assert parsed["agent"] == "claude"
    assert parsed["state"] == "unknown"


def test_smooth_parsed_sticky_agent_on_capture_error_is_unknown():
    smooth_agent("%1", "claude")
    parsed = {"agent": None, "state": "error", "error": "tmux died"}
    smooth_parsed(pane_id="%1", parsed=parsed)
    assert parsed["agent"] == "claude"
    assert parsed["state"] == "unknown"


def test_smooth_parsed_preserves_error_without_sticky_agent():
    parsed = {"agent": None, "state": "error", "error": "tmux died"}
    smooth_parsed(pane_id="%1", parsed=parsed)
    assert parsed["agent"] is None
    assert parsed["state"] == "error"


def test_smooth_parsed_sticky_agent_with_active_spinner_stays_working():
    smooth_agent("%1", "claude")
    smooth_spinner("%1", "Brewing")
    parsed = {"agent": None, "state": "shell", "spinner": None}
    smooth_parsed(pane_id="%1", parsed=parsed)
    assert parsed["agent"] == "claude"
    assert parsed["state"] == "working"


def test_note_focus_stamps_now():
    note_focus("foo:0")
    assert _focused_at["foo:0"] > 0
    assert "foo:0" not in _acted_at  # focus alone doesn't bump acted_at


def test_note_action_stamps_acted_at():
    note_action("foo:0")
    assert _acted_at["foo:0"] > 0


def test_update_focus_from_windows_stamps_active_window():
    windows = [
        {"session": "main", "index": 0, "active": True},
        {"session": "main", "index": 1, "active": False},
    ]
    update_focus_from_windows(windows)
    assert "main:0" in _focused_at
    assert "main:1" not in _focused_at


def test_update_focus_ignores_window_activity(mocker):
    """Invariant #1 regression: focus is keyed on window_active, never activity.
    Two polls where only `activity` changes (same active window) must NOT
    re-stamp focus."""
    from periscope import panes

    panes._focused_at.clear()
    panes._active_per_session.clear()
    windows_t1 = [{"session": "s", "index": 0, "active": True, "activity": 100}]
    windows_t2 = [{"session": "s", "index": 0, "active": True, "activity": 999}]
    panes.update_focus_from_windows(windows_t1)
    first = panes._focused_at["s:0"]
    panes.update_focus_from_windows(windows_t2)
    assert panes._focused_at["s:0"] == first  # activity bump did not touch focus


# main:0 is split with its SECOND pane active; main:1 carries an open stamp;
# periscope's own input session comes last.
_PANES = (
    "\n".join(
        "\x1f".join(row)
        for row in [
            [
                "main",
                "0",
                "shell",
                "1",
                "/home/tom/dev/foo",
                "pid-a",
                "%5",
                "1717250000",
                "@1",
                "4241",
                "zsh",
                "",
                "0",
                "2",
                "1717240000",
            ],
            [
                "main",
                "0",
                "shell",
                "1",
                "/home/tom/dev/bar",
                "pid-a",
                "%6",
                "1717250000",
                "@1",
                "4242",
                "nvim",
                "",
                "1",
                "2",
                "1717240000",
            ],
            [
                "main",
                "1",
                "claude",
                "0",
                "/home/tom/dev/baz",
                "pid-b",
                "%7",
                "1717250100",
                "@2",
                "4243",
                "claude",
                "1717249990 /home/tom/dev/my baz",
                "1",
                "1",
                "1717240000",
            ],
            [
                INPUT_CTL_SESSION,
                "0",
                "ctl",
                "1",
                "/tmp",
                "",
                "%9",
                "1717250200",
                "@3",
                "4244",
                "sh",
                "",
                "1",
                "1",
                "1717240000",
            ],
        ]
    )
    + "\n"
)


def test_list_windows_reads_each_windows_active_pane(monkeypatch):
    monkeypatch.setattr(tmux_mod, "tmux", lambda *a: _PANES)
    assert list_windows() == [
        {
            "session": "main",
            "index": 0,
            "name": "shell",
            "active": True,
            "cwd": "/home/tom/dev/bar",
            "pid_raw": "pid-a",
            "pane_id": "%6",
            "activity": 1717250000,
            "window_id": "@1",
            "pane_pid": "4242",
            "current_command": "nvim",
            "opened": "",
            "panes": 2,
        },
        {
            "session": "main",
            "index": 1,
            "name": "claude",
            "active": False,
            "cwd": "/home/tom/dev/baz",
            "pid_raw": "pid-b",
            "pane_id": "%7",
            "activity": 1717250100,
            "window_id": "@2",
            "pane_pid": "4243",
            "current_command": "claude",
            "opened": "1717249990 /home/tom/dev/my baz",
            "panes": 1,
        },
    ]


def test_all_pane_ids_includes_a_split_windows_background_pane(monkeypatch):
    # Channel-alert GC keys on this: a background Claude pane (%5) must stay.
    monkeypatch.setattr(tmux_mod, "tmux", lambda *a: _PANES)
    monkeypatch.setattr(tmux_mod, "_panes_snapshot", None)
    assert panes.all_pane_ids() == {"%5", "%6", "%7", "%9"}


def test_no_tmux_server_means_no_windows_and_no_panes(monkeypatch):
    monkeypatch.setattr(tmux_mod, "tmux", lambda *a: "")
    monkeypatch.setattr(tmux_mod, "_panes_snapshot", None)
    assert list_windows() == []
    assert panes.all_pane_ids() == set()


def test_list_windows_never_serves_the_snapshot(monkeypatch):
    # A window created or stamped a moment ago must read back at once.
    calls = []
    monkeypatch.setattr(tmux_mod, "tmux", lambda *a: calls.append(a) or _PANES)
    list_windows()
    list_windows()
    assert len(calls) == 2


def test_one_list_panes_serves_the_whole_poll(monkeypatch):
    calls = []
    monkeypatch.setattr(tmux_mod, "tmux", lambda *a: calls.append(a) or _PANES)
    windows = list_windows()
    assert panes.all_pane_ids() == {"%5", "%6", "%7", "%9"}
    assert session_status._tmux_pane_pids() == {"%5": 4241, "%6": 4242, "%7": 4243, "%9": 4244}
    assert len(windows) == 2
    assert len(calls) == 1


# The list-windows read, kept as the oracle the list-panes read reproduces.
_LIST_WINDOWS_FMT = (
    "#{session_name}\t#{window_index}\t#{window_name}\t#{window_active}\t#{pane_current_path}\t"
    "#{@periscope_id}\t#{pane_id}\t#{window_activity}\t#{window_id}\t#{pane_pid}\t"
    "#{pane_current_command}\t#{@periscope_opened}\t#{window_panes}"
)


def _list_windows_rows(out):
    rows = []
    for line in out.strip().split("\n"):
        if not line:
            continue
        p = line.split("\t")
        if p[0] == INPUT_CTL_SESSION:
            continue
        rows.append(
            {
                "session": p[0],
                "index": int(p[1]),
                "name": p[2],
                "active": p[3] == "1",
                "cwd": p[4],
                "pid_raw": p[5],
                "pane_id": p[6],
                "activity": int(p[7]) if p[7] else 0,
                "window_id": p[8],
                "pane_pid": p[9],
                "current_command": p[10],
                "opened": p[11],
                "panes": int(p[12]),
            }
        )
    return rows


@needs_tmux
def test_list_windows_matches_list_windows_on_a_live_server(tmux_test_server):
    def t(*args):
        # -f /dev/null: the first call boots the server, which would otherwise
        # source ~/.tmux.conf. The indexes below are tmux's defaults; a config
        # with base-index or pane-base-index 1 has no window 0 or pane 0.
        return subprocess.run(
            ["tmux", "-L", tmux_test_server, "-f", "/dev/null", *args], check=True, capture_output=True, text=True
        ).stdout

    t("new-session", "-d", "-s", "alpha", "-n", "one", "cat")
    t("split-window", "-t", "alpha:one", "cat")  # the new, second pane is active
    t("new-window", "-t", "alpha", "-n", "two", "cat")
    t("split-window", "-t", "alpha:two", "cat")
    t("select-pane", "-t", "alpha:two.0")  # the first pane of a split is active
    t("set-option", "-w", "-t", "alpha:two", "@periscope_id", "p-two")
    t("set-option", "-w", "-t", "alpha:two", "@periscope_opened", "1717249990 /tmp/my dir")
    t("new-session", "-d", "-s", "beta", "cat")
    t("new-session", "-d", "-s", INPUT_CTL_SESSION, "cat")
    t("select-window", "-t", "alpha:one")
    expected = _list_windows_rows(t("list-windows", "-a", "-F", _LIST_WINDOWS_FMT))
    assert [(w["session"], w["index"]) for w in expected] == [("alpha", 0), ("alpha", 1), ("beta", 0)]
    assert list_windows() == expected
    assert panes.all_pane_ids() == set(t("list-panes", "-a", "-F", "#{pane_id}").split())


def test_drop_target_focus_pops_both_dicts():
    from periscope import panes

    panes._focused_at["sess:1"] = 100
    panes._acted_at["sess:1"] = 100
    panes._focused_at["sess:2"] = 200
    panes.drop_target_focus("sess:1")
    assert "sess:1" not in panes._focused_at
    assert "sess:1" not in panes._acted_at
    assert panes._focused_at["sess:2"] == 200  # untouched
    panes._focused_at.pop("sess:2", None)  # cleanup


# ── Permission dialogs (a banner's Allow; routes/pane_actions.py) ──
# Real captures from Claude Code 2.1.280 (`tmux capture-pane -p`), the scratch
# path replaced by /tmp/probe and padded so option 2 still wraps mid-word, as
# it did live. Allow sends `1` on dialog_matches' word, so every negative here
# is a dialog it must never approve.

_DIALOGS = Path(__file__).parent / "fixtures" / "permission_dialogs"
_RULE = "─" * 60
_FOOTER = " Esc to cancel · Tab to amend"
# bash.txt's command and description rows, which the synthetic dialogs swap.
_TIP = ' Tip: auto mode handles these prompts for you — choose "switch to auto mode" below'
_BASH_BLOCK = "   touch probe.txt\n   Create empty probe.txt file"
# An idle Claude pane: no dialog, the input box at the bottom.
_IDLE = "\n".join(
    [
        "⏺ Done — notes.md is written.",
        "",
        "✻ Brewed for 3s",
        "",
        _RULE,
        "❯ ",
        _RULE,
        "  ⏵⏵ auto mode on (shift+tab to cycle)",
    ]
)
# A reply quoting a dialog verbatim: every marker is there, but the input box
# is below it, so it isn't on screen as a dialog.
_QUOTED = "\n".join(
    [
        "⏺ The prompt read:",
        "",
        " Do you want to proceed?",
        " ❯ 1. Yes",
        "   2. No",
        "",
        _FOOTER,
        "",
        _RULE,
        "❯ ",
        _RULE,
        "  ⏵⏵ auto mode on (shift+tab to cycle)",
    ]
)
_ASK_FOOTER = "Enter to select · ↑/↓ to navigate · Esc to cancel"
# AskUserQuestion: a choice dialog, not a permission one.
_ASK = "\n".join(
    [
        _RULE,
        " ☐ Database",
        "",
        "Which database should I use?",
        "",
        "❯ 1. Postgres",
        "  2. SQLite",
        "",
        _ASK_FOOTER,
    ]
)
# AskUserQuestion asking yes/no: the rule, "Do you want to …?" and `❯ 1. Yes`
# are all there; only its footer says it's no permission dialog.
_ASK_YES = "\n".join(
    [
        "⏺ Bash(npm publish)",
        "  ⎿  Interrupted",
        _RULE,
        " ☐ Publish",
        " Do you want to run npm publish now?",
        " ❯ 1. Yes",
        "   2. No",
        "",
        _ASK_FOOTER,
    ]
)


def _dialog(name: str) -> str:
    return (_DIALOGS / name).read_text()


def _bash_screen(block: str) -> str:
    """bash.txt with its command and description rows replaced by `block`."""
    return _dialog("bash.txt").replace(_BASH_BLOCK, block)


def _write_screen(shown: str, preview: str = "  1 hello") -> str:
    """write.txt asking about `shown` (its path row and question), with
    `preview` for its one preview row."""
    return (
        _dialog("write.txt")
        .replace(" notes.md\n╌", f" {shown}\n╌")
        .replace("create notes.md?", f"create {shown}?")
        .replace("  1 hello", preview)
    )


def _sha(squashed: str) -> str:
    return "sha256:" + hashlib.sha256(squashed.encode()).hexdigest()


def _bash_key(command: str, description: str = "") -> str:
    """A Bash request's key as the hook stores it (pane_permission_hook.
    match_key; the agreement tests at the end pin the two): a digest of the
    command and description, whitespace squashed out."""
    return _sha(re.sub(r"\s+", "", command) + re.sub(r"\s+", "", description))


# The request bash_requires_approval.txt shows (its command as Claude passed it).
_PY_COMMAND = 'python3 -c "open(\\"py.txt\\",\\"w\\").close()"'
_PY_DESCRIPTION = "Create empty py.txt file with Python"

# Each capture with the key of the request it shows.
_FIXTURE_KEYS = [
    ("bash.txt", "Bash", _sha("touchprobe.txtCreateemptyprobe.txtfile")),
    # The same request in a 70-column pane, its Tip wrapped onto a second row.
    ("bash_narrow.txt", "Bash", _sha("touchprobe.txtCreateemptyprobe.txtfile")),
    ("bash_multiline.txt", "Bash", _sha("toucha.txttouchb.txtCreatetwofiles")),
    # `python3 -c …` gets a "This command requires approval" row under its
    # description, which is chrome, not part of the request.
    ("bash_requires_approval.txt", "Bash", _bash_key(_PY_COMMAND, _PY_DESCRIPTION)),
    ("write.txt", "Write", "/tmp/probe/notes.md"),
    ("edit.txt", "Edit", "/tmp/probe/notes.md"),
]


@pytest.mark.parametrize(
    ("name", "header", "body", "question", "shown_path"),
    [
        (
            "bash.txt",
            "Bash command",
            [_TIP, "   touch probe.txt", "   Create empty probe.txt file"],
            "Do you want to proceed?",
            None,
        ),
        (
            "bash_narrow.txt",
            "Bash command",
            [_TIP[:65], " " + _TIP[66:], "   touch probe.txt", "   Create empty probe.txt file"],
            "Do you want to proceed?",
            None,
        ),
        (
            "bash_multiline.txt",
            "Bash command",
            [_TIP, "   │ touch a.txt", "   │ touch b.txt", "   Create two files"],
            "Do you want to proceed?",
            None,
        ),
        (
            "bash_requires_approval.txt",
            "Bash command",
            [_TIP, "   " + _PY_COMMAND, "   " + _PY_DESCRIPTION, " This command requires approval"],
            "Do you want to proceed?",
            None,
        ),
        (
            "write.txt",
            "Create file",
            [" notes.md", "╌" * 110, "  1 hello", "╌" * 110],
            "Do you want to create notes.md?",
            "notes.md",
        ),
        (
            "edit.txt",
            "Edit file",
            [" notes.md", "╌" * 110, " 1 -hello", " 1 +goodbye", "╌" * 110],
            "Do you want to make this edit to notes.md?",
            "notes.md",
        ),
    ],
)
def test_parse_permission_dialog_reads_each_capture(name, header, body, question, shown_path):
    parsed = parse_permission_dialog(_dialog(name))
    assert parsed is not None
    assert parsed["header"] == header
    assert parsed["body"] == body
    assert parsed["question"] == question
    assert parsed["shown_path"] == shown_path
    rows = parsed["text"].splitlines()
    assert rows[0] == " " + header
    assert rows[-1] == _FOOTER
    # Bounded by the rule: the scrollback above it (`⏺ Bash(touch …)`,
    # `⏺ Update(notes.md)`) names the request too, and must never be read.
    assert "⏺" not in parsed["text"]
    assert permission_dialog(_dialog(name)) == parsed["text"]


@pytest.mark.parametrize(("name", "tool", "key"), _FIXTURE_KEYS)
def test_dialog_matches_each_capture_with_its_own_key(name, tool, key):
    assert dialog_matches(parse_permission_dialog(_dialog(name)), tool, key)


@pytest.mark.parametrize(
    ("name", "tool", "key"),
    [
        (name, tool, key)
        for name, own_tool, own_key in _FIXTURE_KEYS
        for _other, tool, key in _FIXTURE_KEYS
        if (tool, key) != (own_tool, own_key)
    ],
)
def test_dialog_matches_no_other_captures_key(name, tool, key):
    # A Write key on the Edit dialog of the same file, a Bash key on a file
    # dialog, …: the header names the tool, and Allow answers only that tool.
    assert not dialog_matches(parse_permission_dialog(_dialog(name)), tool, key)


def test_a_bash_dialog_needs_its_description_too():
    parsed = parse_permission_dialog(_dialog("bash.txt"))
    assert dialog_matches(parsed, "Bash", _bash_key("touch probe.txt", "Create empty probe.txt file"))
    assert not dialog_matches(parsed, "Bash", _bash_key("touch probe.txt", "Touch the probe"))
    assert not dialog_matches(parsed, "Bash", _bash_key("touch probe.txt"))
    # A key stored in the clear (not the hook's digest) never matches.
    assert not dialog_matches(parsed, "Bash", "touchprobe.txtCreateemptyprobe.txtfile")


def test_a_bash_key_that_is_a_prefix_of_the_dialog_does_not_match():
    # The old screen token matched anywhere: `git push origin main` vouched
    # for this dialog.
    parsed = parse_permission_dialog(_bash_screen("   git push origin main --force\n   Push to main"))
    assert dialog_matches(parsed, "Bash", _bash_key("git push origin main --force", "Push to main"))
    assert not dialog_matches(parsed, "Bash", _bash_key("git push origin main", "Push to main"))
    assert not dialog_matches(parsed, "Bash", _bash_key("git push origin main"))


def test_bash_commands_sharing_a_cd_prefix_do_not_match():
    # Same cwd, so the same first 40 characters: the old token's whole reach.
    cwd = "/Users/someone/github/tomplex/periscope"
    live, stale = f"cd {cwd} && git push --force origin main", f"cd {cwd} && uv run pytest -q"
    assert live[:40] == stale[:40]
    parsed = parse_permission_dialog(_bash_screen(f"   {live}\n   Run it"))
    assert dialog_matches(parsed, "Bash", _bash_key(live, "Run it"))
    assert not dialog_matches(parsed, "Bash", _bash_key(stale, "Run it"))


def test_bash_heredocs_sharing_a_first_line_do_not_match():
    live = "python3 - <<'EOF'\nimport shutil; shutil.rmtree('build')\nEOF"
    stale = "python3 - <<'EOF'\nprint('hello')\nEOF"
    gutter = "\n".join(f"   │ {row}" for row in live.split("\n"))
    parsed = parse_permission_dialog(_bash_screen(f"{gutter}\n   Run it"))
    assert dialog_matches(parsed, "Bash", _bash_key(live, "Run it"))
    assert not dialog_matches(parsed, "Bash", _bash_key(stale, "Run it"))


def test_a_command_beginning_tip_stays_in_the_bash_block():
    # Only the rows above the command's indent are the Tip; a command row is
    # kept whatever it starts with, with the Tip row above it or not.
    key = _bash_key("Tip: echo hi", "Say hi")
    with_tip = parse_permission_dialog(_bash_screen("   Tip: echo hi\n   Say hi"))
    assert dialog_matches(with_tip, "Bash", key)
    assert not dialog_matches(with_tip, "Bash", _bash_key("echo hi", "Say hi"))
    without = parse_permission_dialog(_bash_screen("   Tip: echo hi\n   Say hi").replace(_TIP + "\n", ""))
    assert without is not None and without["body"][0] == "   Tip: echo hi"
    assert dialog_matches(without, "Bash", key)


def test_unknown_chrome_above_the_command_fails_closed():
    # Only a leading Tip (and its wrap) is skipped. Any other shallow row above
    # the command, a future "⚠ sandbox disabled" say, stays in the block.
    key = _bash_key("touch probe.txt", "Create empty probe.txt file")
    warned = parse_permission_dialog(_dialog("bash.txt").replace(_TIP, " ⚠ sandbox disabled"))
    assert warned is not None
    assert not dialog_matches(warned, "Bash", key)
    for name in ("bash.txt", "bash_narrow.txt"):
        assert dialog_matches(parse_permission_dialog(_dialog(name)), "Bash", key)


def test_only_known_chrome_below_the_command_is_skipped():
    # "This command requires approval" under the description is skipped (the
    # real capture matches its own key, above). Any other shallow row there
    # stays in the block and fails closed, and so does the known text above the
    # description or at the command's indent: it's part of the request then.
    key = _bash_key(_PY_COMMAND, _PY_DESCRIPTION)
    capture = _dialog("bash_requires_approval.txt")
    unknown = parse_permission_dialog(capture.replace(" This command requires approval", " ⚠ Sandbox disabled"))
    assert unknown is not None
    assert not dialog_matches(unknown, "Bash", key)
    above = parse_permission_dialog(
        capture.replace(
            f"   {_PY_DESCRIPTION}\n\n This command requires approval",
            f" This command requires approval\n   {_PY_DESCRIPTION}",
        )
    )
    assert above is not None and above["body"][-1] == f"   {_PY_DESCRIPTION}"
    assert not dialog_matches(above, "Bash", key)
    deep = parse_permission_dialog(
        capture.replace(" This command requires approval", "   This command requires approval")
    )
    assert not dialog_matches(deep, "Bash", key)
    assert dialog_matches(deep, "Bash", _bash_key(_PY_COMMAND, _PY_DESCRIPTION + "This command requires approval"))


def test_a_bash_dialog_matches_across_a_wrap_and_a_bare_gutter():
    # A long row wraps mid-word onto an indented row; a blank line in a
    # multi-line command leaves a bare `│`. Neither may break the match.
    wrapped = _bash_screen("   python3 scripts/regenerate_fix\n   tures.py --out tests\n   Regenerate")
    key = _bash_key("python3 scripts/regenerate_fixtures.py --out tests", "Regenerate")
    assert dialog_matches(parse_permission_dialog(wrapped), "Bash", key)
    blank = _bash_screen(
        "   │ python3 - <<'EOF'\n   │ import os\n   │\n   │ print(os.getcwd())\n   │ EOF\n   Print the cwd"
    )
    key = _bash_key("python3 - <<'EOF'\nimport os\n\nprint(os.getcwd())\nEOF", "Print the cwd")
    assert dialog_matches(parse_permission_dialog(blank), "Bash", key)


def test_a_file_key_never_matches_a_bash_dialog_naming_the_file():
    parsed = parse_permission_dialog(_bash_screen("   rm notes.md\n   Remove the notes"))
    assert parsed is not None
    assert not dialog_matches(parsed, "Write", "/tmp/probe/notes.md")
    assert not dialog_matches(parsed, "Edit", "/tmp/probe/notes.md")


def test_a_file_dialog_matches_its_path_on_a_slash_boundary():
    # The dialog shows the path relative to the cwd; the key is absolute.
    write = parse_permission_dialog(_dialog("write.txt"))
    assert not dialog_matches(write, "Write", "/tmp/probe/old-notes.md")
    assert not dialog_matches(write, "Write", "/tmp/probe/notes.md.bak")
    docs = parse_permission_dialog(_write_screen("docs/notes.md"))
    assert docs is not None and docs["shown_path"] == "docs/notes.md"
    assert dialog_matches(docs, "Write", "/tmp/probe/docs/notes.md")
    assert not dialog_matches(docs, "Write", "/tmp/probe/notes.md")
    # A path shown absolute must match whole.
    hosts = parse_permission_dialog(_write_screen("/etc/hosts"))
    assert dialog_matches(hosts, "Write", "/etc/hosts")
    assert not dialog_matches(hosts, "Write", "/tmp/etc/hosts")


def test_a_write_preview_naming_another_file_does_not_vouch_for_it():
    parsed = parse_permission_dialog(_write_screen("notes.md", "  1 see /tmp/probe/other.md"))
    assert dialog_matches(parsed, "Write", "/tmp/probe/notes.md")
    assert not dialog_matches(parsed, "Write", "/tmp/probe/other.md")


@pytest.mark.parametrize("tool", ["NotebookEdit", "WebFetch", "mcp__linear__save_issue", ""])
def test_dialog_matches_never_vouches_for_an_unverified_tool(tool):
    for name, _tool, key in _FIXTURE_KEYS:
        assert not dialog_matches(parse_permission_dialog(_dialog(name)), tool, key)


@pytest.mark.parametrize("key", [None, ""])
def test_dialog_matches_needs_a_key(key):
    for name, tool, _key in _FIXTURE_KEYS:
        assert not dialog_matches(parse_permission_dialog(_dialog(name)), tool, key)


def test_dialog_matches_needs_a_dialog():
    for _name, tool, key in _FIXTURE_KEYS:
        assert not dialog_matches(None, tool, key)


@pytest.mark.parametrize(
    "screen", [_IDLE, _QUOTED, _ASK, _ASK_YES, ""], ids=["idle", "quoted", "ask", "ask-yes", "empty"]
)
def test_permission_dialog_is_none_without_one(screen):
    assert parse_permission_dialog(screen) is None
    assert permission_dialog(screen) is None


def test_an_ask_user_question_is_turned_away_by_its_footer():
    # Everything else about _ASK_YES reads as a permission dialog.
    assert parse_permission_dialog(_ASK_YES.replace(_ASK_FOOTER, _FOOTER)) is not None


def test_parse_permission_dialog_stops_at_the_scrollback_without_a_rule():
    # bash.txt's rule gone: the search must not run on into `⏺ Bash(touch
    # probe.txt)`, nor take a rule beyond it for the dialog's.
    no_rule = _dialog("bash.txt").replace("─" * 110 + "\n", "")
    assert parse_permission_dialog(no_rule) is None
    beyond = no_rule.replace("⏺ Bash(touch probe.txt)", "─" * 110 + "\n⏺ Bash(touch probe.txt)")
    assert parse_permission_dialog(beyond) is None


def test_parse_permission_dialog_looks_60_rows_up_for_the_rule():
    tall = [f"echo {i}" for i in range(50)]
    screen = _bash_screen("\n".join(f"   │ {row}" for row in tall) + "\n   Echo")
    assert dialog_matches(parse_permission_dialog(screen), "Bash", _bash_key("\n".join(tall), "Echo"))
    taller = _bash_screen("\n".join(f"   │ echo {i}" for i in range(70)) + "\n   Echo")
    assert parse_permission_dialog(taller) is None


def test_parse_permission_dialog_takes_only_a_column_0_rule():
    # Indented, it's a reply's hr or a command's line, not the dialog's edge.
    screen = "\n".join(
        [_RULE, " Bash command", "   touch probe.txt", " Do you want to proceed?", " ❯ 1. Yes", "   2. No", "", _FOOTER]
    )
    assert parse_permission_dialog(screen) is not None
    assert parse_permission_dialog(screen.replace(_RULE, "  " + _RULE)) is None


def test_parse_permission_dialog_needs_the_footer_last_and_yes_right_under_the_question():
    bash = _dialog("bash.txt")
    assert parse_permission_dialog(bash + "$ ") is None  # a shell that cat'd it
    assert parse_permission_dialog(bash.replace(" ❯ 1. Yes", " ❯ 1. Allow")) is None
    assert parse_permission_dialog(bash.replace(" Do you want to proceed?\n", " Do you want to proceed?\n\n")) is None


def test_dialog_open_sees_permission_and_choice_dialogs():
    for name, *_ in _FIXTURE_KEYS:
        assert dialog_open(_dialog(name))
    assert dialog_open(_ASK)
    assert dialog_open(_ASK_YES)
    assert not dialog_open(_IDLE)
    assert not dialog_open(_QUOTED)
    assert not dialog_open("")


def test_a_dialog_with_the_cursor_on_option_2_is_still_open_and_still_matches():
    moved = (
        _dialog("bash.txt").replace(" ❯ 1. Yes", "   1. Yes").replace("   2. Yes, and always", " ❯ 2. Yes, and always")
    )
    assert dialog_open(moved)
    # `1` picks Yes wherever the cursor is, so Allow still applies.
    assert dialog_matches(parse_permission_dialog(moved), "Bash", _FIXTURE_KEYS[0][2])


def test_dialog_open_fails_closed_on_a_dialog_it_cannot_parse():
    # A narrow pane wraps the question: no Allow, and no Reply typed into it.
    narrow = _dialog("edit.txt").replace(
        " Do you want to make this edit to notes.md?", " Do you want to make this\n edit to notes.md?"
    )
    assert parse_permission_dialog(narrow) is None
    assert dialog_open(narrow)
    # A row under the footer (a new status line, say): the same.
    trailing = _dialog("bash.txt") + "  ⏵⏵ accept edits on"
    assert parse_permission_dialog(trailing) is None
    assert dialog_open(trailing)


@pytest.mark.parametrize(("name", "tool", "key"), _FIXTURE_KEYS)
def test_escapes_in_the_capture_neither_hide_the_dialog_nor_reach_the_match(name, tool, key):
    # capture() keeps escapes (-e): colon-form SGR and OSC 8 links, which
    # _ANSI_SGR_RE misses, on every row and around the names that matter.
    screen = "\n".join(f"\x1b[4:3m{row}\x1b[0m" if row else row for row in _dialog(name).split("\n"))
    for word in ("probe.txt", "a.txt", "notes.md"):
        screen = screen.replace(word, f"\x1b]8;;http://x\x1b\\{word}\x1b]8;;\x1b\\")
    parsed = parse_permission_dialog(screen)
    assert parsed is not None
    assert "\x1b" not in parsed["text"]
    assert dialog_matches(parsed, tool, key)
    assert dialog_open(screen)


def test_truecolour_and_bel_terminated_links_are_stripped_too():
    bash = _dialog("bash.txt").replace(
        " ❯ 1. Yes",
        " \x1b[38;2;177;185;249m❯\x1b[39m \x1b[38;2;153;153;153m1.\x1b[39m \x1b[38;2;177;185;249mYes\x1b[39m",
    )
    assert dialog_matches(parse_permission_dialog(bash), "Bash", _FIXTURE_KEYS[0][2])
    write = _dialog("write.txt").replace(
        "create notes.md?", "create \x1b]8;;file:///tmp/probe/notes.md\x07notes.md\x1b]8;;\x07?"
    )
    parsed = parse_permission_dialog(write)
    assert parsed is not None and parsed["shown_path"] == "notes.md"
    assert dialog_matches(parsed, "Write", "/tmp/probe/notes.md")


# ── The hook's half of the match. pane_permission_hook.py runs on bare
# python3 and can't import periscope, so what both sides share is mirrored,
# and pinned here.


def test_verifiable_tools_agree_with_the_hook():
    from periscope import panes

    assert panes.VERIFIABLE_TOOLS == hook.VERIFIABLE_TOOLS


def test_hidden_controls_agree_with_the_hook():
    # The hook strips them from its key; the screen side must strip the same.
    from periscope import panes

    every = "".join(map(chr, range(0x110000)))
    assert set(panes._HIDDEN_RE.findall(every)) == set(hook._HIDDEN_RE.findall(every))


@pytest.mark.parametrize(
    ("name", "tool", "tool_input"),
    [
        ("bash.txt", "Bash", {"command": "touch probe.txt", "description": "Create empty probe.txt file"}),
        ("bash_narrow.txt", "Bash", {"command": "touch probe.txt", "description": "Create empty probe.txt file"}),
        ("bash_multiline.txt", "Bash", {"command": "touch a.txt\ntouch b.txt", "description": "Create two files"}),
        ("bash_requires_approval.txt", "Bash", {"command": _PY_COMMAND, "description": _PY_DESCRIPTION}),
        ("write.txt", "Write", {"file_path": "/tmp/probe/notes.md", "content": "hello\n"}),
        ("edit.txt", "Edit", {"file_path": "/tmp/probe/notes.md", "old_string": "hello", "new_string": "goodbye"}),
    ],
)
def test_the_hooks_key_for_each_captured_request_matches_its_dialog(name, tool, tool_input):
    key = hook.match_key(tool, tool_input)
    assert key == next(k for n, _t, k in _FIXTURE_KEYS if n == name)
    assert dialog_matches(parse_permission_dialog(_dialog(name)), tool, key)


def test_a_hidden_control_in_a_command_does_not_break_the_match():
    command = "touch\N{ZERO WIDTH SPACE} probe.txt\N{SOFT HYPHEN}"
    key = hook.match_key("Bash", {"command": command, "description": "Create empty probe.txt file"})
    screen = _bash_screen(f"   {command}\n   Create empty probe.txt file")
    assert dialog_matches(parse_permission_dialog(screen), "Bash", key)


@pytest.mark.parametrize(
    "name", ["bash.txt", "bash_multiline.txt", "bash_narrow.txt", "bash_requires_approval.txt", "edit.txt", "write.txt"]
)
def test_parse_pane_reads_a_permission_dialog_as_needs_input(name):
    # THI-435: its footer, "Esc to cancel · Tab to amend", is outside
    # NEEDS_INPUT_FOOTER_RE, and the dialog hides the composer and status
    # line, so an unmapped pane read as a shell typing "1. Yes".
    parsed = parse_pane(_dialog(name))
    assert parsed["agent"] == "claude"
    assert parsed["state"] == "needs-input"
    assert parsed["needs_input"] is True
    assert parsed["pending_input"] is None


# ── composer_ready: the plain, empty ❯ prompt a reply needs ────────────
# Real Claude Code 2.1.280 captures (capture-pane -e, 100 columns, escapes
# kept), the probe's scratch path in the banner replaced by /tmp/probe.
_COMPOSER = Path(__file__).parent / "fixtures" / "composer"


def _composer_capture(name: str) -> str:
    return (_COMPOSER / name).read_text()


def _with_composer_row(row: str) -> str:
    # The idle capture with its composer row swapped for `row`.
    lines = _composer_capture("idle.txt").split("\n")
    assert lines[6].startswith("\x1b[39m❯")
    lines[6] = row
    return "\n".join(lines)


@pytest.mark.parametrize(
    ("screen", "ready"),
    [
        # `❯ Try "fix lint errors"`, the suggestion dim (SGR 2).
        (lambda: _composer_capture("idle.txt"), True),
        (lambda: _with_composer_row("\x1b[39m❯\xa0"), True),
        # Shell mode: `!` instead of `❯`, its rules pink, `! for shell mode` in
        # the footer. Enter would run the text as a shell command, and this
        # fresh session has no scrollback `❯` row a fallback scan could find.
        (lambda: _composer_capture("bash_empty.txt"), False),
        (lambda: _composer_capture("bash_draft.txt"), False),
        # Shell mode with no suggestion: nothing after the glyph, still not `❯`.
        (lambda: _with_composer_row("!\xa0"), False),
        # A typed draft is drawn in the default fg; a pasted block is grey
        # but is the draft.
        (lambda: _with_composer_row("\x1b[39m❯\xa0half a thought"), False),
        (lambda: _with_composer_row("\x1b[39m❯\xa0\x1b[38;5;240m[Pasted text #1 +40 lines]\x1b[39m"), False),
        # Any other glyph opening the composer.
        (lambda: _with_composer_row("#\xa0\x1b[2mremember this\x1b[0m"), False),
        # A two-row composer is a multi-line draft.
        (lambda: _with_composer_row("\x1b[39m❯\xa0\n  second line"), False),
        # A dialog has one rule and no composer.
        (lambda: _dialog("bash.txt"), False),
        (lambda: "tom@mac periscope % \n", False),
    ],
    ids=[
        "idle-suggestion",
        "idle-empty",
        "shell-mode-empty",
        "shell-mode-draft",
        "shell-mode-bare",
        "typed-draft",
        "pasted-block",
        "other-glyph",
        "two-rows",
        "permission-dialog",
        "no-composer",
    ],
)
def test_composer_ready(screen, ready):
    assert composer_ready(screen()) is ready


# What a Claude that exited leaves: its last frame (composer and footer), then
# the shell's output and prompt under it.
_AFTER_EXIT = (
    "\nResume this session with:\nclaude --resume 2f0c7d3e-5d8e-4b1a-9c55-0d7a1e2b3c4d\n"
    "tom@mac periscope % git status\nOn branch main\ntom@mac periscope % \n"
)


def test_a_leftover_composer_above_a_shell_is_not_ready():
    screen = _composer_capture("idle.txt").rstrip("\n") + _AFTER_EXIT
    assert composer_ready(_composer_capture("idle.txt"))
    assert not composer_ready(screen)
    assert not composer_holds(screen.replace('\x1b[2mTry "fix lint errors"', "Postgres"), "Postgres")


def test_a_composer_left_by_a_claude_that_just_exited_is_not_ready():
    # Right after exit nothing has pushed the frame up yet: "Press Ctrl-C again
    # to exit", the resume hint and the prompt fit inside _FOOTER_REACH.
    screen = _composer_capture("idle.txt").rstrip("\n") + (
        "\n  Press Ctrl-C again to exit\n\nResume this session with:\n"
        "claude --resume 66bbba62-eef3-4417-bd6d-7f2cd292c5b3\n➜  periscope git:(main) ✗ \n"
    )
    assert not composer_ready(screen)
    assert parse_pane(screen)["agent"] is None


def test_a_claude_with_no_status_line_parses_as_claude():
    # No statusLine configured at all (the default): THI-434.
    parsed = parse_pane(_composer_capture("idle.txt"))
    assert parsed["agent"] == "claude"
    assert parsed["state"] == "idle"
    assert parsed["context_pct"] is None


def _named(screen: str) -> str:
    # The capture's top rule as a named session draws it: the name at its
    # right end (live 2.1.x pane, escapes kept).
    lines = screen.split("\n")
    assert lines[5].startswith("\x1b[38;2;136;136;136m─")
    grey = "\x1b[38;2;136;136;136m"
    lines[5] = f"{grey}{'─' * 100}\x1b[39m {grey}thi-416-banner\x1b[39m {grey}─\x1b[39m"
    return "\n".join(lines)


def test_a_named_sessions_composer_is_still_the_composer():
    # THI-416: the name hid the composer, so with no session file to say
    # otherwise the pane read as a shell, its footer as the reply, and a reply
    # got a 409. The draft check still applies under a named rule.
    screen = _named(_composer_capture("idle.txt"))
    assert parse_pane(screen)["agent"] == "claude"
    assert composer_ready(screen)
    assert not composer_ready(_named(_with_composer_row("\x1b[39m❯\xa0half a thought")))


def test_a_footer_of_a_few_rows_still_reads_as_ready():
    # Live 2.1.280 panes show 2-4 footer rows: mode hint, warnings, a status line.
    extra = "\n  17% | ↑30k ↓74 | $0.50 | Opus 4.7 (1M context)\n  ⎿ 2 background tasks\n"
    assert composer_ready(_composer_capture("idle.txt").rstrip("\n") + extra)


_REPLY = "CI failed on #12: lint, unit. Please investigate and fix."


@pytest.mark.parametrize(
    ("screen", "holds"),
    [
        (lambda: _with_composer_row(f"\x1b[39m❯\xa0{_REPLY}"), True),
        # Wrapped onto a second row, mid-word: whitespace is squashed out.
        (lambda: _with_composer_row(f"\x1b[39m❯\xa0{_REPLY[:20]}\n  {_REPLY[20:]}"), True),
        # A long paste Claude collapsed: the composer was empty, so it's ours.
        (lambda: _with_composer_row("\x1b[39m❯\xa0\x1b[38;5;240m[Pasted text #1 +3 lines]\x1b[39m"), True),
        # Not there yet.
        (lambda: _composer_capture("idle.txt"), False),
        (lambda: _with_composer_row("\x1b[39m❯\xa0"), False),
        # The same words as a dim suggestion are not the paste.
        (lambda: _with_composer_row(f"\x1b[39m❯\xa0\x1b[2m{_REPLY}\x1b[0m"), False),
        # Something else is in the composer.
        (lambda: _with_composer_row("\x1b[39m❯\xa0rm -rf build"), False),
        # Shell mode: Enter would run it.
        (lambda: _with_composer_row(f"!\xa0{_REPLY}"), False),
        # A dialog took focus: no composer.
        (lambda: _dialog("bash.txt"), False),
    ],
    ids=[
        "typed",
        "wrapped",
        "collapsed-paste",
        "suggestion-only",
        "empty",
        "same-words-as-suggestion",
        "other-text",
        "shell-mode",
        "dialog",
    ],
)
def test_composer_holds(screen, holds):
    assert composer_holds(screen(), _REPLY) is holds


# Real 2.1.280 captures of the composer just after a bracketed paste: a short
# reply shown as typed (default fg), and 29 lines collapsed to a placeholder
# (its footer reads "paste again to expand").
_PASTED_SHORT = "CI failed on #7: test (ubuntu, 3.12). Please investigate and fix."


def test_a_real_short_paste_is_held_and_only_that_text():
    screen = _composer_capture("pasted_short.txt")
    assert composer_holds(screen, _PASTED_SHORT)
    assert not composer_holds(screen, "CI failed on #8: lint. Please investigate and fix.")
    assert not composer_ready(screen)


def test_a_real_collapsed_paste_is_held_by_its_placeholder():
    screen = _composer_capture("pasted_long.txt")
    assert composer_holds(screen, "\n".join(f"line {i}: something to fix" for i in range(29)))
    assert not composer_ready(screen)


def test_composer_holds_compares_the_start_of_the_reply():
    # The first look saw an empty composer; this text isn't the reply.
    assert not composer_holds(_with_composer_row("\x1b[39m❯\xa0Postgres is down"), "Postgres, please")
    assert composer_holds(_with_composer_row("\x1b[39m❯\xa0Postgres, please"), "Postgres, please")


def _over_composer(rows: str, composer_row: str = "\x1b[39m❯\xa0Postgres, please") -> str:
    """The idle capture with `rows` drawn just above the composer's top rule,
    as a mid-redraw capture can catch a dialog's top half."""
    screen = _with_composer_row(composer_row)
    rule = "\x1b[38;2;136;136;136m" + "─" * 100
    assert screen.count(rule) == 2
    return screen.replace(rule, rows.rstrip("\n") + "\n" + rule, 1)


@pytest.mark.parametrize(
    "rows",
    [
        # The dialog's own full-width rule, header and question, options not yet drawn.
        "─" * 100 + "\n Bash command\n\n   rm -rf build\n\n Do you want to proceed?",
        # Its question with `1. Yes` under it, the cursor there or moved down.
        " Do you want to proceed?\n ❯ 1. Yes",
        " Do you want to proceed?\n   1. Yes\n ❯ 2. Yes, and don't ask again",
        # `1. Yes` under the cursor, the question cut off above.
        " ❯ 1. Yes\n   2. No",
        # Its footer.
        " Esc to cancel · Tab to amend",
    ],
    ids=["rule-and-question", "question-and-yes", "question-then-yes-cursor-below", "cursor-on-yes", "footer"],
)
def test_a_half_drawn_dialog_above_the_composer_refuses_both_looks(rows):
    assert not composer_holds(_over_composer(rows), "Postgres, please")
    assert not composer_ready(_over_composer(rows, "\x1b[39m❯\xa0"))


def test_a_question_asked_in_prose_above_the_composer_is_fine():
    # How Claude asks in a reply, which is what a reply answers: no rule, no
    # options under it, no footer.
    rows = "⏺ I've drafted the migration.\n\n  Do you want to run it now?"
    assert composer_holds(_over_composer(rows), "Postgres, please")
    assert composer_ready(_over_composer(rows, "\x1b[39m❯\xa0"))


# ---------- Antigravity composer chrome ----------

_AGY_FIXTURES = Path(__file__).parent / "fixtures" / "antigravity" / "1.5.24"


@pytest.mark.parametrize(
    ("screen", "state"),
    [
        ("working", "working"),
        # A `└ Tip:` line between the spinner row and the composer.
        ("working_tip", "working"),
        # A four-row task list between the progress row and the composer.
        ("working_tasks", "working"),
        # A queued message under the task list, and the hint it brings ("Press
        # up to edit queued messages", indented). This screen once read idle:
        # the indent parsed as no hint, and the progress row was out of reach.
        # Transcribed from a screenshot of the live pane, not captured bytes.
        ("working_queued", "working"),
        # A background task's panel, under a rule of its own, between the
        # composer and the footer.
        ("working_panel", "working"),
        # That panel with no progress row (derived from working_panel; not
        # seen live).
        ("idle_panel", "idle"),
        ("idle", "idle"),
        # Typing blanks the hint; the composer is still waiting on the user.
        ("composing", "idle"),
        # "esc to cancel" with no spinner: an overlay over an idle composer.
        ("overlay", "unknown"),
        # No composer under a rule: the login menu says nothing about a turn.
        ("login", "unknown"),
    ],
)
def test_antigravity_state_reads_the_composer_chrome(screen, state):
    assert antigravity_state((_AGY_FIXTURES / f"{screen}.txt").read_text()) == state


def _with_last_row(content: str, row: str) -> str:
    return "\n".join([*content.rstrip().splitlines()[:-1], row])


# A statusLine script's row with a gap and ` · `, as agy's own footer has.
_AGY_SCRIPT_ROW = "~/dev/api  main · Gemini Neon · 15%"


@pytest.mark.parametrize(
    ("screen", "state"),
    [
        ("idle", "idle"),
        # Its "esc to cancel" is hidden, so nothing tells it from an idle composer.
        ("overlay", "idle"),
    ],
)
def test_antigravity_state_reads_no_hint_in_a_status_line(screen, state):
    content = (_AGY_FIXTURES / f"{screen}.txt").read_text()
    assert antigravity_state(_with_last_row(content, _AGY_SCRIPT_ROW)) == state


@pytest.mark.parametrize("last_row", [_AGY_SCRIPT_ROW, "          auto · Gemini 4 Neon · high"])
def test_antigravity_state_is_unknown_without_a_hint_for_a_progress_row_it_cannot_reach(last_row):
    tasks = (_AGY_FIXTURES / "working_tasks.txt").read_text()
    content = tasks.replace("     \x1b[90m○\x1b[39m Watch", "a row agy never drew\n     \x1b[90m○\x1b[39m Watch")
    assert content != tasks
    assert antigravity_state(_with_last_row(content, last_row)) == "unknown"


@pytest.mark.parametrize(
    ("screen", "state"),
    [
        # Transcribed from a live pane's plain capture, its text replaced.
        ("working_panel", "working"),
        ("idle", "idle"),
        ("trust", "unknown"),
    ],
)
def test_antigravity_state_reads_live_screens_with_a_status_line(screen, state):
    assert antigravity_state((_AGY_FIXTURES.parent / "1.6.1" / f"{screen}.txt").read_text()) == state


# idle_panel's footer goes on after the effort level: ` · 1 task(s) · /`.
@pytest.mark.parametrize("screen", ["idle", "idle_panel"])
def test_antigravity_state_is_unknown_for_a_hint_it_has_not_seen(screen):
    content = (_AGY_FIXTURES / f"{screen}.txt").read_text().replace("? for shortcuts", "enter to approve")
    assert antigravity_state(content) == "unknown"


def test_antigravity_state_is_unknown_for_a_progress_row_under_the_idle_hint():
    # Never seen together; they contradict each other, so neither is believed.
    content = (_AGY_FIXTURES / "working.txt").read_text().replace("esc to cancel", "? for shortcuts")
    assert antigravity_state(content) == "unknown"


def test_antigravity_state_is_never_idle_under_a_hint_it_has_not_seen():
    # An indented hint is still a hint: with no progress row it is unknown.
    content = (_AGY_FIXTURES / "idle.txt").read_text().replace("? for shortcuts", "  Press up to edit queued messages")
    assert antigravity_state(content) == "unknown"


def test_antigravity_state_does_not_take_a_transcript_separator_for_the_composer():
    # The 60-column rule over a sent message has a `>` row under it too.
    content = (_AGY_FIXTURES / "working_tasks.txt").read_text().rsplit("\x1b[94m>\x1b[39m\n", 1)[0]
    assert antigravity_state(content + "esc to cancel   auto · Gemini 4 Neon · high\n") == "unknown"


@pytest.mark.parametrize(
    ("screen", "shown"),
    [
        ("1.5.24/idle", True),
        ("1.5.24/composing", True),
        ("1.5.24/login", False),
        ("1.6.1/idle", True),
        # Its `> Yes, I trust this folder` row sits where a composer's `>` row does, but between no rules.
        ("1.6.1/trust", False),
    ],
)
def test_antigravity_composer_shown_only_where_a_paste_lands_in_it(screen, shown):
    # The login menu and the folder-trust dialog take an Enter as a choice.
    assert antigravity_composer_shown((_AGY_FIXTURES.parent / f"{screen}.txt").read_text()) is shown


@pytest.mark.parametrize(("screen", "ready"), [("early", False), ("trust", False), ("hooks", False), ("ready", True)])
def test_codex_composer_ready_only_after_the_startup_dialogs(screen, ready):
    # The early screen draws the same composer, and an Enter in the trust dialog that follows it trusts the folder.
    content = (_AGY_FIXTURES.parents[1] / "codex" / "0.180.0" / f"{screen}.txt").read_text()
    assert codex_composer_ready(content) is ready
    # At the `ultra` effort the composer's glyph is `»`.
    assert codex_composer_ready(content.replace("›", "»")) is ready


def test_antigravity_state_ignores_a_spinner_far_above_the_composer():
    # A braille glyph in the conversation is output, not the progress row.
    content = "⣯  spinner art in a reply\none\ntwo\nthree\n" + (_AGY_FIXTURES / "idle.txt").read_text()
    assert antigravity_state(content) == "idle"


def test_antigravity_state_reads_only_the_progress_rows_shape_as_a_spinner():
    # A reply's last line opening with a braille glyph sits where the progress
    # row would; it lacks that row's two-space gap, so the pane is still idle.
    idle = (_AGY_FIXTURES / "idle.txt").read_text()
    assert antigravity_state("⠙ Building...\n" + idle.split("\n", 1)[1]) == "idle"


def test_antigravity_screen_splits_the_conversation_from_the_progress_block():
    conversation, progress = antigravity_screen((_AGY_FIXTURES / "working_tasks.txt").read_text())
    assert conversation[-1].startswith("● Editing 1 file")
    assert conversation[1] == "> implement 1 in a worktree and open a PR for it"
    # The spinner frame is gone: it animates, and is no part of the step text.
    assert progress[0] == "2/4 steps · Running command..."
    assert [row.split()[-1] for row in progress[1:]] == ["branch", "change", "push", "checks"]


def test_antigravity_screen_has_no_progress_block_when_idle():
    conversation, progress = antigravity_screen((_AGY_FIXTURES / "idle.txt").read_text())
    assert conversation == ["● Edited 1 file (plugin.json) (ctrl+o to expand)"]
    assert progress == []


def test_antigravity_screen_reads_the_work_under_the_users_own_status_line():
    # With no screen to read, the narrator skips the pane and its window keeps the name `agy`.
    conversation, progress = antigravity_screen((_AGY_FIXTURES.parent / "1.6.1" / "working_panel.txt").read_text())
    assert conversation[0] == "● Spawned 2 subagents"
    assert progress[0] == "0/2 steps · Generating..."
    assert "✦" not in "\n".join([*conversation, *progress])


# The banner as the live pane printed it at start, with the account replaced.
_AGY_BANNER = (
    "      ▄▀▀▄        Antigravity CLI 1.5.24\n     ▀▀▀▀▀▀       someone@example.com (Google AI Pro)\n"
    "    ▀▀▀▀▀▀▀▀      Gemini 4 Neon (High)\n\n"
)


def test_antigravity_screen_starts_under_the_last_banner():
    # Above the banner: what the shell printed before agy ran, and an earlier
    # agy's last screen. Neither is this agy's work, and the banner's own rows
    # carry the account's email.
    earlier = (
        "$ env\nAPI_TOKEN=hunter2\n● Ran (an earlier agy)\n" + "─" * 147 + "\n>\n" + "─" * 147 + "\n? for shortcuts\n\n"
    )
    conversation, _ = antigravity_screen(earlier + _AGY_BANNER + (_AGY_FIXTURES / "working_tasks.txt").read_text())
    text = "\n".join(conversation)
    assert "> implement 1 in a worktree and open a PR for it" in text
    for absent in ("hunter2", "an earlier agy", "example.com", "Gemini 4 Neon (High)", "? for shortcuts"):
        assert absent not in text


@pytest.mark.parametrize(
    ("screen", "edit"),
    [
        # No composer on screen.
        ("login", lambda c: c),
        # "esc to cancel" over an idle composer: an overlay antigravity_state reads as unknown.
        ("overlay", lambda c: c),
        # A just-started agy: its banner and an empty composer.
        ("idle", lambda c: _AGY_BANNER + c.split("\n", 1)[1]),
        # Only a slash command and its reply.
        ("idle", lambda c: "> /model\n  ⎿  Model set to Gemini 4 Neon (High)\n" + c.split("\n", 1)[1]),
        # A progress row the walk up from the composer cannot reach: its spinner
        # and timer would sit among the conversation rows and change every tick.
        (
            "working_tasks",
            lambda c: c.replace("     \x1b[90m○\x1b[39m Watch", "a row agy never drew\n     \x1b[90m○\x1b[39m Watch"),
        ),
    ],
)
def test_antigravity_screen_is_none_without_work_it_can_tell_apart(screen, edit):
    assert antigravity_screen(edit((_AGY_FIXTURES / f"{screen}.txt").read_text())) is None


@pytest.mark.parametrize(("screen", "absent"), [("working_tip", "Tip:"), ("working_queued", "alt+m")])
def test_antigravity_progress_block_leaves_out_tips_and_queued_messages(screen, absent):
    # A product tip is not a task, and a queued message is work not started.
    _, progress = antigravity_screen((_AGY_FIXTURES / f"{screen}.txt").read_text())
    assert "Running command..." in progress[0]
    assert absent not in "\n".join(progress)


# ── Verbatim question extraction ─────────────────────────────────────────


def test_parse_choice_dialog_question_reads_ask_user_question_variants():
    assert parse_pane(_ASK)["question"] == "Which database should I use?"
    assert parse_pane(_ASK_YES)["question"] == "Do you want to run npm publish now?"

    # Cursor moved to option 2, multi-line wrapped question, multi-tab header.
    wrapped = "\n".join(
        [
            _RULE,
            " ← ☐ Storage  ☐ Auth  ✔ Submit →",
            "",
            "Should we store the cache in SQLite",
            "or keep it in memory across restarts?",
            "",
            "  1. SQLite",
            "❯ 2. In memory",
            "",
            _ASK_FOOTER,
        ]
    )
    assert (
        parse_pane(wrapped)["question"] == "Should we store the cache in SQLite or keep it in memory across restarts?"
    )

    # Fails closed when there is no column-0 rule above option 1, or when
    # scrollback sits between the rule and option 1.
    no_rule = "⏺ Some prose\nWhich one?\n❯ 1. A\n  2. B\n" + _ASK_FOOTER
    assert parse_pane(no_rule)["question"] is None
    rule_above_scrollback = "\n".join([_RULE, "⏺ Earlier reply", "Which one?", "❯ 1. A", "  2. B", _ASK_FOOTER])
    assert parse_pane(rule_above_scrollback)["question"] is None


def test_parse_pane_question_for_permission_dialogs_only_uses_specific_file_questions():
    assert parse_pane(_dialog("write.txt"))["question"] == "Do you want to create notes.md?"
    assert parse_pane(_dialog("edit.txt"))["question"] == "Do you want to make this edit to notes.md?"
    # Bash's generic "Do you want to proceed?" adds nothing over the fallback.
    assert parse_pane(_dialog("bash.txt"))["question"] is None


def test_parse_pane_question_extracts_final_paragraph_of_soft_question_without_chrome():
    screen = "\n".join(
        [
            "⏺ I compared dev and staging configs and they diverge on line 42.",
            "",
            "  Should I keep the new timeout",
            "  or revert to 5s?",
            "✻ Brewed for 8s",
            _RULE,
            "❯ ",
            _RULE,
            "  24% | ↑235k ↓479 | $17.04 | Opus 4.7 (1M context)",
            "  should this footer leak?",
        ]
    )
    parsed = parse_pane(screen)
    assert parsed["asked_question"] is True
    assert parsed["question"] == "Should I keep the new timeout or revert to 5s?"

    # Single-paragraph wrapped question strips leading ⏺ cleanly.
    single = "\n".join(["⏺ Should I deploy", "  to staging?", "✻ Brewed for 3s", _RULE, "❯ ", _RULE])
    assert parse_pane(single)["question"] == "Should I deploy to staging?"

    # A tool header ending in '?' is never a question.
    tool_q = "\n".join(['⏺ periscope - notify (MCP)(message: "ok?")', "✻ Brewed for 2s", _RULE, "❯ ", _RULE])
    parsed_tool = parse_pane(tool_q)
    assert parsed_tool["asked_question"] is False
    assert parsed_tool["question"] is None

    # A tool-ending turn (⎿ above ✻) must not walk back into an earlier turn's '?'.
    tool_turn = "\n".join(
        [
            "⏺ Earlier question?",
            "✻ Brewed for 5s",
            "⏺ Bash(echo ok)",
            "  ⎿  ok",
            "✻ Brewed for 2s",
            _RULE,
            "❯ ",
            _RULE,
        ]
    )
    parsed_tool_turn = parse_pane(tool_turn)
    assert parsed_tool_turn["asked_question"] is False
    assert parsed_tool_turn["question"] is None

    # Non-question idle pane publishes no question.
    idle = "⏺ Merged the PR.\n✻ Brewed for 3s\n" + _RULE + "\n❯ \n" + _RULE + "\n"
    assert parse_pane(idle)["question"] is None


@pytest.mark.parametrize(
    "above, footer, writing, plan_mode",
    [
        # Live 2.1.x screens: the spinner line goes away while an answer streams.
        ("⏺ Canals", "⏸ plan mode on (shift+tab to cycle) · esc to interrupt · ← 2 agents", True, True),
        ("⏺ Canals", "⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt", True, False),
        (
            "✽ Perambulating… (7s · ↓ 1.0k tokens)",
            "⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt",
            False,
            False,
        ),
        ("✻ Worked for 40s · done 8:44 PM", "⏸ plan mode on (shift+tab to cycle)", False, True),
        ("⏺ It says plan mode on, esc to interrupt", "⏵⏵ auto mode on (shift+tab to cycle)", False, False),
    ],
)
def test_parse_pane_reads_writing_and_plan_mode_from_the_footer(above, footer, writing, plan_mode):
    rule = "─" * 90
    parsed = parse_pane(f"{above}\n\n{rule}\n❯\xa0\n{rule}\n  📁 repo 🌿 main\n  {footer}\n")
    assert (parsed["agent"], parsed["writing"], parsed["plan_mode"]) == ("claude", writing, plan_mode)


def test_parse_pane_reads_the_spinner_above_a_task_list_and_a_long_draft():
    tasks = "\n".join(f"  ◻ Task {n}" for n in range(8))
    draft = "\n".join(f"  line {n} of a draft" for n in range(8))
    screen = f"✽ Perambulating… (7s)\n{tasks}\n\n{NAMED_RULE}\n❯ a draft\n{draft}\n{RULE}\n  ⏵⏵ auto mode on · esc to interrupt\n"
    parsed = parse_pane(screen)
    assert (parsed["spinner"], parsed["writing"]) == ("Perambulating", False)


def test_parse_pane_names_a_compaction_in_the_spinner():
    rule = "─" * 90
    screen = f"❯ /compact\n\n✽ Compacting conversation… (6s)\n\n{rule}\n❯\xa0\n{rule}\n  ⏵⏵ auto mode on · esc to interrupt\n"
    assert parse_pane(screen)["spinner"] == "Compacting"
