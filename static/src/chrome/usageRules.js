// How Clawd's coding mood (tamagotchi.js) reads a plan-usage reading: when it
// is stale, when a meter is on track to hit its limit, what a meter is called.
// The readings are Headroom's (periscope/usage.py); periscope shows no meters.

// Stale once the fetch is two refresh intervals old (server refreshes every
// 5 min on success) — beyond that the server is failing to fetch, not just
// between refreshes, and the percentages describe the past. Per ACCOUNT: one
// dead credential must not grey out the other subscription's live numbers.
export const STALE_AFTER_S = 600;

// Clawd's coding mood (tamagotchi.codingMood) leaves a stale account out.
export function isStale(entry, nowSec) {
  return !!entry?.fetched_at && nowSec - entry.fetched_at > STALE_AFTER_S;
}

// On track to hit the limit by either projection heuristic: Clawd's grumpy.
// Not when the projection adds nothing over the reading itself, which is why
// a meter already pinned at 100% only counts while its projection runs past it.
export function projectsPastLimit(m) {
  const cands = [m?.projected_percent, m?.projected_recent].filter((v) => v != null);
  if (!cands.length) return false;
  const hi = Math.max(...cands);
  return hi > (m.percent ?? 0) && hi >= 100;
}

// A meter's mood, the one rule: burning (hot) is furious, on track to hit its
// limit is grumpy.
export function meterMood(m) {
  return m?.hot ? "furious" : projectsPastLimit(m) ? "grumpy" : "calm";
}

const METER_LABELS = {
  session: "session",
  week_all: "week",
  week_opus: "opus",
  week_sonnet: "sonnet",
};

// Scoped per-model meters (week_fable, ...) are keyed dynamically by the
// server and differ between accounts — an account can be missing a meter the
// other one has. Never assume a fixed key set.
export function meterLabel(k) {
  return METER_LABELS[k] || k.replace(/^week_/, "");
}
