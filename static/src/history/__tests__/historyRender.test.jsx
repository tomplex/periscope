// Render-path tests for the dashboard History view (`▣ › closed` / `▣ › all`),
// the archived Transcript detail view, <TranscriptMessages>, <MorningClosedToast>,
// <Detail> dispatch, and <Header>/<BlipColumn> closed-count badges.
import render from "preact-render-to-string";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Header } from "../../chrome/Header.jsx";
import { MorningClosedToast } from "../../overlays/MorningClosedToast.jsx";
import { prefsSignal } from "../../prefs.js";
import { BlipColumn } from "../../split/BlipColumn.jsx";
import { Detail } from "../../split/Detail.jsx";
import { TranscriptMessages } from "../../split/Transcript.jsx";
import { closedPanes, historyQuery, railSelection } from "../../store.js";
import { ArchivedSessionDetail } from "../ArchivedSessionDetail.jsx";
import { HistoryView, TonightPreview } from "../HistoryView.jsx";

const CLOSED_ROW = {
  session_id: "s-closed-1",
  pid: "aaaa1111",
  name: "notify-buttons",
  branch: "feat/notify",
  cwd: "/Users/dev/periscope",
  repo_label: "periscope",
  track_id: "tk_dash",
  track_name: "Dashboard",
  mem_mb: 812,
  profile: "full",
  idle_since: 1794800000,
  closed_at: Math.floor(new Date(2026, 10, 20, 4, 0, 0, 0).getTime() / 1000),
  linked_pr: 71,
  linked_linear: "THI-473",
  linear_ticket: "THI-473",
  linear_ticket_source: "linked",
  resume_refusal: null,
};

// Recursively find a vnode matching a predicate so render tests can press real
// onClick handlers without a browser DOM.
function findVnode(node, pred) {
  if (!node || typeof node !== "object") return null;
  if (pred(node)) return node;
  const kids = node.props?.children;
  if (Array.isArray(kids)) {
    for (const c of kids) {
      const hit = findVnode(c, pred);
      if (hit) return hit;
    }
  } else if (kids) {
    return findVnode(kids, pred);
  }
  return null;
}

afterEach(() => {
  vi.unstubAllGlobals();
  closedPanes.value = null;
  historyQuery.value = "";
  railSelection.value = null;
  prefsSignal.value = { loaded: true, ui: {}, windows: {}, commands: [] };
});

describe("<HistoryView> (▣ › closed / ▣ › all)", () => {
  it("shows loading before /api/closed arrives, then an empty state with the closed tab selected", () => {
    expect(render(<HistoryView tab="closed" />)).toContain("loading…");
    closedPanes.value = [];
    const html = render(<HistoryView tab="closed" />);
    expect(html).toContain("No closed panes");
    expect(html).toMatch(/aria-selected="false"[^>]*>all<\/button>/);
    expect(html).toMatch(/aria-selected="true"[^>]*>closed<\/button>/);
  });

  it("selects the all tab when tab='all'", () => {
    closedPanes.value = [];
    const html = render(<HistoryView tab="all" initialResults={[]} />);
    expect(html).toMatch(/aria-selected="true"[^>]*>all<\/button>/);
    expect(html).toMatch(/aria-selected="false"[^>]*>closed<\/button>/);
  });

  it("renders closed panes with track, branch, PR, ticket, RAM, Transcript, and Resume buttons", () => {
    closedPanes.value = [CLOSED_ROW];
    const html = render(<HistoryView tab="closed" />);
    expect(html).toContain('data-icon="history"');
    expect(html).not.toContain("▣");
    expect(html).toContain("notify-buttons");
    expect(html).toContain("Dashboard");
    expect(html).toContain("feat/notify");
    expect(html).toContain("#71");
    expect(html).toContain("THI-473");
    expect(html).toContain("812M");
    expect(html).toContain(">Transcript<");
    expect(html).toContain(">Resume<");
    expect(html).toContain("hist-table-wrap");
  });

  it("disables Resume when Claude has no transcript (404)", () => {
    closedPanes.value = [{ ...CLOSED_ROW, resume_refusal: { status: 404, detail: "missing" } }];
    const html = render(<HistoryView tab="closed" />);
    expect(html).toContain("No transcript");
    expect(html).toContain("disabled");
  });

  it("filters closed panes live via historyQuery", () => {
    closedPanes.value = [
      CLOSED_ROW,
      { ...CLOSED_ROW, session_id: "s-closed-2", name: "bq-cost-guard", track_name: "Faraday" },
    ];
    historyQuery.value = "faraday";
    const html = render(<HistoryView tab="closed" />);
    expect(html).toContain("bq-cost-guard");
    expect(html).not.toContain("notify-buttons");
    expect(html).toContain("1 of 2 closed panes");
  });

  it("renders Tonight at 04:00 preview with verdict code words", () => {
    const html = render(
      <TonightPreview
        rows={[
          { name: "idle-one", weekday_hours: 76, mem_mb: 640, verdict: "closes" },
          { name: "asking", weekday_hours: 80, mem_mb: 500, verdict: "needs-input" },
          { name: "dev-srv", weekday_hours: 90, mem_mb: 900, verdict: "background-shell" },
          { name: "split-p", weekday_hours: 82, mem_mb: 300, verdict: "split-window" },
          { name: "wknd", weekday_hours: 40, mem_mb: 200, verdict: "weekend" },
          { name: "starred", weekday_hours: 95, mem_mb: 400, verdict: "pinned" },
        ]}
      />,
    );
    expect(html).toContain("closes at 04:00");
    expect(html).toContain("stays · needs you");
    expect(html).toContain("stays · background shell");
    expect(html).toContain("stays · split window");
    expect(html).toContain("stays · weekend skipped");
    expect(html).toContain("stays · pinned");
  });

  it("renders past sessions in ▣ › all with closed/unsummarized marks and Transcript/Resume actions", () => {
    const baseRow = {
      session_id: "s-hist-1",
      pane_name: "idle-close-spec",
      summary: "Wrote idle close view",
      project_path: "/Users/dev/periscope",
      branch: "main",
      ended_at: 1794900000,
      closed_at: CLOSED_ROW.closed_at,
      resume_refusal: null,
    };
    const html = render(<HistoryView tab="all" initialResults={[{ ...baseRow, unsummarized: true }]} />);
    expect(html).toContain("idle-close-spec");
    expect(html).toContain("Wrote idle close view");
    expect(html).toContain("closed ");
    expect(html).toContain('<span class="hist-mark">unsummarized</span>');
    expect(html).toContain(">Transcript<");
    expect(html).toContain(">Resume<");

    const summarizedHtml = render(<HistoryView tab="all" initialResults={[{ ...baseRow, unsummarized: false }]} />);
    expect(summarizedHtml).not.toContain('<span class="hist-mark">unsummarized</span>');
  });
});

describe("<TranscriptMessages>", () => {
  const sample = [
    {
      role: "assistant",
      uuid: "a1",
      text: "Inspecting file",
      tool_uses: [{ id: "t1", name: "Read", input: { file_path: "periscope/app.py" }, result: null }],
    },
  ];

  it("omits running…, tc-arg-clickable, and turn-current in readonly archived mode", () => {
    const html = render(<TranscriptMessages messages={sample} readonly highlightLast={false} />);
    expect(html).not.toContain("running…");
    expect(html).not.toContain("tc-arg-clickable");
    expect(html).not.toContain("turn-current");
    expect(html).toContain("periscope/app.py");
  });

  it("renders running…, tc-arg-clickable, and turn-current in live default mode", () => {
    const html = render(<TranscriptMessages messages={sample} />);
    expect(html).toContain("running…");
    expect(html).toContain("tc-arg-clickable");
    expect(html).toContain("turn-current");
  });
});

describe("<ArchivedSessionDetail>", () => {
  it("renders loading state when initialData is null and honors fromTab for Back", () => {
    const html = render(<ArchivedSessionDetail sessionId="abcdef123456" fromTab="closed" />);
    expect(html).toContain("Loading transcript…");
    expect(html).toContain('title="Back to History › closed"');
    expect(html).toContain('data-icon="history"');
    expect(html).toContain("› closed</button>");
    expect(html).toContain('tabindex="0"');
  });

  it("renders the archived transcript in the Detail area's Transcript tab with Resume", () => {
    const html = render(
      <ArchivedSessionDetail
        sessionId="arch-1"
        fromTab="all"
        initialData={{
          session_id: "arch-1",
          source: "archive",
          jsonl_missing: false,
          pane_name: "notify-buttons",
          summary: "Implemented toast notifications",
          project_path: "/Users/dev/periscope",
          branch: "feat/notify",
          track_name: "Dashboard",
          linked_pr: 71,
          linked_linear: "THI-473",
          linear_ticket: "THI-473",
          linear_ticket_source: "linked",
          closed_at: CLOSED_ROW.closed_at,
          mem_mb: 812,
          resume_refusal: null,
          messages: [
            { role: "user", uuid: "u1", text: "Fix the morning toast" },
            {
              role: "assistant",
              uuid: "a1",
              text: "Done.",
              tool_uses: [{ id: "t1", name: "Bash", input: { command: "npm test" }, result: "passed" }],
            },
            { role: "system", kind: "compact", uuid: "c1" },
          ],
        }}
      />,
    );
    expect(html).toContain('title="Back to History › all"');
    expect(html).toContain('data-icon="history"');
    expect(html).toContain("› all</button>");
    expect(html).toContain('role="tab"');
    expect(html).toContain(">Transcript<");
    expect(html).toContain(">archive<");
    expect(html).toContain("notify-buttons");
    expect(html).toContain("Fix the morning toast");
    expect(html).toContain("Bash");
    expect(html).toContain("npm test");
    expect(html).toContain("context compacted");
    expect(html).toContain(">Resume<");
  });

  it("renders jsonl_missing notice and source='transcript' badge cleanly", () => {
    const missing = render(
      <ArchivedSessionDetail
        sessionId="gone-1"
        fromTab="closed"
        initialData={{ session_id: "gone-1", source: "missing", jsonl_missing: true, messages: [] }}
      />,
    );
    expect(missing).toContain("archive copy of this transcript is missing on disk");

    const liveFallback = render(
      <ArchivedSessionDetail
        sessionId="live-1"
        fromTab="closed"
        initialData={{
          session_id: "live-1",
          source: "transcript",
          jsonl_missing: false,
          messages: [{ role: "user", uuid: "u1", text: "fallback turn" }],
        }}
      />,
    );
    expect(liveFallback).toContain(">past session<");
    expect(liveFallback).toContain("fallback turn");
  });

  it("shows archive-only notice instead of Resume when live transcript is 404", () => {
    const html = render(
      <ArchivedSessionDetail
        sessionId="arch-old"
        initialData={{
          session_id: "arch-old",
          source: "archive",
          jsonl_missing: false,
          pane_name: "ancient",
          messages: [{ role: "user", uuid: "u1", text: "old prompt" }],
          resume_refusal: { status: 404, detail: "Claude has no transcript" },
        }}
      />,
    );
    expect(html).toContain("archive only");
    expect(html).not.toContain(">Resume<");
  });
});

describe("<MorningClosedToast>", () => {
  const morning = new Date(2026, 10, 20, 8, 30);

  it("uses role='region' with role='status' on text, persists dismissal via prefs, and re-shows on day 2", () => {
    prefsSignal.value = { loaded: true, ui: {}, windows: {}, commands: [] };
    closedPanes.value = [CLOSED_ROW];
    const html = render(<MorningClosedToast now={morning} />);
    expect(html).toContain('role="region"');
    expect(html).toContain('<span class="toast-morning-text" role="status">1 idle pane closed at 04:00 · 812M freed</span>');
    expect(html).toContain("View closed");

    // Clicking × dismisses via UI prefs for today.
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      json: async () => ({ ok: true, ui: { morning_toast_dismissed_date: "2026-11-20" } }),
    })));
    const tree = MorningClosedToast({ now: morning });
    const dismissBtn = findVnode(tree, (n) => n.props?.class === "toast-morning-close");
    dismissBtn.props.onClick();
    expect(prefsSignal.value.ui.morning_toast_dismissed_date).toBe("2026-11-20");
    expect(render(<MorningClosedToast now={morning} />)).toBe("");

    // Next morning with a fresh sweep shows again.
    const nextMorning = new Date(2026, 10, 21, 8, 30);
    closedPanes.value = [
      { ...CLOSED_ROW, closed_at: Math.floor(new Date(2026, 10, 21, 4, 0).getTime() / 1000) },
    ];
    expect(render(<MorningClosedToast now={nextMorning} />)).toContain("1 idle pane closed at 04:00");
  });

  it("View closed button dismisses today's toast and selects history:closed", () => {
    prefsSignal.value = { loaded: true, ui: {}, windows: {}, commands: [] };
    closedPanes.value = [CLOSED_ROW];
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      json: async () => ({ ok: true, ui: { morning_toast_dismissed_date: "2026-11-20" } }),
    })));
    const tree = MorningClosedToast({ now: morning });
    const viewBtn = findVnode(tree, (n) => n.props?.class?.includes("toast-morning-btn"));
    viewBtn.props.onClick();
    expect(prefsSignal.value.ui.morning_toast_dismissed_date).toBe("2026-11-20");
    expect(railSelection.value).toBe("history:closed");
  });

  it("does not render for panes closed on an earlier day", () => {
    closedPanes.value = [CLOSED_ROW];
    const nextMorning = new Date(2026, 10, 21, 8, 30);
    expect(render(<MorningClosedToast now={nextMorning} />)).toBe("");
  });
});

describe("<Detail>, <Header>, and <BlipColumn> integration", () => {
  it("Detail dispatches history:closed and archived:closed:<id>", () => {
    closedPanes.value = [CLOSED_ROW];
    railSelection.value = "history:closed";
    const histHtml = render(<Detail />);
    expect(histHtml).toContain("history-view");
    expect(histHtml).toContain("notify-buttons");

    railSelection.value = "archived:closed:s-closed-1";
    const archHtml = render(<Detail />);
    expect(archHtml).toContain("detail-archived");
    expect(archHtml).toContain('title="Back to History › closed"');
    expect(archHtml).toContain('data-icon="history"');
  });

  it("Header and BlipColumn render .rail-closed-badge with closed count when closedPanes is non-empty", () => {
    closedPanes.value = [CLOSED_ROW, { ...CLOSED_ROW, session_id: "s-closed-2" }];
    expect(render(<Header />)).toContain('<span class="rail-closed-badge">2</span>');
    expect(render(<BlipColumn />)).toContain('<span class="rail-closed-badge">2</span>');

    closedPanes.value = [];
    expect(render(<Header />)).not.toContain("rail-closed-badge");
    expect(render(<BlipColumn />)).not.toContain("rail-closed-badge");
  });
});
