// Per-track "+ New tab" launcher. One launcher per track (see Rail.jsx); the
// user picks WHICH branch the new tab lands in, then the launch target to run (Claude
// is preselected), then that target's own options. Enter, the Launch button or
// a double-click on a target starts it.
//
// The branch list spans the track's whole repo, not just what's running:
// live branches (badged), then the repo's other worktrees, then remaining git
// branches with no worktree yet — all from GET /api/open/catalog. Restricting
// it to live branches was the "can't open anything that isn't already open"
// dead end; the omnibox could reach those repos but couldn't aim at a track.
//
// /api/window/new takes URL query parameters (not a JSON body): `session` (a
// TRACK id, not a tmux session name), `exec` (the shell command), and two
// optional cwd hints the branch picker drives:
//   - branch=<name>  → backend resolves it to a worktree, creating one if the
//                      branch has none (checkout when the branch exists, fork
//                      when it doesn't)
//   - cwd=<path>     → land the tab in a worktree path we already know
// With neither, the backend uses the track's repo (or ~/dev for a loose track).
// The `account` param picks the Claude subscription (see launchQuery()).
//
// The opener (__periscopeOpenLauncher) takes the track id — the rail's "+ New
// tab" row calls window.__periscopeOpenLauncher(trackId) (see Rail.jsx).
//
// CSS: #launcher-modal / .launcher-modal-overlay / -card / -head / -sub /
// .launcher-empty / #launcher-session-name; the branch picker's and the chips'
// .launcher-branches / .launcher-branch / -new / -input / .launcher-section;
// the launch targets and their options panel, .launcher-run / -target(s) / -options.
import { computed, signal } from "@preact/signals";
import { useEffect, useRef, useState } from "preact/hooks";
import { multiAccount } from "../accounts.js";
import { BrandMark } from "../chrome/BrandMark.jsx";
import { BRAND_MARKS } from "../chrome/brandMarks.js";
import { PIN_EFFORTS } from "../chrome/SpawnEffortPicker.jsx";
import { useEscape } from "../hooks/useEscape.js";
import { useModalFocus } from "../hooks/useModalFocus.js";
import { MODELS } from "../models.js";
import * as prefs from "../prefs.js";
import { PROFILES, profileQuery, sendsProfile } from "../profiles.js";
import { trackLabel } from "../split/railTree.js";
import {
  accounts, installedAgents, launchDefault, spawnAgent, spawnAgentEffort, spawnAgentModel, tracks, windows,
} from "../store.js";
import { track } from "../track.js";
import { AGENT_META, apiCall, offeredAgents } from "../util.js";

// The open track id (or null). A signal so the singleton modal reacts.
const target = signal(null);
// The element focused when the launcher opened, refocused on close.
let opener = null;
// The picked existing branch (its worktree path is the cwd we POST), or null.
const pickedBranch = signal(null);
// Non-null once the user opts to create a new branch: the typed name (may be "").
const newBranchName = signal(null);
// Branch search text. Empty → the shortlist; non-empty → matches from the full
// list. Transient, cleared on every open.
const branchQuery = signal("");

// Which Claude subscription the new pane runs on (a registered account id).
const account = signal("default");

// Which `claude` wrapper profile the new pane runs under ("default" | "full").
// Seeded from prefs on open and written back on pick — see prefs.getLaunchProfile
// for why this one is sticky while the account is re-derived.
const profile = signal("default");

// Model override for THIS launch ("default" | a Claude alias). Seeded from
// launch_default (what an unnamed launch would get) on every open — picking
// here changes one launch and is not remembered. Carried only by Claude agent
// windows (same guard as the profile, `sendsProfile`).
const model = signal("default");

// Effort override for THIS launch ("default" | a config.EFFORT_LEVELS value).
// Same lifecycle as `model`: seeded from launch_default on open, one launch
// only, Claude agent windows only. Unlike the model, a level locks /effort in
// the pane for its whole session (docs/wrapper-profiles.md).
const effort = signal("default");

// The picked launchTargets() row id. The header's pinned agent on every open.
const picked = signal("claude");

// The agents whose models the launcher lists from their own CLI, and the flags
// their picks become on the agent's command line (config.build_agent_command).
export const CLI_AGENTS = {
  antigravity: { cli: "agy", url: "/api/open/antigravity-models", modelFlag: "--model ", effortFlag: "--effort " },
  codex: { cli: "codex", url: "/api/open/codex-models", modelFlag: "-m ", effortFlag: "-c model_reasoning_effort=" },
};

// Per CLI agent: its models (null while loading, [] when the CLI is missing or
// the call failed) and its model and effort for THIS launch ("default" sends no
// flag). The models load once per page (`agy models` takes ~1.5 s); a failed
// call is tried again on the next pick of the agent.
export const cliAgents = Object.fromEntries(Object.keys(CLI_AGENTS).map((agent) => [agent, {
  models: signal(null), model: signal("default"), effort: signal("default"), requested: false,
}]));

export function loadCliModels(agent) {
  const s = cliAgents[agent];
  if (s.requested) return;
  s.requested = true;
  s.models.value = null;
  apiCall(`${CLI_AGENTS[agent].cli} models`, CLI_AGENTS[agent].url).then((data) => {
    if (data == null) s.requested = false;
    s.models.value = data?.models || [];
  });
}

// The effort levels the CLI lists for `modelId`: none for "default" or a model
// listed without levels. agy refuses a level its model lacks.
// Pure: exported for unit tests.
export function modelEfforts(models, modelId) {
  return (models || []).find((m) => m.id === modelId)?.efforts || [];
}

// The effort to keep when the model changes to `modelId`: a level the new
// model lacks goes back to "default".
// Pure: exported for unit tests.
export function nextEffort(models, modelId, effort) {
  return modelEfforts(models, modelId).includes(effort) ? effort : "default";
}

// Whether a launch target should carry the account at all.
//
// The account binds to the AGENT being launched, not to the window: the server
// sets it as a tmux `-e` var, so every process in that window inherits it. A
// SHELL window that carried it ran a hand-typed `claude` on the second
// subscription silently — and invisibly, because the rail's account chip is
// derived from a live claude process, which a shell window has none of. Benign
// while the picker defaulted to "default"; a live trap once it started
// preselecting the chooser's current answer (launch_default). Codex has no
// Claude subscription.
// Pure: exported for unit tests.
export function sendsAccount(t) {
  return t?.mode === "agent" && (t.agent || "claude") === "claude";
}

// The /api/window/new params of a launch with `t` (a launchTargets() row) and
// the launcher's `picks`, before the branch. mode="agent" lets the server build
// the argv via config.build_agent_command(agent); mode="shell" carries a
// literal exec.
// Pure: exported for unit tests.
export function launchQuery(t, picks) {
  const qs = new URLSearchParams({ session: picks.session, agent: t.agent || "claude", mode: t.mode });
  if (t.mode === "shell" && t.exec) qs.set("exec", t.exec);
  // Always explicit, "default" included: the server re-runs the chooser when
  // the param is ABSENT, so omitting it for account A let a launch the user
  // pointed at A land on B whenever B was the chooser's answer.
  if (sendsAccount(t)) qs.set("account", picks.account);
  if (sendsProfile(t)) {
    const prof = profileQuery(picks.profile);
    if (prof) qs.set("profile", prof);
    // Always explicit, "default" included: the server applies the header pin
    // only when the param is ABSENT, so "default" is the per-launch opt-out.
    qs.set("model", picks.model);
    qs.set("effort", picks.effort);
  }
  if (CLI_AGENTS[t.agent]) {
    qs.set("model", picks.cliModel);
    qs.set("effort", picks.cliEffort);
  }
  return qs;
}

// Catalog payload (GET /api/open/catalog), or null until it loads. Lets the
// picker offer branches that are NOT currently running — the whole point of
// the launcher: without it, "existing branches" meant only live ones.
const catalog = signal(null);

// Distinct branches in `trackId`, each with a representative worktree cwd.
// Pure: exported for unit tests. Skips windows without a branch.
export function trackBranches(trackId, wins) {
  const seen = new Map();   // branch → cwd (first non-empty cwd wins)
  for (const w of (wins || [])) {
    if (w.track_id !== trackId) continue;
    const branch = w.branch;
    if (!branch) continue;
    if (!seen.has(branch)) seen.set(branch, w.cwd || "");
  }
  return [...seen.entries()].map(([branch, cwd]) => ({ branch, cwd }));
}

// The branch list the picker renders: live branches first (they carry a real
// cwd), then the repo's other worktrees, then remaining git branches with no
// worktree yet. `live` drives the badge; `cwd` is passed straight through when
// known, otherwise the backend resolves the branch to a worktree.
// Pure: exported for unit tests.
export function pickerBranches(trackId, wins, repo, cat) {
  const out = [];
  const seen = new Set();
  for (const b of trackBranches(trackId, wins)) {
    seen.add(b.branch);
    out.push({ ...b, live: true });
  }
  if (!repo || !cat) return out;
  for (const w of (cat.worktrees || [])) {
    if (w.repo !== repo || !w.branch || seen.has(w.branch)) continue;
    seen.add(w.branch);
    out.push({ branch: w.branch, cwd: w.path, live: false });
  }
  const repoRow = (cat.repos || []).find((r) => r.repo === repo);
  for (const name of (repoRow?.branches || [])) {
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({ branch: name, cwd: "", live: false });
  }
  return out;
}

// The SHORT branch list: the repo's default branch, then whatever is running
// in this track, then the most recent of the rest, capped at `limit`.
//
// The full list is everything `git for-each-ref --sort=-committerdate` returned
// (up to 100). Rendering all of it was the bug this replaces — a repo with 130
// branches filled the entire viewport with chips, so the picker was unusable
// exactly on the repos where it mattered most. Everything not in the shortlist
// stays reachable through the search box.
// Pure: exported for unit tests.
export function shortlistBranches(all, defaultBranch, limit = 5) {
  const out = [];
  const taken = new Set();
  const take = (b) => {
    if (!b || taken.has(b.branch)) return;
    taken.add(b.branch);
    out.push(b);
  };
  // The default branch always holds a slot, even if it's stale and nothing is
  // running on it — it's the one branch you always want one click away.
  take(all.find((b) => b.branch === defaultBranch));
  // A branch with a live pane outranks commit recency: it's what you're on
  // right now, and a long-running pane can sit on an old commit for days.
  for (const b of all) if (b.live) take(b);
  for (const b of all) {
    if (out.length >= limit) break;
    take(b);
  }
  return out;
}

// Substring match over the full branch list, for the search box. Case- and
// separator-insensitive so "qa tool" finds "tc/attribute-qa-tooling".
// Pure: exported for unit tests.
export function filterBranches(all, query) {
  const terms = String(query || "").toLowerCase().split(/[\s/]+/).filter(Boolean);
  if (!terms.length) return [];
  return all.filter((b) => {
    const hay = b.branch.toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}

// The RUN list: the built-in agents a pane can run (`installed`, see
// offeredAgents) sorted alphabetically, then the user's configured commands.
//
// Agent and command used to be separate sections — an AGENT pill plus a COMMAND
// list — which read as two decisions but was really one, and picking Codex
// REPLACED the command list rather than filtering it, so custom commands
// vanished. They're all just launch targets; a command whose label collides
// with a built-in is dropped so "claude" doesn't appear twice.
// Pure: exported for unit tests.
export function launchTargets(commands, installed) {
  const builtins = offeredAgents(installed)
    .map(([id, meta]) => ({ id, label: meta.label, mode: "agent", agent: id }))
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" }));
  const reserved = new Set(Object.keys(AGENT_META));
  const custom = (commands || [])
    .filter((c) => !reserved.has((c.label || "").trim().toLowerCase()))
    .map((c) => ({ id: `cmd:${c.label}`, label: c.label, mode: "shell", exec: c.exec || "" }));
  return [...builtins, ...custom];
}

const branches = computed(() => pickerBranches(
  target.value, windows.value, trackRepoOf(target.value), catalog.value,
));

function trackRepoOf(trackId) {
  return (tracks.value || []).find((t) => t.id === trackId)?.repo || null;
}

function trackDefaultBranchOf(trackId) {
  const repo = trackRepoOf(trackId);
  if (!repo) return null;
  return (catalog.value?.repos || []).find((r) => r.repo === repo)?.default_branch || null;
}

export function openLauncher(trackId) {
  opener = typeof document === "undefined" ? null : document.activeElement;
  target.value = trackId;
  const bs = trackBranches(trackId, windows.value);
  pickedBranch.value = bs.length ? bs[0].branch : null;
  newBranchName.value = null;
  branchQuery.value = "";
  // Preselect what an unnamed launch would get right now — the server's
  // launch_default, re-read on every open rather than remembered: the answer
  // changes as meters burn down and weeks reset, and a stale sticky value
  // would keep routing work at an account that walled since. Pins are already
  // folded in server-side. Falls back to the default account / no override
  // before the first poll. Clicking another chip here still wins for this
  // launch: both values are sent explicitly.
  account.value = launchDefault.value?.account || "default";
  model.value = launchDefault.value?.model || "default";
  effort.value = launchDefault.value?.effort || "default";
  profile.value = prefs.getLaunchProfile();
  const initial = launchTargets(prefs.getCommands(), installedAgents.value);
  // The header's agent pin, with its model and effort; Claude when unpinned or not offered.
  const pinned = spawnAgent.value || "claude";
  const initialPick = initial.find((t) => t.id === pinned) || initial.find((t) => t.id === "claude") || initial[0] || null;
  picked.value = initialPick?.id || "claude";
  for (const [agent, s] of Object.entries(cliAgents)) {
    s.model.value = (agent === pinned && spawnAgentModel.value) || "default";
    s.effort.value = (agent === pinned && spawnAgentEffort.value) || "default";
  }
  if (initialPick && CLI_AGENTS[initialPick.agent]) loadCliModels(initialPick.agent);
  track("overlay.open", { which: "launcher" });
  // Fetch fresh each open: worktrees and branches change outside periscope.
  catalog.value = null;
  apiCall("open catalog", "/api/open/catalog").then((data) => {
    if (target.value === trackId) catalog.value = data;
  });
}
function close() {
  target.value = null;
  pickedBranch.value = null;
  newBranchName.value = null;
  branchQuery.value = "";
  // Launch took focus on open; without this it falls to <body>. Only an
  // opener still on the page: the rail can redraw under the modal.
  const from = opener;
  opener = null;
  if (from?.isConnected) from.focus?.({ preventScroll: true });
}

function pickExisting(branch) {
  pickedBranch.value = branch;
  newBranchName.value = null;
}
function startNewBranch() {
  pickedBranch.value = null;
  newBranchName.value = "";
}

function pickTarget(t) {
  picked.value = t.id;
  if (CLI_AGENTS[t.agent]) loadCliModels(t.agent);
}

// A launch target's logo: its brand mark where brandMarks.js has one, else its glyph.
function TargetMark({ t }) {
  if (BRAND_MARKS[t.agent]) return <BrandMark brand={t.agent} class="launcher-target-mark" decorative />;
  return <span class="launcher-target-mark" aria-hidden="true">{t.mode === "agent" ? AGENT_META[t.agent].glyph : "$"}</span>;
}

// One labelled row of option chips. `options` are ids or { id, label }.
function ChipRow({ label, options, value, onPick, titleFor }) {
  return (
    <div class="launcher-section">
      <div class="launcher-section-label">{label}</div>
      <div class="launcher-branches">
        {options.map((o) => {
          const id = o.id ?? o;
          return (
            <button
              key={id}
              class={`launcher-branch${value === id ? " is-active" : ""}`}
              aria-pressed={value === id}
              title={titleFor?.(id)}
              onClick={() => onPick(id)}
            >
              {o.label ?? o}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// The options of the picked launch target. Claude's pickers mean nothing to the
// others: the server sets them only on a Claude agent window. `cliModels` is the
// value of the target's cliAgents models signal. Exported for render tests.
export function TargetOptions({ t, cliModels: models }) {
  if (sendsProfile(t)) {
    return (
      <>
        {multiAccount() && sendsAccount(t) && (
          <ChipRow label="Account" options={accounts.value} value={account.value} onPick={(id) => { account.value = id; }} />
        )}
        <ChipRow
          label="Profile"
          options={PROFILES}
          value={profile.value}
          onPick={(id) => { profile.value = id; prefs.setLaunchProfile(id); }}
          titleFor={(id) => (id === "full"
            ? "full profile — enables the extended workflow plugin set and system prompt"
            : "default profile — standard settings.json plugin configuration")}
        />
        <ChipRow
          label="Model"
          options={MODELS}
          value={model.value}
          onPick={(id) => { model.value = id; }}
          titleFor={(id) => (id === "default"
            ? "no override — whatever the account's settings.json picks (this launch only; the header pin is the standing default)"
            : `spawn this launch on ${id} (ANTHROPIC_MODEL on the pane — a hand re-run claude there keeps it)`)}
        />
        <ChipRow
          label="Effort"
          options={PIN_EFFORTS}
          value={effort.value}
          onPick={(id) => { effort.value = id; }}
          titleFor={(id) => (id === "default"
            ? "no override — Claude's own choice for the model; /effort works in the pane (this launch only; the header pin is the standing default)"
            : `spawn this launch at ${id} (--effort on the pane's claude; /effort can still change it later)`)}
        />
      </>
    );
  }
  const spec = CLI_AGENTS[t.agent];
  if (spec) {
    const { cli } = spec;
    const s = cliAgents[t.agent];
    if (models == null) return <div class="launcher-empty">Loading {cli} models…</div>;
    if (!models.length) return <div class="launcher-empty">{cli} lists no models. Launch runs {cli} on its own settings.</div>;
    const levels = modelEfforts(models, s.model.value);
    return (
      <>
        <ChipRow
          label="Model"
          options={[{ id: "default", label: "default" }, ...models]}
          value={s.model.value}
          onPick={(id) => {
            s.model.value = id;
            s.effort.value = nextEffort(models, id, s.effort.value);
          }}
          titleFor={(id) => (id === "default" ? `no override — ${cli}'s own model setting` : `${cli} ${spec.modelFlag}${id}`)}
        />
        {levels.length > 0 && (
          <ChipRow
            label="Effort"
            options={["default", ...levels]}
            value={s.effort.value}
            onPick={(id) => { s.effort.value = id; }}
            titleFor={(id) => (id === "default" ? `no override — ${cli}'s own setting` : `${cli} ${spec.effortFlag}${id}`)}
          />
        )}
      </>
    );
  }
  return (
    <div class="launcher-empty">
      {t.exec ? <>Runs <code>{t.exec}</code> in the branch's worktree.</> : "Opens a shell in the branch's worktree."}
    </div>
  );
}

export function LauncherModal() {
  useEscape(close, target.value != null);
  const cardRef = useRef(null);
  const launchRef = useRef(null);
  // Launch takes the focus, so Enter starts the preselected target at once.
  useModalFocus(cardRef, target.value != null, launchRef);
  const [submitting, setSubmitting] = useState(false);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  useEffect(() => {
    if (target.value != null) {
      setSubmitting(false);
      setCustomizeOpen(false);
    }
  }, [target.value]);

  // Register the window bridge so a rail track header's + can open it.
  useEffect(() => {
    window.__periscopeOpenLauncher = openLauncher;
    return () => {
      if (window.__periscopeOpenLauncher === openLauncher) delete window.__periscopeOpenLauncher;
    };
  }, []);

  const trackId = target.value;
  const commands = prefs.getCommands();
  const targets = trackId == null ? [] : launchTargets(commands, installedAgents.value);
  const current = targets.find((t) => t.id === picked.value) || targets[0] || null;
  // If installedAgents arrives after openLauncher() and drops Claude, `current`
  // falls back to a CLI agent without pickTarget() running — fetch its models.
  useEffect(() => {
    if (trackId != null && current && CLI_AGENTS[current.agent]) loadCliModels(current.agent);
  }, [trackId, current?.agent]);

  if (trackId == null) return null;

  const bs = branches.value;
  // Branch picker shows when the track has live branches OR a repo on its
  // registry row (an EMPTY repo-backed goal track can still "+ new branch…" —
  // the backend spawns the worktree off the track's repo). Loose / repo-less
  // track: command list only.
  const trackRepo = trackRepoOf(trackId);
  const showBranchPicker = bs.length > 0 || newBranchName.value != null || !!trackRepo;

  async function run(t) {
    if (submitting) return;
    setSubmitting(true);
    const qs = launchQuery(t, {
      session: trackId,
      account: account.value,
      profile: profile.value,
      model: model.value,
      effort: effort.value,
      cliModel: cliAgents[t.agent]?.model.value,
      cliEffort: cliAgents[t.agent]?.effort.value,
    });
    const nb = newBranchName.value;
    if (nb?.trim()) {
      qs.set("branch", nb.trim());
    } else if (pickedBranch.value != null) {
      const hit = bs.find((b) => b.branch === pickedBranch.value);
      // A known worktree path goes straight through as cwd; a branch without
      // one (never checked out here, or its worktree was removed) is resolved
      // server-side — reused if it exists, created otherwise.
      if (hit?.cwd) qs.set("cwd", hit.cwd);
      else if (hit) qs.set("branch", hit.branch);
    }
    try {
      await apiCall("new window", `/api/window/new?${qs.toString()}`, { method: "POST" });
      close();
    } finally {
      setSubmitting(false);
    }
  }

  const query = branchQuery.value.trim();
  const shown = query
    ? filterBranches(bs, query).slice(0, 24)
    : shortlistBranches(bs, trackDefaultBranchOf(trackId));
  // A branch picked from search then searched away again would silently drop
  // out of the rendered set while staying selected — keep it visible.
  const pinned = pickedBranch.value != null && !shown.some((b) => b.branch === pickedBranch.value)
    ? bs.find((b) => b.branch === pickedBranch.value)
    : null;
  const visible = pinned ? [pinned, ...shown] : shown;

  return (
    <div
      id="launcher-modal"
      class="launcher-modal-overlay"
      onClick={(e) => { if (e.target.id === "launcher-modal") close(); }}
    >
      <div class="launcher-modal-card" role="dialog" aria-modal="true" aria-labelledby="launcher-modal-title" tabIndex={-1} ref={cardRef}>
        <header class="launcher-modal-head">
          <h2 id="launcher-modal-title">+ New pane</h2>
          <button type="button" id="launcher-close" aria-label="Close launcher" title="close" onClick={close}>×</button>
        </header>
        <p class="launcher-modal-sub" id="launcher-session-name">Add to track: {trackLabel(trackId, windows.value, tracks.value)}</p>
        {showBranchPicker && (
          <div class="launcher-section">
            <div class="launcher-section-head">
              <div class="launcher-section-label">Branch</div>
              <input
                class="launcher-branch-search"
                type="text"
                aria-label="Search branches"
                placeholder={bs.length > 1 ? `search ${bs.length} branches…` : "search branches…"}
                value={branchQuery.value}
                onInput={(e) => { branchQuery.value = e.target.value; }}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && branchQuery.value) {
                    // Clear the query first; a second Escape closes the modal.
                    e.stopPropagation();
                    branchQuery.value = "";
                  } else if (e.key === "Enter") {
                    const first = visible[0];
                    if (first) pickExisting(first.branch);
                  }
                }}
              />
            </div>
            <div class="launcher-branches">
              {visible.map((b) => (
                <button
                  key={b.branch}
                  class={`launcher-branch${pickedBranch.value === b.branch ? " is-active" : ""}${b.live ? "" : " is-dormant"}`}
                  title={b.live ? "running now" : (b.cwd || "no worktree yet")}
                  onClick={() => pickExisting(b.branch)}
                >
                  ⎇ {b.branch}
                </button>
              ))}
              {newBranchName.value == null ? (
                <button class="launcher-branch launcher-branch-new" onClick={startNewBranch}>
                  + new branch…
                </button>
              ) : (
                <input
                  class="launcher-branch-input is-active"
                  type="text"
                  placeholder="new-branch-name"
                  aria-label="New branch name"
                  // Callback ref instead of the autoFocus attribute (Biome
                  // a11y/noAutofocus): focus the field the moment it mounts so
                  // the user can type the branch name without a second click.
                  ref={(el) => el?.focus()}
                  value={newBranchName.value}
                  onInput={(e) => { newBranchName.value = e.target.value; }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && current) run(current);
                  }}
                />
              )}
            </div>
            {query && visible.length === 0 && (
              <div class="launcher-empty">No branch matches “{query}”.</div>
            )}
          </div>
        )}

        <div class="launcher-run">
          <div class="launcher-targets" role="group" aria-label="Run">
            <div class="launcher-section-label">Run</div>
            {targets.map((t) => (
              <button
                key={t.id}
                class={`launcher-target${t.id === current?.id ? " is-active" : ""}`}
                aria-pressed={t.id === current?.id}
                data-label={t.label}
                onClick={() => pickTarget(t)}
                onDblClick={() => run(t)}
                // Enter launches the focused target, as a double-click does.
                // A chip keeps its native Enter, which picks it.
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  run(t);
                }}
              >
                <TargetMark t={t} />
                <span>{t.label}</span>
              </button>
            ))}
          </div>
          <div class="launcher-options">
            {current ? (
              <>
                <div class="launcher-options-head">
                  <TargetMark t={current} />
                  <h3>{current.label}</h3>
                </div>
                {sendsProfile(current) && !customizeOpen ? (
                  <div class="launcher-defaults-bar">
                    <span class="launcher-defaults-summary">
                      Defaults:{" "}
                      <strong>
                        {[
                          multiAccount() && sendsAccount(current) && `Account ${accounts.value.find((a) => a.id === account.value)?.label || account.value}`,
                          profile.value,
                          model.value,
                          effort.value,
                        ].filter(Boolean).join(" · ")}
                      </strong>
                    </span>
                    <button
                      type="button"
                      class="launcher-customize-btn"
                      aria-expanded="false"
                      onClick={() => setCustomizeOpen(true)}
                    >
                      Customize ▾
                    </button>
                  </div>
                ) : (
                  <>
                    {sendsProfile(current) && (
                      <div class="launcher-defaults-bar is-open">
                        <span class="launcher-defaults-summary">Custom launch options</span>
                        <button
                          type="button"
                          class="launcher-customize-btn"
                          aria-expanded="true"
                          onClick={() => setCustomizeOpen(false)}
                        >
                          Hide ▴
                        </button>
                      </div>
                    )}
                    <TargetOptions t={current} cliModels={cliAgents[current.agent]?.models.value} />
                  </>
                )}
                <div class="launcher-options-foot">
                  <span class="launcher-options-hint">⏎ on a service or Launch starts it · or double-click a service</span>
                  <button type="button" ref={launchRef} class="launcher-launch" disabled={submitting} onClick={() => run(current)}>
                    {submitting ? "Launching…" : `Launch ${current.label}`}
                  </button>
                </div>
              </>
            ) : (
              <div class="launcher-empty">No agents or commands available.</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
