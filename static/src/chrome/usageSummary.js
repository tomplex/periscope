// Reduces /api/state's `usage_plan` — a mapping of account id → that
// subscription's plan meters — to the rows the usage pill renders.
//
// The pill answers one question at a glance: WHICH ACCOUNT HAS ROOM. That is
// why each account collapses to a single `headline` meter (its highest-percent
// one, i.e. the limit that actually binds right now) while `meters` keeps the
// full ordered set for the expanded view.
import { accountLabel } from "../accounts.js";
import { accounts } from "../store.js";
import { isStale, meterLabel, projectsPastLimit } from "./usageRules.js";

const KNOWN_METERS = ["session", "week_all", "week_opus", "week_sonnet"];

function orderMeters(meters) {
  const extra = Object.keys(meters).filter((k) => !KNOWN_METERS.includes(k)).sort();
  return [...KNOWN_METERS, ...extra]
    .filter((k) => meters[k])
    .map((k) => ({ key: k, label: meterLabel(k), m: meters[k] }));
}

// Registered accounts first, in registry order; anything else (a meter set for
// an id no longer registered) sorted after, so an unknown id is visible rather
// than silently dropped.
function orderAccounts(ids, registry = accounts.value) {
  const known = (registry || []).map((a) => a.id).filter((id) => ids.includes(id));
  const rest = ids.filter((id) => !known.includes(id)).sort();
  return [...known, ...rest];
}

/** usage_plan mapping → [{ id, label, available, stale, fetchedAt, meters, headline }]. */
export function summarizeAccounts(plan, nowSec, registry = accounts.value) {
  if (!plan) return [];
  return orderAccounts(Object.keys(plan), registry).map((id) => {
    const entry = plan[id] || {};
    const meters = entry.available && entry.meters ? orderMeters(entry.meters) : [];
    // `available: true` with an empty meter set says nothing renderable — treat
    // it as unavailable so the row shows "—" instead of a bare letter.
    const available = meters.length > 0;
    // Max percent, first-in-canonical-order on a tie. Ties are common at 0%,
    // where "session" is the more honest headline than an arbitrary week meter.
    const headline = available
      ? meters.reduce((best, x) => ((x.m.percent || 0) > (best.m.percent || 0) ? x : best))
      : null;
    return {
      id,
      label: accountLabel(id, registry),
      available,
      stale: available && isStale(entry, nowSec),
      fetchedAt: entry.fetched_at || null,
      meters,
      headline,
    };
  });
}

/** usage_antigravity → { available, stale, fetchedAt, meters, headline }: Google's
 * quota as `agy usage` reports it, one row. Meters keep the server's order and
 * its labels: their keys are Antigravity's bucket ids, which meterLabel has no
 * words for. */
export function summarizeGoogle(entry, nowSec) {
  const meters =
    entry?.available && entry.meters
      ? Object.entries(entry.meters).map(([key, m]) => ({ key, label: m.label, m }))
      : [];
  const available = meters.length > 0;
  return {
    available,
    stale: available && isStale(entry, nowSec),
    fetchedAt: entry?.fetched_at || null,
    meters,
    headline: available
      ? meters.reduce((best, x) => ((x.m.percent || 0) > (best.m.percent || 0) ? x : best))
      : null,
  };
}

// What the collapsed row hides: the account's other meters that are burning
// (🔥) or on track to hit their limit (red →). Clawd's mood reads every meter,
// so the collapsed pill marks these too rather than leave Clawd furious next
// to a pill with no 🔥 on it.
export function hiddenAlerts(a) {
  const others = (a.meters || []).filter((x) => x !== a.headline);
  return {
    hot: others.filter((x) => x.m.hot),
    blow: others.filter((x) => !x.m.hot && projectsPastLimit(x.m)),
  };
}

// Whether an account's Fable budget is on pace to go unused: its week_fable*
// meter projects under 100% at reset AND the reset is within 48h — past the
// point where the remaining budget is likely to be burned. The inverse of the
// server's 🔥 signal, from the same projected_percent field. Takes the raw
// plan entry (not a summarizeAccounts row) so it composes with either.
//
// The prefix scan mirrors launch_policy.sublimit on the server: sub-limit keys
// are slugified display names, so "Fable 5.1" would arrive as week_fable_5_1.
// Kept client-side rather than stamped by the server so this display rule
// ships without a Python change. `isFableKey` is the one home of the rule;
// the pill's tooltip line uses it too.
export const WASTE_HORIZON_S = 48 * 3600;

export function isFableKey(k) {
  return k === "week_fable" || k.startsWith("week_fable_");
}

export function wasteMark(entry, nowSec) {
  const meters = (entry?.available && entry.meters) || {};
  const key = Object.keys(meters).find(isFableKey);
  const m = key && meters[key];
  if (!m || m.projected_percent == null || !m.resets_at) return false;
  // A reset already in the past is stale data, not a budget about to expire.
  const left = m.resets_at - nowSec;
  return m.projected_percent < 100 && left > 0 && left < WASTE_HORIZON_S;
}
