import { beforeEach, describe, expect, it } from "vitest";
import { accounts } from "../../store.js";
import { isStale, projectsPastLimit, STALE_AFTER_S } from "../usageRules.js";
import { hiddenAlerts, summarizeAccounts, summarizeGoogle, WASTE_HORIZON_S, wasteMark } from "../usageSummary.js";

const NOW = 1_800_000_000;

// A minimal plan entry: `meters` keyed by meter name, each with a percent.
function acct(meters, fetchedAt = NOW) {
  const m = {};
  for (const [k, percent] of Object.entries(meters)) m[k] = { label: k, percent };
  return { available: true, meters: m, fetched_at: fetchedAt };
}

describe("summarizeAccounts", () => {
  beforeEach(() => {
    accounts.value = [{ id: "default", label: "A" }, { id: "b", label: "B" }];
  });

  it("returns one row per account, in A/B order, whatever the key order", () => {
    const rows = summarizeAccounts({ b: acct({ week_all: 2 }), default: acct({ week_all: 100 }) }, NOW);
    expect(rows.map((r) => [r.id, r.label])).toEqual([
      ["default", "A"],
      ["b", "B"],
    ]);
  });

  it("headlines the highest-percent meter — the account's binding limit", () => {
    const [a] = summarizeAccounts({ default: acct({ session: 12, week_all: 100, week_fable: 40 }) }, NOW);
    expect(a.headline.key).toBe("week_all");
    expect(a.headline.label).toBe("week");
    expect(a.headline.m.percent).toBe(100);
  });

  it("breaks a headline tie toward the earlier meter in canonical order", () => {
    const [a] = summarizeAccounts({ default: acct({ week_fable: 50, session: 50 }) }, NOW);
    expect(a.headline.key).toBe("session");
  });

  it("orders meters known-first, then unknown keys alphabetically", () => {
    const [a] = summarizeAccounts(
      { default: acct({ week_zeta: 1, week_fable: 2, week_all: 3, session: 4 }) },
      NOW,
    );
    expect(a.meters.map((x) => x.key)).toEqual(["session", "week_all", "week_fable", "week_zeta"]);
    // week_ prefix stripped for the compact label; known keys keep their word.
    expect(a.meters.map((x) => x.label)).toEqual(["session", "week", "fable", "zeta"]);
  });

  it("keeps a credential-less account as an unavailable row, not a missing one", () => {
    const rows = summarizeAccounts({ default: acct({ week_all: 100 }), b: { available: false } }, NOW);
    expect(rows[1]).toMatchObject({ id: "b", label: "B", available: false, headline: null });
    expect(rows[1].meters).toEqual([]);
  });

  it("treats available-but-meterless as unavailable", () => {
    const [a] = summarizeAccounts({ default: { available: true, meters: {} } }, NOW);
    expect(a.available).toBe(false);
  });

  it("flags staleness per account, not for the whole pill", () => {
    const rows = summarizeAccounts(
      {
        default: acct({ week_all: 100 }, NOW - STALE_AFTER_S - 1),
        b: acct({ week_all: 2 }, NOW - STALE_AFTER_S + 1),
      },
      NOW,
    );
    expect(rows.map((r) => r.stale)).toEqual([true, false]);
  });

  it("never marks an unavailable account stale — it has no fetch to age", () => {
    const [a] = summarizeAccounts({ default: { available: false } }, NOW);
    expect(a.stale).toBe(false);
  });

  it("returns [] for a missing plan so the pill falls back to the JSONL estimate", () => {
    expect(summarizeAccounts(null, NOW)).toEqual([]);
    expect(summarizeAccounts({}, NOW)).toEqual([]);
  });

  it("labels an unregistered account id with the id itself, sorted after the known two", () => {
    const rows = summarizeAccounts({ zz: acct({ week_all: 5 }), b: acct({ week_all: 2 }) }, NOW);
    expect(rows.map((r) => r.label)).toEqual(["B", "zz"]);
  });
});

describe("wasteMark", () => {
  const H = 3600;
  const fable = (projected, resetsIn, key = "week_fable") => ({
    available: true,
    meters: {
      week_all: { percent: 9, projected_percent: 11, resets_at: NOW + resetsIn },
      [key]: { percent: 14, projected_percent: projected, resets_at: NOW + resetsIn },
    },
  });

  it("marks a Fable budget on pace to go unused within 48h of its reset", () => {
    expect(wasteMark(fable(18, 30 * H), NOW)).toBe(true);
  });

  it("matches the sub-limit by prefix, like the server's sublimit()", () => {
    expect(wasteMark(fable(18, 30 * H, "week_fable_5_1"), NOW)).toBe(true);
  });

  it("stays quiet while there is more than 48h to burn it", () => {
    expect(wasteMark(fable(18, WASTE_HORIZON_S + H), NOW)).toBe(false);
    expect(wasteMark(fable(18, WASTE_HORIZON_S - H), NOW)).toBe(true);
  });

  it("stays quiet on a reset already in the past — stale data, not an expiring budget", () => {
    expect(wasteMark(fable(18, -H), NOW)).toBe(false);
  });

  it("stays quiet when the pace reaches 100%", () => {
    expect(wasteMark(fable(100, 30 * H), NOW)).toBe(false);
    expect(wasteMark(fable(140, 30 * H), NOW)).toBe(false);
  });

  it("needs a projection and a Fable meter", () => {
    expect(wasteMark(fable(null, 30 * H), NOW)).toBe(false);
    expect(wasteMark({ available: true, meters: { week_all: { percent: 9, projected_percent: 11, resets_at: NOW + 30 * H } } }, NOW)).toBe(false);
    expect(wasteMark({ available: false }, NOW)).toBe(false);
  });
});

// The pill's rules, shared with Clawd's coding mood (tamagotchi.codingMood).
describe("isStale / projectsPastLimit", () => {
  it("calls an account stale past two refresh intervals", () => {
    expect(isStale({ fetched_at: 1000 }, 1600)).toBe(false);
    expect(isStale({ fetched_at: 1000 }, 1601)).toBe(true);
    expect(isStale({}, 99999)).toBe(false);
  });

  it("is on track to hit the limit at a 100% projection by either heuristic", () => {
    expect(projectsPastLimit({ percent: 40, projected_percent: 100, projected_recent: 60 })).toBe(true);
    expect(projectsPastLimit({ percent: 40, projected_percent: 80, projected_recent: 130 })).toBe(true);
    expect(projectsPastLimit({ percent: 40, projected_percent: 99, projected_recent: 99 })).toBe(false);
    expect(projectsPastLimit({ percent: 40 })).toBe(false);
  });

  it("draws no arrow once the projection adds nothing over the bar", () => {
    expect(projectsPastLimit({ percent: 100, projected_percent: 100, projected_recent: null })).toBe(false);
    expect(projectsPastLimit({ percent: 100, projected_percent: 175, projected_recent: null })).toBe(true);
  });
});

describe("hiddenAlerts", () => {
  const row = (meters) => {
    const list = Object.entries(meters).map(([key, m]) => ({ key, label: key, m: { percent: 10, ...m } }));
    return { meters: list, headline: list.reduce((a, b) => (b.m.percent > a.m.percent ? b : a)) };
  };

  it("names the meters the collapsed row hides that burn or are on track to blow", () => {
    const a = row({ session: { percent: 35, hot: true }, week_all: { percent: 81 }, week_fable: { percent: 20, projected_percent: 140 } });
    expect(hiddenAlerts(a).hot.map((x) => x.key)).toEqual(["session"]);
    expect(hiddenAlerts(a).blow.map((x) => x.key)).toEqual(["week_fable"]);
  });

  it("leaves out the headline, which the collapsed row already marks", () => {
    const a = row({ session: { percent: 10 }, week_all: { percent: 81, hot: true } });
    expect(hiddenAlerts(a)).toEqual({ hot: [], blow: [] });
  });
});

describe("summarizeGoogle", () => {
  const entry = (meters, fetchedAt = NOW) => ({ available: true, meters, fetched_at: fetchedAt });

  it("keeps the server's order and labels, and headlines the highest percent", () => {
    const g = summarizeGoogle(
      entry({
        "gemini-5h": { label: "Gemini session", percent: 9 },
        "gemini-weekly": { label: "Gemini week", percent: 34 },
      }),
      NOW,
    );
    expect(g.meters.map((x) => [x.key, x.label])).toEqual([
      ["gemini-5h", "Gemini session"],
      ["gemini-weekly", "Gemini week"],
    ]);
    expect(g.headline.key).toBe("gemini-weekly");
    expect(g.available && !g.stale).toBe(true);
  });

  it("headlines the session meter on a tie, as the first in order", () => {
    const g = summarizeGoogle(
      entry({ "gemini-5h": { label: "s", percent: 0 }, "gemini-weekly": { label: "w", percent: 0 } }),
      NOW,
    );
    expect(g.headline.key).toBe("gemini-5h");
  });

  it("is unavailable with nothing to show", () => {
    for (const e of [undefined, null, { available: false }, entry({})]) {
      expect(summarizeGoogle(e, NOW)).toMatchObject({ available: false, headline: null, meters: [] });
    }
  });

  it("is stale by the same rule as a Claude account", () => {
    const meters = { "gemini-5h": { label: "s", percent: 1 } };
    expect(summarizeGoogle(entry(meters, NOW - STALE_AFTER_S - 1), NOW).stale).toBe(true);
    expect(summarizeGoogle(entry(meters, NOW - STALE_AFTER_S + 1), NOW).stale).toBe(false);
  });
});
