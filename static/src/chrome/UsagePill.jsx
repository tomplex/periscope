// Plan-usage pill in the dashboard header. Prefers the plan percentages
// from Anthropic's OAuth usage endpoint (server-fetched, authoritative);
// falls back to the JSONL-derived 5h estimate before the first fetch
// completes. CSS classes (.usage, .usage-fallback, .usage-item,
// .usage-item-label, .usage-item-bar, .usage-item-fill + ok/warn/danger
// tone) are shared with the original usage-pill styling.
//
// Reads the `usage` signal, which the poll loop writes as
// { plan: data.usage_plan, fallback: data.usage, poke: data.poke } — `plan`
// being a mapping of account id → that subscription's meters, and `poke`
// each account's latest session poke, for the tooltip.
//
// COLLAPSED IS THE POINT. Two subscriptions exist because one keeps hitting
// its weekly wall, so the pill's job is "which account has room?", answerable
// without a click: one row per account, letter-labelled A/B to match the
// launcher's picker, showing only that account's BINDING meter (highest
// percent) with the existing ok/warn/danger tone. A pinned red bar next to a
// near-empty one reads at a glance. Click expands to every meter per account.
//
// Each row opens with the mark of whose quota it is: Claude's on an account
// row, Antigravity's on the row for `usage.antigravity` (the quota `agy usage`
// reports). The Google row is shown, never routed: it has no letter, no pace
// arrow and no alerts, and it is absent while it has no meters or no Claude
// account has any.
import { signal } from "@preact/signals";
import { multiAccount } from "../accounts.js";
import { usage } from "../store.js";
import { relTime } from "../util.js";
import { BrandMark } from "./BrandMark.jsx";
import { HOT_PACE_MULT, projectsPastLimit } from "./usageRules.js";
import { hiddenAlerts, isFableKey, summarizeAccounts, summarizeGoogle, wasteMark } from "./usageSummary.js";

function fmtTokens(n) {
  if (!n) return "0";
  if (n < 1000) return `${n}`;
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}K`;
  if (n < 1_000_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  return `${(n / 1_000_000_000).toFixed(2)}B`;
}

function fmtResetCountdown(epochSec) {
  if (!epochSec) return "5h window open";
  const diff = epochSec - Math.floor(Date.now() / 1000);
  if (diff <= 0) return "resets now";
  if (diff < 60) return `resets in ${diff}s`;
  if (diff < 3600) return `resets in ${Math.floor(diff / 60)}m`;
  const h = Math.floor(diff / 3600);
  const m = Math.floor((diff % 3600) / 60);
  if (h < 48) return `resets in ${h}h ${m}m`;
  return `resets in ${Math.floor(h / 24)}d ${h % 24}h`;
}

// "6:39 PM", weekday-prefixed when not today.
function fmtClock(epochSec) {
  const d = new Date(epochSec * 1000);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay ? time : `${d.toLocaleDateString([], { weekday: "short" })} ${time}`;
}

// "resets in 2h 15m (6:39 PM)" — countdown plus the wall-clock reset time.
function fmtReset(epochSec) {
  if (!epochSec) return "";
  return `${fmtResetCountdown(epochSec)} (${fmtClock(epochSec)})`;
}

// Pace lines for a meter's tooltip — the "on track to blow the limit"
// heuristics computed server-side (usage.py attach_projections).
function paceLines(m) {
  const lines = [];
  if (m.projected_percent != null)
    lines.push(`window average → ${m.projected_percent}% at reset`);
  if (m.projected_recent != null)
    lines.push(`current burn → ${m.projected_recent}% at reset`);
  if (m.limit_at) {
    const diff = m.limit_at - Math.floor(Date.now() / 1000);
    const dur = diff < 3600
      ? `${Math.max(1, Math.floor(diff / 60))}m`
      : `${Math.floor(diff / 3600)}h ${Math.floor((diff % 3600) / 60)}m`;
    lines.push(`at current burn, limit in ~${dur} (${fmtClock(m.limit_at)})`);
  }
  if (m.hot) lines.push(`🔥 burning ≥${HOT_PACE_MULT}× the even-burn pace for this window`);
  return lines;
}

// "→102%" when the two heuristics agree (within 10 points), "→83–160%" when
// bursty usage makes them disagree. Red = on track to blow by either one.
function projText(m) {
  const cands = [m.projected_percent, m.projected_recent].filter((v) => v != null);
  if (!cands.length) return null;
  const lo = Math.min(...cands);
  const hi = Math.max(...cands);
  if (hi <= m.percent) return null; // adds nothing over the current bar
  return { text: hi - lo > 10 ? `→${lo}–${hi}%` : `→${hi}%`, blow: projectsPastLimit(m) };
}

// The collapsed row's marks for the meters it doesn't draw (hiddenAlerts).
function HiddenAlerts({ a }) {
  const { hot, blow } = hiddenAlerts(a);
  if (!hot.length && !blow.length) return null;
  const lines = [...hot.map((x) => `${x.label}: burning 🔥`), ...blow.map((x) => `${x.label}: on track to hit its limit`)];
  return (
    <span class={`usage-acct-more${hot.length ? "" : " blow"}`} title={[...lines, "(click to show every meter)"].join("\n")}>
      {hot.length ? "🔥" : "→"}
    </span>
  );
}

function MeterBar({ label, m, resets, pace }) {
  const pct = m.percent;
  const tone = pct >= 90 ? "danger" : pct >= 70 ? "warn" : "ok";
  const title = [`${label} — ${pct}% used. ${resets || ""}`, ...pace].join("\n");
  const proj = projText(m);
  return (
    <div class="usage-item" title={title}>
      <span class="usage-item-label">{label}</span>
      <span class="usage-item-bar">
        <span class={`usage-item-fill ${tone}`} style={`width:${pct}%`}></span>
      </span>
      <b>{pct}%</b>
      {proj && (
        <span class={`usage-item-proj${proj.blow ? " blow" : ""}`}>{proj.text}</span>
      )}
      {m.hot && <span class="usage-item-hot">🔥</span>}
    </div>
  );
}

// Every meter shown, or each account's headline only. A module signal so a
// usage notification's click can open it (notify/feed.js).
export const usageExpanded = signal(false);

export function openUsageDetails() {
  usageExpanded.value = true;
}

// Every meter of one account, as the tooltip text for that account's row.
// Collapsing to the binding meter hides the rest from sight, not from reach.
// Carried on the row rather than the pill because each MeterBar's own title
// wins on hover — the row's only reliably-hoverable area is its letter.
function acctTitle(a, expanded, poke, waste) {
  const lines = a.meters.map(({ m }) =>
    [`${m.label}: ${m.percent}% used`, fmtReset(m.resets_at), ...paceLines(m)]
      .filter(Boolean)
      .join("\n  "),
  );
  // The morning session poke (periscope.poke): when it fired and whether the
  // 5h reset actually landed ~5h later. "not anchored" means a window was
  // already open, or the anchoring assumption broke — the server log has the
  // detail.
  if (poke) {
    const outcome = poke.verified ? `resets ${fmtClock(poke.resets_at)}` : "not anchored";
    lines.push(`poked ${fmtClock(poke.at)} → ${outcome}`);
  }
  if (waste) {
    const f = a.meters.find(({ key }) => isFableKey(key));
    if (f) lines.push(`💤 fable on pace for ${f.m.projected_percent}% at reset — burn it or lose it`);
  }
  if (a.stale) lines.push(`⚠ stale — last updated ${relTime(a.fetchedAt)} ago`);
  lines.push(expanded ? "(click to collapse)" : "(click to show every meter)");
  return [`account ${a.label}`, ...lines].join("\n\n");
}

function googleTitle(g, expanded) {
  const lines = g.meters.map(({ m }) =>
    [`${m.label}: ${m.percent}% used`, fmtReset(m.resets_at)].filter(Boolean).join("\n  "),
  );
  if (g.stale) lines.push(`⚠ stale — last updated ${relTime(g.fetchedAt)} ago`);
  lines.push(expanded ? "(click to collapse)" : "(click to show every meter)");
  return ["Google — Antigravity quota", ...lines].join("\n\n");
}

export function UsagePill() {
  // Expansion is view-only and deliberately unpersisted: the collapsed answer
  // is the one worth having on every load.
  const expanded = usageExpanded.value;
  const u = usage.value || {};
  const fallback = u.fallback;
  const nowSec = Math.floor(Date.now() / 1000);
  const accounts = summarizeAccounts(u.plan, nowSec);
  // One registered subscription: the pill is a plain usage meter, no letter.
  const multi = multiAccount();
  const waste = new Set(Object.keys(u.plan || {}).filter((id) => wasteMark(u.plan[id], nowSec)));
  const google = summarizeGoogle(u.antigravity, nowSec);

  // Prefer the server-fetched plan percentages. Fall back to the JSONL-derived
  // 5h pill only when NO account has meters — before the first fetch completes,
  // or with every OAuth credential dead. One live account still beats the
  // estimate, so a single dead credential must not trigger the fallback.
  // Google's numbers have no say in it: its row rides with the plan rows.
  if (accounts.some((a) => a.available)) {
    return (
      <div
        id="usage"
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        aria-label={expanded ? "Collapse plan usage meters" : "Expand all plan usage meters"}
        class={`usage${expanded ? " is-expanded" : ""}`}
        onClick={() => { usageExpanded.value = !expanded; }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            usageExpanded.value = !expanded;
          }
        }}
      >
        {accounts.map((a) => (
          <div
            key={a.id}
            class={`usage-acct${a.stale ? " is-stale" : ""}`}
            title={acctTitle(a, expanded, u.poke?.[a.id], waste.has(a.id))}
          >
            <BrandMark brand="claude" class="usage-brand" />
            {multi && <span class="usage-acct-label">{a.label}</span>}
            {a.available ? (
              (expanded ? a.meters : [a.headline]).map(({ key, label, m }) => (
                <MeterBar
                  key={key}
                  label={label}
                  m={m}
                  resets={fmtReset(m.resets_at)}
                  pace={paceLines(m)}
                />
              ))
            ) : (
              // A blank row would read as "0% used" — the opposite of the truth.
              <span class="usage-acct-off" title="no usable credential for this account">
                no data
              </span>
            )}
            {!expanded && a.available && <HiddenAlerts a={a} />}
            {a.stale && <span class="usage-stale-mark">⚠</span>}
            {waste.has(a.id) && (
              <span class="usage-acct-waste" title="Fable budget on pace to go unused at reset">💤</span>
            )}
          </div>
        ))}
        {google.available && (
          <div
            class={`usage-acct usage-acct-google${google.stale ? " is-stale" : ""}`}
            title={googleTitle(google, expanded)}
          >
            <BrandMark brand="antigravity" class="usage-brand" />
            {(expanded ? google.meters : [google.headline]).map(({ key, label, m }) => (
              <MeterBar key={key} label={label} m={m} resets={fmtReset(m.resets_at)} pace={[]} />
            ))}
            {google.stale && <span class="usage-stale-mark">⚠</span>}
          </div>
        )}
      </div>
    );
  }

  if (!fallback?.available) {
    return <div id="usage" class="usage"></div>;
  }

  const active =
    (fallback.input_tokens || 0) +
    (fallback.cache_creation_tokens || 0) +
    (fallback.output_tokens || 0);
  const title =
    `Claude Code plan usage estimate (JSONL-derived; plan fetch not yet ready)\n` +
    `  ${fallback.messages} assistant messages\n` +
    `  ${fmtTokens(active)} active tokens\n` +
    `  ${fmtTokens(fallback.cache_read_tokens)} cache reads (discounted)`;
  return (
    <div id="usage" class="usage usage-fallback" title={title}>
      {`5h: ${fmtTokens(active)} · ${fmtResetCountdown(fallback.reset_at)}`}
    </div>
  );
}
