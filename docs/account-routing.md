# Account & model routing (`launch_policy.py`, `usage.choose_launch`)

Every unnamed Claude launch — launcher New Tab, ⌘K unified open, MCP
`spawn_claude` / `resume_session`, the dashboard resume button, move-account —
resolves its account and model through `usage.choose_launch(account, model)`.
That is the one choke point; the policy it applies lives in
`periscope/launch_policy.py`, pure, tested as a table in
`tests/test_launch_policy.py`.

## Where the readings come from

Periscope does not fetch plan usage. [Headroom](https://github.com/tomplex/headroom),
a menu-bar app, polls each account's meters every 5 minutes, keeps the samples
and computes the projections (`projected_percent`, `limit_at`, `hot`), and
shows them. `usage.cached_plan_usage` reads its `GET /usage` on
`127.0.0.1:17380` (re-read every `HEADROOM_REFRESH_S`, off the request path,
also while no dashboard is open). Periscope's account registry and Headroom's
`~/.config/headroom/accounts.json` are matched by id.

**Headroom not running, or an account it does not list: no data.** Rule 9
applies: every unnamed launch goes to the default account with no model
override. The last reading survives one failed read and is dropped at the
second (about 30s): one slow answer must not reroute a launch, and stale meters
must not keep steering them. One WARNING per outage. A reading that Headroom
fetched more than 10 minutes ago (`HEADROOM_STALE_S`, two of its refetches) is
no data either, for that account only.

Periscope shows no meters and sends no usage banners; Headroom does both. What
periscope keeps is what it decides from the readings: the rules below, the
header chips and the walls.

## Objective

At each account's weekly reset, its Fable sub-limit and its weekly-all meter
are both at 100%. Any headroom at reset is waste.

Two measured facts shape the rules (five weeks of samples, 2026-08-19 →
09-08):

- **Weekly resets are a fixed cadence** (B: Wed 23:00; A: Sun 10:00), even
  when the first use after a reset comes a day later. An unused meter reports
  its next reset (`usage_samples`, December 2026). Nothing periscope does can
  move a weekly reset.
- **The 5h session window is anchored at its first message**; a closed window
  reports `resets_at = null` (last read in September 2026). An account with no
  5h limit (a verified Ultra plan) has no `session` meter at all: the endpoint
  answers `five_hour: null`.
- Fable's weekly sub-limit is ~half of weekly-all, so draining an account
  means Fable *and then* a non-Fable model.

## The rules

| # | Rule | Why |
|---|---|---|
| 1 | Accounts are ordered by weekly-all `resets_at`, soonest first; null sorts last; registry order breaks ties | Earliest-deadline-first: the budget expiring soonest is drained first. Null = no known deadline, so not urgent. Deterministic so `/api/state.launch_default` and a spawn agree |
| 2 | Within an account: `fable`, then `opus[1m]` | Opus is not a fallback; it is how the non-Fable half of the week gets used |
| 3 | A pair is skipped only when **walled**: session ≥100, weekly-all ≥100, or the model's sub-limit ≥100 | No projection on the weekly axis — leaving an account before it walls preserves exactly the headroom the objective burns |
| 4 | The sub-limit meter is matched by prefix (`week_fable`, `week_fable_*`) | Keys are slugified display names; an exact match stops walling the day the name becomes "Fable 5.1" |
| 5 | An account whose session is **on pace to wall within the next hour** (`limit_at` set and ≤ 60 min out) is skipped on a first pass; a second pass ignores pressure when the first finds nothing (every account pressured, or the unpressured ones walled) | Session headroom is a rate limit, not a budget: the other window costs nothing to use and two windows in parallel is 2× the daily rate. The horizon: the 1h burn slope is reliable about an hour out and no further — a wall projected two hours ahead at 17:30 mostly never arrives as evening usage tails off, and rerouting on it moved spawns off an account that was about to be fine (2026-09-08) |
| 6 | Everything walled → the account whose session resets soonest | Blocked either way; minimize the wait |
| 7 | An explicit account (call arg or header pin) is never rerouted; the model is still chosen within it. An explicit model (arg or pin) fixes the model; the account is chosen against that model's sub-limit. An account pin naming no registered account is ignored | Pins override one axis each. `account_config_dir` fails open to the default on an unknown id, so honoring a stale pin would silently reroute every spawn |
| 8 | `spawn_model`: `"auto"` (or unset) = rules 2–3; `"default"` = no `ANTHROPIC_MODEL`; an alias = pinned | Stored literally — coercing `default` to unset would silently turn "no override" into "chooser decides". A pin clicked to `default` before this landed was stored as unset and now reads as `auto`; click `default` again to restore it |
| 9 | No usage data → the explicit account, else `default`; the explicit or pinned model, else no override | A launch never waits on usage |

`choose_launch`'s answer is published as `launch_default` on every
`/api/state` poll; the header chips render `auto → fable` / `auto → B` from
it and the launcher preselects from it, sending both values explicitly.

## Not routed

Resurrect (`resurrect.py`) re-emits a restored pane's OWN account and model
env — it restores intent, it does not choose.

Google's Antigravity quota is Headroom's to show; periscope does not read it.

Effort (`settings.spawn_effort`, the header's third pin): no meter depends on
it, so `launch_policy` never sees it. `choose_launch` copies the pin (or an
explicit per-launch value) onto `Launch.effort` after the policy runs, so it
reaches every spawn path from the same call as the model. It's applied as
`--effort` on the command line, not env (docs/wrapper-profiles.md says why).
`"default"` (or unset) means no flag.

Background-commander jobs (`bg_account`): `claude agents` / `claude stop` are
per-config-dir, and a job whose account is re-resolved between dispatch and
sync is the unkillable-job incident `bg_commander._account_env` documents.

## The agent pin (`settings.spawn_agent`)

The header's `agent` row pins the agent that an unnamed open starts. The ⌘K
omnibox and the launcher preselect it. `POST /api/open` and MCP `open`
without an `agent` start it (`open_ops.open_target`), unless an agent's pane
is already at the dir: that pane is focused (`docs/unified-open.md`). Unset means Claude:
`PATCH /api/settings` stores `"claude"` as unset, because every reader takes
a set pin for another agent. A pinned agent that no pane can run
(`session_status.installed_agents`) also reads as Claude, on the server and
in the header. MCP `spawn_claude`, review prepare and resume always start
Claude, so the Claude pins above keep applying to them.

A pinned non-Claude agent has its own model and effort pins
(`spawn_agent_model`, `spawn_agent_effort`), from the ids its CLI lists
(`agy models`, `codex debug models`). While it is pinned, the header shows
these rows above Claude's account, model and effort rows. Claude's rows stay,
under a "Claude" heading, because every Claude start still reads them.
`ensure_session` gives them only to that agent. `PATCH /api/settings` clears
both when the agent changes, because another CLI refuses those ids. No policy
routes them.

## Moving a running pane (`/api/pane/move-account`)

A preference flip changes only new spawns. Moving a running pane is manual:
the rail's move action resumes the same session on another account in a
second pane (the original stays open — every account dir's `projects` is a
symlink to `~/.claude/projects`, so any account can resume it). The replacement
pane keeps the original pane's wrapper profile (`session_status.pane_profiles`,
via `CLAUDE_WRAPPER_PROFILE`) and passes no model (`--resume` restores the
session's own model).

The destination is `launch_policy.choose_move`: the rules above applied to
every account except the pane's own, with both pins ignored — a pin says where
new work starts, a move is escaping the account a pane is on. Without usage
data it is the first other account in registry order, never the pane's own.
`/api/state.move_targets` publishes the pick per account, the chip is labeled
with it (`→ C`), and the click sends exactly that id. With one registered
account there is no target and no chip.

A resume refuses a session that a live Claude runs. A move skips that check:
the original pane still runs the session. The server refuses
with 409 when the transcript was written to in the last 60s, because two
concurrent appenders would interleave into one JSONL. That guard misreads the
case it matters most for: Claude writes the *limit-reached* message into the
transcript, so a walled pane always looks live. `force=1` skips only that
guard — never the already-resumed-elsewhere one — and the client offers it
as "Move anyway?" on exactly that 409 (matched on the detail's
`session looks live` prefix; the server test and the client test pin the
text together).

## Every account walled — `/api/state.walls`

`launch_policy.walls` answers "can ANY account take an unnamed launch right
now?" with the same `walled(meters, model=…)` that `choose` applies, over every
account with data and the models `choose` would try (the model pin's, else
`FALLBACK_MODELS`). The account pin is ignored, since the question is about
any account. An account without data is not room (as in `choose`), but no data
on every account is not a wall either. When every candidate is walled it
returns `{"until": …}`: the soonest moment some account works again, i.e. the
latest reset among the meters walling it, minimized over accounts and models.
The critter says "Out of usage" on this while a Claude pane that does not work is
open (`static/src/critter/news.js`), so its answer and the launch chip's can't
diverge. Rule 6's hover says the same time ("every meter walled; back Thu 15:00")
rather than the session reset, which a weekly wall outlasts by days.
