import { describe, expect, it } from "vitest";
import {
  filterClosedRows,
  idleCloseLine,
  morningClosed,
  morningToastText,
  sweepDateKey,
  todaySweepCutoff,
  verdictWords,
} from "../../idleClose.js";

const row = (name, verdict = "closes") => ({ name, verdict });

describe("idleCloseLine", () => {
  it("counts and names the panes that close", () => {
    expect(idleCloseLine([row("notify-buttons"), row("pinned-one", "pinned"), row("bq-cost-guard")])).toBe(
      "2 panes close at 04:00 tonight: notify-buttons, bq-cost-guard",
    );
    expect(idleCloseLine([row("notify-buttons")])).toBe("1 pane closes at 04:00 tonight: notify-buttons");
  });

  it("says so when no pane closes", () => {
    expect(idleCloseLine([row("a", "weekend")])).toBe("No pane closes at 04:00 tonight");
  });
});

describe("verdictWords", () => {
  it("maps every verdict code to its words", () => {
    expect(verdictWords("closes")).toBe("closes at 04:00");
    expect(verdictWords("needs-input")).toBe("stays · needs you");
    expect(verdictWords("background-shell")).toBe("stays · background shell");
    expect(verdictWords("no-transcript")).toBe("stays · no transcript");
    expect(verdictWords("split-window")).toBe("stays · split window");
    expect(verdictWords("weekend")).toBe("stays · weekend skipped");
  });

  it("formats every other code as stays · <code>", () => {
    expect(verdictWords("pinned")).toBe("stays · pinned");
    expect(verdictWords("done")).toBe("stays · done");
    expect(verdictWords("working")).toBe("stays · working");
    expect(verdictWords("draft")).toBe("stays · draft");
    expect(verdictWords("")).toBe("");
  });
});

describe("morningClosed and morningToastText", () => {
  const localTs = (y, m, d, h, min = 0) => Math.floor(new Date(y, m - 1, d, h, min, 0, 0).getTime() / 1000);

  it("selects closed panes at or after today's 04:00 local time", () => {
    const now = new Date(2026, 10, 20, 9, 15);
    expect(sweepDateKey(now)).toBe("2026-11-20");
    expect(todaySweepCutoff(now)).toBe(localTs(2026, 11, 20, 4, 0));

    const rows = [
      { session_id: "exact", closed_at: localTs(2026, 11, 20, 4, 0), mem_mb: 512 },
      { session_id: "after", closed_at: localTs(2026, 11, 20, 4, 2), mem_mb: 768 },
      { session_id: "before", closed_at: localTs(2026, 11, 20, 3, 59), mem_mb: 400 },
      { session_id: "yesterday", closed_at: localTs(2026, 11, 19, 4, 0), mem_mb: 300 },
    ];
    expect(morningClosed(rows, now).map((r) => r.session_id)).toEqual(["exact", "after"]);
  });

  it("returns empty before today's 04:00 when only yesterday's panes exist", () => {
    const earlyMorning = new Date(2026, 10, 20, 2, 30);
    const rows = [{ session_id: "yest", closed_at: localTs(2026, 11, 19, 4, 0) }];
    expect(morningClosed(rows, earlyMorning)).toEqual([]);
  });

  it("formats singular/plural toast copy with total freed RAM when known", () => {
    expect(morningToastText([])).toBe("");
    expect(morningToastText([{ mem_mb: 812 }])).toBe("1 idle pane closed at 04:00 · 812M freed");
    expect(morningToastText([{ mem_mb: 1024 }, { mem_mb: 512 }])).toBe("2 idle panes closed at 04:00 · 1.5G freed");
    expect(morningToastText([{ mem_mb: null }])).toBe("1 idle pane closed at 04:00");
  });
});

describe("filterClosedRows", () => {
  const rows = [
    { session_id: "s1", name: "notify-buttons", track_name: "Periscope", branch: "feat/notify", linked_pr: 71, linked_linear: "THI-473" },
    { session_id: "s2", name: "bq-cost-guard", track_name: "Faraday", branch: "fix/cost", repo_label: "fdy" },
  ];

  it("matches across name, track, branch, PR, ticket, and repo", () => {
    expect(filterClosedRows(rows, "").length).toBe(2);
    expect(filterClosedRows(rows, "faraday").map((r) => r.session_id)).toEqual(["s2"]);
    expect(filterClosedRows(rows, "#71").map((r) => r.session_id)).toEqual(["s1"]);
    expect(filterClosedRows(rows, "thi-473").map((r) => r.session_id)).toEqual(["s1"]);
    expect(filterClosedRows(rows, "zzz")).toEqual([]);
  });
});
