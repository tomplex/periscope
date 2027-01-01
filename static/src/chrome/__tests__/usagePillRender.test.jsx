// Render-path smoke test for <UsagePill> — the reduction logic is covered in
// usageSummary.test.js; this catches wiring errors (bad prop names, a meter
// list that never reaches MeterBar) that a build alone can't. Same rationale
// and technique as railRender.test.jsx: this repo browser-verifies instead of
// mounting components elsewhere.

import render from "preact-render-to-string";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { accounts, usage } from "../../store.js";
import { openUsageDetails, UsagePill, usageExpanded } from "../UsagePill.jsx";

const NOW = () => Math.floor(Date.now() / 1000);

function meters(pairs) {
  const m = {};
  for (const [k, percent] of Object.entries(pairs)) m[k] = { label: k, percent };
  return m;
}

beforeEach(() => {
  accounts.value = [{ id: "default", label: "A" }, { id: "b", label: "B" }];
});

afterEach(() => {
  usage.value = null;
  accounts.value = [];
  usageExpanded.value = false;
});

describe("<UsagePill>", () => {
  it("collapses to one binding meter per account, A then B", () => {
    usage.value = {
      plan: {
        b: { available: true, fetched_at: NOW(), meters: meters({ session: 19, week_all: 2 }) },
        default: {
          available: true,
          fetched_at: NOW(),
          meters: meters({ session: 0, week_all: 100, week_fable: 5 }),
        },
      },
      fallback: null,
    };
    const html = render(<UsagePill />);
    expect(html.match(/usage-acct-label/g)).toHaveLength(2);
    // One bar per account — the binding one, not all five meters.
    expect(html.match(/usage-item-bar/g)).toHaveLength(2);
    expect(html.indexOf(">A<")).toBeLessThan(html.indexOf(">B<"));
    // A is pinned at its weekly wall (danger tone), B has room.
    expect(html).toContain("usage-item-fill danger");
    expect(html).toContain("usage-item-fill ok");
    expect(html).toContain("<b>100%</b>");
    expect(html).toContain("<b>19%</b>"); // B's session, its highest meter
  });

  it("drops the account letter when only one account is registered", () => {
    accounts.value = [{ id: "default", label: "A" }];
    usage.value = {
      plan: { default: { available: true, fetched_at: NOW(), meters: meters({ session: 40 }) } },
      fallback: null,
    };
    const html = render(<UsagePill />);
    expect(html).not.toContain("usage-acct-label");
    expect(html).toContain("<b>40%</b>");
  });

  it("shows a credential-less account rather than dropping it", () => {
    usage.value = {
      plan: {
        default: { available: true, fetched_at: NOW(), meters: meters({ week_all: 100 }) },
        b: { available: false },
      },
      fallback: null,
    };
    const html = render(<UsagePill />);
    expect(html).toContain("usage-acct-off");
    expect(html).toContain("no data");
  });

  it("greys only the stale account", () => {
    usage.value = {
      plan: {
        default: { available: true, fetched_at: NOW() - 7200, meters: meters({ week_all: 100 }) },
        b: { available: true, fetched_at: NOW(), meters: meters({ week_all: 2 }) },
      },
      fallback: null,
    };
    const html = render(<UsagePill />);
    expect(html.match(/usage-acct is-stale/g)).toHaveLength(1);
  });

  it("falls back to the JSONL estimate only when no account has meters", () => {
    usage.value = {
      plan: { default: { available: false }, b: { available: false } },
      fallback: { available: true, messages: 3, input_tokens: 2000, reset_at: NOW() + 600 },
    };
    expect(render(<UsagePill />)).toContain("usage-fallback");
  });

  it("keeps one live account off the fallback path", () => {
    usage.value = {
      plan: { default: { available: false }, b: { available: true, fetched_at: NOW(), meters: meters({ week_all: 2 }) } },
      fallback: { available: true, messages: 3, input_tokens: 2000, reset_at: NOW() + 600 },
    };
    expect(render(<UsagePill />)).not.toContain("usage-fallback");
  });

  it("names the morning poke and the reset it anchored in the account tooltip", () => {
    const at = NOW() - 3600;
    usage.value = {
      plan: { b: { available: true, fetched_at: NOW(), meters: meters({ session: 9 }) } },
      fallback: null,
      poke: { b: { date: "2026-09-08", at, resets_at: at + 5 * 3600, verified: true } },
    };
    expect(render(<UsagePill />)).toMatch(/poked [^→]+ → resets /);
    usage.value = {
      ...usage.value,
      poke: { b: { date: "2026-09-08", at, resets_at: null, verified: false } },
    };
    expect(render(<UsagePill />)).toContain("→ not anchored");
  });

  it("leaves the morning poke out for an account with no 5h limit", () => {
    const at = NOW() - 3600;
    usage.value = {
      plan: { b: { available: true, fetched_at: NOW(), meters: meters({ week_all: 9 }) } },
      fallback: null,
      poke: { b: { date: "2026-09-08", at, resets_at: null, verified: false } },
    };
    expect(render(<UsagePill />)).not.toContain("poked ");
  });

  it("drops a morning poke older than a day from the account tooltip", () => {
    const at = NOW() - 86400 - 60;
    usage.value = {
      plan: { b: { available: true, fetched_at: NOW(), meters: meters({ session: 9 }) } },
      fallback: null,
      poke: { b: { date: "2026-09-08", at, resets_at: at + 5 * 3600, verified: true } },
    };
    expect(render(<UsagePill />)).not.toContain("poked ");
  });

  it("explains the 🔥 burn-pace threshold on a visible hot meter's tooltip (THI-427)", () => {
    usage.value = {
      plan: {
        default: {
          available: true, fetched_at: NOW(),
          meters: { week_all: { label: "week_all", percent: 50, hot: true } },
        },
      },
      fallback: null,
    };
    const html = render(<UsagePill />);
    expect(html).toContain("🔥 burning ≥2× the even-burn pace for this window");
  });

  it("marks a collapsed account 🔥 for a hot meter it doesn't draw, as Clawd sees it", () => {
    usage.value = {
      plan: {
        default: {
          available: true, fetched_at: NOW(),
          meters: { session: { label: "session", percent: 35, hot: true }, week_all: { label: "week_all", percent: 81 } },
        },
      },
      fallback: null,
    };
    const html = render(<UsagePill />);
    expect(html).toContain("<b>81%</b>"); // the headline is week, not the burning session meter
    expect(html).toMatch(/class="usage-acct-more"[^>]*>🔥</);
    expect(html).toContain("session: burning 🔥");
  });

  it("marks a hidden meter that's on track to hit its limit with a red arrow", () => {
    usage.value = {
      plan: {
        default: {
          available: true, fetched_at: NOW(),
          meters: { session: { label: "session", percent: 30, projected_recent: 130 }, week_all: { label: "week_all", percent: 81 } },
        },
      },
      fallback: null,
    };
    expect(render(<UsagePill />)).toMatch(/class="usage-acct-more blow"[^>]*>→</);
  });

  it("marks an account 💤 when its Fable budget is on pace to go unused", () => {
    const soon = NOW() + 30 * 3600;
    usage.value = {
      plan: {
        default: {
          available: true, fetched_at: NOW(),
          meters: { week_all: { label: "w", percent: 4, projected_percent: 13, resets_at: NOW() + 100 * 3600 },
                    week_fable: { label: "f", percent: 4, projected_percent: 13, resets_at: NOW() + 100 * 3600 } },
        },
        b: {
          available: true, fetched_at: NOW(),
          meters: { week_all: { label: "w", percent: 9, projected_percent: 11, resets_at: soon },
                    week_fable: { label: "f", percent: 14, projected_percent: 18, resets_at: soon } },
        },
      },
      fallback: null,
    };
    const html = render(<UsagePill />);
    expect(html.match(/usage-acct-waste/g)).toHaveLength(1);
    expect(html).toContain("on pace for 18% at reset");
  });
});

describe("openUsageDetails", () => {
  it("opens the pill to every meter, as a click does (a usage notification's click)", () => {
    usage.value = { plan: { default: { available: true, fetched_at: NOW(), meters: meters({ session: 10, week_all: 20 }) } }, fallback: null, poke: {} };
    expect(render(<UsagePill />)).not.toContain("is-expanded");
    openUsageDetails();
    expect(render(<UsagePill />)).toContain("is-expanded");
  });
});

// The meters as usage.parse_antigravity_usage emits them: server order, server labels.
const GOOGLE = () => ({
  available: true,
  fetched_at: NOW(),
  meters: {
    "gemini-5h": { label: "Gemini session", percent: 9, resets_at: NOW() + 3600 },
    "gemini-weekly": { label: "Gemini week", percent: 34, resets_at: NOW() + 86400 },
  },
});

describe("<UsagePill> brand marks and the Google row", () => {
  const claudeOnly = () => ({
    plan: { default: { available: true, fetched_at: NOW(), meters: meters({ session: 10, week_all: 20 }) } },
    fallback: null,
    poke: {},
  });

  it("opens every Claude row with Claude's mark, and shows no Google row without Google meters", () => {
    for (const antigravity of [undefined, null, { available: false }, { available: true, meters: {} }]) {
      usage.value = { ...claudeOnly(), antigravity };
      const html = render(<UsagePill />);
      expect(html.match(/aria-label="Claude"/g)).toHaveLength(1);
      expect(html).not.toContain('aria-label="Antigravity"');
      expect(html).not.toContain("usage-acct-google");
    }
  });

  it("adds a Google row after the Claude accounts, collapsed to its binding meter", () => {
    usage.value = { ...claudeOnly(), antigravity: GOOGLE() };
    const html = render(<UsagePill />);
    expect(html.match(/aria-label="Antigravity"/g)).toHaveLength(1);
    expect(html.indexOf('aria-label="Claude"')).toBeLessThan(html.indexOf('aria-label="Antigravity"'));
    const row = html.slice(html.indexOf("usage-acct-google"));
    // The week meter binds (34% > 9%); the session one waits for a click.
    expect(row.match(/usage-item-bar/g)).toHaveLength(1);
    expect(row).toContain(">Gemini week<");
    expect(row).not.toContain(">Gemini session<");
    expect(row).toContain("<b>34%</b>");
    // Shown, not routed: no account letter on it.
    expect(row).not.toContain("usage-acct-label");
  });

  it("shows every Google meter, session first, when expanded", () => {
    usage.value = { ...claudeOnly(), antigravity: GOOGLE() };
    openUsageDetails();
    const row = render(<UsagePill />).split("usage-acct-google")[1];
    expect(row.indexOf("Gemini session")).toBeGreaterThan(-1);
    expect(row.indexOf("Gemini session")).toBeLessThan(row.indexOf("Gemini week"));
  });

  it("dims a Google row whose numbers are old", () => {
    usage.value = { ...claudeOnly(), antigravity: { ...GOOGLE(), fetched_at: NOW() - 86400 } };
    const html = render(<UsagePill />);
    expect(html).toContain("usage-acct usage-acct-google is-stale");
    expect(html).toContain("stale — last updated");
  });

  it("keeps Claude's estimate when no Claude account has meters, whatever Google has", () => {
    // Before the first plan fetch lands, or with every credential dead: the
    // Google numbers must not turn the estimate into "no data" rows.
    usage.value = {
      plan: { default: { available: false } },
      fallback: { available: true, messages: 3, input_tokens: 1200, reset_at: NOW() + 3600 },
      poke: {},
      antigravity: GOOGLE(),
    };
    const html = render(<UsagePill />);
    expect(html).toContain("usage-fallback");
    expect(html).toContain("5h: 1.2K");
    expect(html).not.toContain("no data");
    expect(html).not.toContain("usage-acct-google");
  });
});
