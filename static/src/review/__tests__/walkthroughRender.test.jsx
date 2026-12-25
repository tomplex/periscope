// Render-path tests for the walkthrough page (THI-443). render-to-string runs
// no effects, so these drive the pure WalkthroughView with fixed data, and
// press the pure pieces (ReviewedToggle) by calling them, as hunk.test.jsx does.
import { options, render as mount } from "preact";
import render from "preact-render-to-string";
import { afterEach, describe, expect, it, vi } from "vitest";
import { highlightCode } from "../../preview/highlightCode.jsx";
import { parseCite } from "../../split/mdMeta.js";
import {
  CommentForm, commentOutcome, drafts, Evidence, MemoHunk, ReviewedToggle, reveal, sendHint, Walkthrough, WalkthroughView,
} from "../Walkthrough.jsx";
import { evidenceFor, parseWalkthrough, reuseDiff, stopSig } from "../walkthrough.js";

const DOC = `# Gauge

> branch: feat/x · head: abc · pr: 12

Panes cost more and \`nothing\` said so.

## Adds a gauge
> kind: system-touch · refs: a/one.py, b/missing.py

Prose one. See \`a/one.py:1\` and \`b/missing.py\`.

\`\`\`mermaid
flowchart LR
  a --> b
\`\`\`

## Reuses the cache
> kind: reuse

Prose two.
`;
const diff = { files: [{ path: "a/one.py", hunks: [{ new_start: 1, lines: [{ kind: "add", text: "x" }] }] }] };
const base = { text: DOC, comments: [], diff, stale_by: 0 };
const view = (over = {}, props = {}) => render(
  <WalkthroughView data={{ ...base, ...over }} repo="fdy" branch="feat/x" pr={null} hl={null}
    reviewed={{}} toggleErrors={{}} error={null} onToggleReviewed={() => {}} onPosted={() => {}} {...props} />,
);
const count = (html, s) => html.split(s).length - 1;
const firstSig = stopSig(parseWalkthrough(DOC).stops[0]);

describe("<WalkthroughView> header", () => {
  it("shows the title, the PR and progress, and no staleness badge when current", () => {
    const html = view();
    expect(html).toContain('<h2 class="wt-title">Gauge</h2>');
    expect(html).toContain("PR #12");
    expect(html).toContain('<span class="wt-progress">0 / 2 reviewed</span>');
    expect(html).not.toContain("wt-badge");
  });
  it("warns when stale and says when there is no worktree", () => {
    expect(view({ stale_by: 3 })).toContain('<span class="wt-badge is-warn">stale: 3 commits</span>');
    expect(view({ stale_by: 1 })).toContain(">stale: 1 commit<");
    expect(view({ stale_by: null, diff: null })).toContain('<span class="wt-badge">no worktree</span>');
  });
  it("says staleness is unknown when the worktree no longer has the recorded head", () => {
    // stale_by null with a diff: the head was rebased away (reviews.stale_by).
    expect(view({ stale_by: null })).toContain('<span class="wt-badge is-warn">stale: unknown</span>');
  });
  it("links the PR only when the queue's PR is the one the walkthrough names", () => {
    const pr = { url: "https://github.com/o/r/pull/12", number: 12, state: "merged" };
    expect(view({}, { pr })).toContain(
      '<a class="rq-pr-link is-merged" href="https://github.com/o/r/pull/12" target="_blank" rel="noopener">PR #12</a>',
    );
    const other = view({}, { pr: { ...pr, number: 13 } });
    expect(other).toContain("<span>PR #12</span>");
    expect(other).not.toContain("rq-pr-link");
  });
  it("shows a failed refresh in the fixed header, in a status line that is always there", () => {
    expect(view()).toMatch(/<header class="wt-head">.*<div class="wt-error" role="status"><\/div><\/header>/);
    expect(view({}, { error: "HTTP 500" }))
      .toMatch(/<header class="wt-head">.*<div class="wt-error" role="status">refresh failed: HTTP 500<\/div><\/header>/);
  });
});

describe("<WalkthroughView> sparse documents", () => {
  it("falls back to the branch for the title and leaves out an absent problem statement", () => {
    const html = view({ text: "## Only\n> kind: reuse\n\nBody.\n", stale_by: null });
    expect(html).toContain('<h2 class="wt-title">feat/x</h2>');
    expect(html).not.toContain("wt-problem");
    expect(html).toContain('<span class="wt-toc-title">Only</span>');
    expect(html).toContain("Body.");
    expect(html).not.toContain("wt-empty-stops");
  });
  it("says so when there are no stops", () => {
    const html = view({ text: "" });
    expect(html).toContain('<p class="wt-empty-stops">no stops in this walkthrough</p>');
    expect(html).not.toContain("wt-intro");
    expect(html).not.toContain("wt-progress");
    const problemOnly = view({ text: "# T\n\nJust the problem.\n" });
    expect(problemOnly).toContain('class="md-doc wt-problem"><p class="md-p">Just the problem.</p>');
    expect(problemOnly).toContain("no stops in this walkthrough");
    expect(problemOnly).not.toContain("wt-toc");
  });
});

describe("<WalkthroughView> body", () => {
  it("renders the problem statement as markdown", () => {
    expect(view()).toMatch(/class="md-doc wt-problem"><p class="md-p">Panes cost more and <code class="md-icode">nothing<\/code>/);
  });
  it("numbers the contents and the stops, and marks reviewed ones in the contents", () => {
    const html = view({}, { reviewed: { "Adds a gauge": firstSig } });
    expect(html).toContain('<span class="wt-toc-n">1.</span>');
    expect(html).toContain('<span class="wt-toc-n">2.</span>');
    // The ✓ sits on the reviewed entry, and only there.
    expect(html).toMatch(/<span class="wt-toc-title">Adds a gauge<\/span><span class="wt-toc-done"/);
    expect(count(html, 'class="wt-toc-done"')).toBe(1);
    expect(html).toContain('<span class="wt-stop-n">2.</span> Reuses the cache');
  });
  it("colors each card by its kind", () => {
    const html = view();
    expect(html).toContain('class="wt-stop wt-kind-system-touch"');
    expect(html).toContain('class="wt-stop wt-kind-reuse"');
  });
  it("draws a stop's diagrams in their own row, out of the prose", () => {
    const html = view();
    expect(count(html, 'class="wt-diagrams"')).toBe(1);
    expect(count(html, 'class="md-mermaid"')).toBe(1);
    expect(html).toMatch(/class="wt-diagrams"><div class="md-mermaid"><div class="md-mermaid-svg is-zoomable"/);
  });
  it("puts the prose beside the code column, with the hidden files in one line", () => {
    const html = view();
    expect(count(html, 'class="wt-cols"')).toBe(2);
    expect(html).toContain('<span class="wt-file-name">one.py</span>');
    expect(html).toContain('<span class="wt-file-count">1 change</span>');
    expect(html).toContain("<summary>1 not in this diff</summary>");
  });
  it("collapses a file block past 300 lines to a button, and keeps its row and count", () => {
    const lines = (n) => Array.from({ length: n }, () => ({ kind: "add", text: "x" }));
    const big = { files: [{ path: "a/one.py", hunks: [{ new_start: 1, lines: lines(301) }] }] };
    const html = view({ diff: big });
    expect(html).toContain('<span class="wt-file-count">1 change</span>');
    expect(html).toContain('<button type="button" class="wt-ev-more">show 301 lines</button>');
    expect(html).not.toContain('class="dhunk"');
    const edge = { files: [{ path: "a/one.py", hunks: [{ new_start: 1, lines: lines(300) }] }] };
    expect(view({ diff: edge })).not.toContain("wt-ev-more");
    expect(view({ diff: edge })).toContain('class="dhunk"');
  });
  it("keeps a large block open by its ref, wherever a refetch moves it in the list", () => {
    const lines = (n) => Array.from({ length: n }, () => ({ kind: "add", text: "x" }));
    const small = { path: "a/small.py", hunks: [{ new_start: 1, lines: lines(2) }] };
    const big = { path: "a/big.py", hunks: [{ new_start: 1, lines: lines(301) }] };
    const refs = [parseCite("a/small.py"), parseCite("a/big.py")];
    const pressed = [];
    let more;
    let row;
    const prev = options.vnode;
    options.vnode = (v) => {
      prev?.(v);
      if (v.props?.class === "wt-ev-more") more = v;
      if (v.props?.class === "wt-file" && v.props.title === "a/big.py") row = v;
    };
    const ev = (files) => evidenceFor(refs, files);
    const col = (e, expanded) => render(
      <Evidence ev={e} title="S" noWorktree={false} hl={null} colRef={null} expanded={expanded}
        onGo={(i, key) => pressed.push(["go", i, key])} onExpand={(key) => pressed.push(["open", key])} />,
    );
    try {
      expect(col(ev([small, big]), new Set())).toContain('class="wt-ev-more"');
      more.props.onClick();
      row.props.onClick();
      expect(pressed).toEqual([["open", "a/big.py"], ["go", 1, "a/big.py"]]);
      // Opened, then the refetched diff puts it first: still open, and small stays as it was.
      const moved = col(ev([big, small]), new Set(["a/big.py"]));
      expect(moved).not.toContain("wt-ev-more");
      expect(count(moved, 'class="dhunk"')).toBe(2);
      expect(col(ev([big, small]), new Set(["a/small.py"]))).toContain("show 301 lines");
    } finally {
      options.vnode = prev;
    }
  });
  it("lists files without hunks when there is no worktree", () => {
    const html = view({ diff: null, stale_by: null });
    expect(html).toContain('<span class="wt-file-name">missing.py</span>');
    expect(html).toContain('<p class="wt-nodiff">no worktree, so code changes are unavailable</p>');
    expect(html).not.toContain("wt-file-count");
  });
  it("blames the worktree for missing code changes only when the header says there is none", () => {
    // A worktree whose diff base couldn't be found: staleness known, diff null.
    const html = view({ diff: null, stale_by: 0 });
    expect(html).toContain('<p class="wt-nodiff">code changes are unavailable</p>');
    expect(html).not.toContain("no worktree");
  });
  it("folds a reviewed stop to its title row, and only while its sig matches", () => {
    const folded = view({}, { reviewed: { "Adds a gauge": firstSig } });
    expect(folded).toContain('class="wt-stop wt-kind-system-touch is-folded"');
    expect(folded).toMatch(/<button type="button" class="wt-fold" aria-expanded="false"/);
    expect(folded).not.toContain("Prose one.");
    expect(folded).toContain("Prose two.");
    expect(folded).toContain("1 / 2 reviewed");
    expect(view({}, { reviewed: { "Adds a gauge": "00000000" } })).toContain("Prose one.");
  });
  it("collapses the comment box to a link named for its stop, over one live status line", () => {
    const html = view();
    expect(html).toContain('<button type="button" class="wt-link" aria-label="comment on Adds a gauge">comment</button>');
    expect(html).toContain('<button type="button" class="wt-link" aria-label="comment on Reuses the cache">comment</button>');
    expect(html).not.toContain("<textarea");
    // Present while empty: a live region that mounts with its text is often not announced.
    expect(count(html, '<span class="wt-comment-note" role="status"></span>')).toBe(2);
  });
  it("reopens a stop's box from its draft, and cancel discards the draft", () => {
    const key = "fdy\nfeat/x\nAdds a gauge";
    drafts.set(key, "half a thought");
    let cancel;
    const prev = options.vnode;
    options.vnode = (v) => {
      prev?.(v);
      if (v.props?.class === "wt-link" && v.props.children === "cancel") cancel = v;
    };
    try {
      const html = view();
      expect(html).toContain('<div class="wt-comment-box is-open">');
      expect(html).toContain('aria-label="comment on Adds a gauge">half a thought</textarea>');
      cancel.props.onClick();
      expect(drafts.has(key)).toBe(false);
      expect(view()).not.toContain("<textarea");
    } finally {
      options.vnode = prev;
      drafts.delete(key);
    }
  });
  it("shows a failed mark's error beside its toggle", () => {
    expect(view({}, { toggleErrors: { "Adds a gauge": "not saved: HTTP 500" } }))
      .toContain('<span class="wt-reviewed-err" role="alert">not saved: HTTP 500</span>');
  });
});

describe("<WalkthroughView> cites and accessibility", () => {
  it("makes a cite chip live only when the code column has its file", () => {
    const html = view();
    expect(html).toContain('<button type="button" class="md-cite" title="show in the code column">a/one.py:1</button>');
    expect(html).toContain(
      '<button type="button" class="md-cite is-inert" title="not among this stop\'s changes" aria-disabled="true">b/missing.py</button>',
    );
    // No worktree: nothing to scroll to, so every chip is inert.
    const bare = view({ diff: null, stale_by: null });
    expect(count(bare, 'class="md-cite is-inert"')).toBe(2);
    expect(bare).not.toContain('class="md-cite"');
  });
  it("names each stop's code column and describes its toggle by the stop's title", () => {
    const html = view();
    expect(html).toContain('aria-label="files and code changes: Adds a gauge"');
    expect(html).toContain('<h3 class="wt-stop-title" id="stop-adds-a-gauge__title">');
    expect(html).toContain('aria-describedby="stop-adds-a-gauge__title" aria-pressed="false">reviewed</button>');
    expect(html).toContain('aria-describedby="stop-reuses-the-cache__title"');
  });
  it("keeps title ids apart from stop ids, whatever the titles", () => {
    // Stop "X title" slugs to x-title: with a "-title" suffix, stop X's heading
    // would have claimed the same id as that stop's section.
    const html = view({ text: "# T\n\n## X\n\na\n\n## X title\n\nb\n" });
    for (const id of ["stop-x", "stop-x__title", "stop-x-title", "stop-x-title__title"]) {
      expect(count(html, `id="${id}"`)).toBe(1);
    }
  });
  it("gives the contents ✓ a name", () => {
    expect(view({}, { reviewed: { "Adds a gauge": firstSig } }))
      .toContain('<span class="wt-toc-done" role="img" aria-label="reviewed">✓</span>');
  });
  it("demotes headings in a stop and its comments below the stop's own h3", () => {
    const text = "# T\n\n## Stop\n> kind: reuse\n\nBody.\n\n### Detail\n";
    const html = view({ text, comments: [{ ts: "t", stop: "Stop", resolved: false, body: "## Fix\n\nthis" }] });
    expect(html).toContain('<h5 class="md-h md-h3">Detail</h5>');
    expect(html).toContain('<h4 class="md-h md-h2">Fix</h4>');
  });
  it("moves focus to the stop a contents entry scrolls to", () => {
    let entry;
    const calls = [];
    const el = { scrollIntoView: (o) => calls.push(["scroll", o.block]), focus: (o) => calls.push(["focus", o.preventScroll]) };
    const prev = options.vnode;
    const hadDoc = "document" in globalThis;
    const prevDoc = globalThis.document;
    options.vnode = (v) => {
      prev?.(v);
      if (v.props?.class === "wt-toc-item wt-kind-system-touch") entry = v;
    };
    globalThis.document = { getElementById: (id) => (id === "stop-adds-a-gauge" ? el : null) };
    try {
      // Focusable by script only, so the stop takes focus without joining the tab order.
      expect(view()).toContain('id="stop-adds-a-gauge" tabindex="-1"');
      entry.props.onClick();
      expect(calls).toEqual([["scroll", "start"], ["focus", true]]);
    } finally {
      options.vnode = prev;
      if (hadDoc) globalThis.document = prevDoc;
      else delete globalThis.document;
    }
  });
});

describe("<WalkthroughView> comments", () => {
  const comment = (stop, body, resolved = false) => ({ ts: "2026-10-29 10:00", stop, resolved, body });
  const comments = [comment("Adds a gauge", "why?"), comment("Adds a gauge", "fixed", true), comment("Gone stop", "orphan")];
  const stopAt = (html, title) => html.indexOf(`</span> ${title}`);
  it("lists each comment under its stop, and the ones for unknown titles last", () => {
    const html = view({ comments });
    const one = stopAt(html, "Adds a gauge");
    const two = stopAt(html, "Reuses the cache");
    const loose = html.indexOf("unattached comments");
    expect(html.indexOf("why?")).toBeGreaterThan(one);
    expect(html.indexOf("why?")).toBeLessThan(two);
    expect(html.indexOf("fixed")).toBeLessThan(two);
    expect(loose).toBeGreaterThan(two);
    expect(html.indexOf("orphan")).toBeGreaterThan(loose);
    expect(count(html, 'class="wt-comments"')).toBe(2);
  });
  it("puts a folded stop's comment count in its title row, since folding hides the replies", () => {
    const folded = view({ comments }, { reviewed: { "Adds a gauge": firstSig } });
    expect(folded).not.toContain("why?");
    expect(folded).toMatch(/class="wt-stop-head">.*<span class="wt-comment-chip">2 comments · 1 open<\/span>/);
    expect(count(folded, "wt-comment-chip")).toBe(1);
    const resolved = view({ comments: [comment("Adds a gauge", "ok", true)] }, { reviewed: { "Adds a gauge": firstSig } });
    expect(resolved).toContain('<span class="wt-comment-chip">1 comment</span>');
    // Unfolded, the comments are on show and need no chip; folded with none, nothing to count.
    expect(view({ comments })).not.toContain("wt-comment-chip");
    expect(view({}, { reviewed: { "Adds a gauge": firstSig } })).not.toContain("wt-comment-chip");
  });
});

describe("reveal", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  function setup(overflowY) {
    vi.stubGlobal("getComputedStyle", () => ({ overflowY }));
    const calls = [];
    const col = { scrollHeight: 900, clientHeight: 300, scrollTo: (o) => calls.push(["column", o.top]) };
    const el = {
      offsetTop: 400,
      scrollIntoView: (o) => calls.push(["page", o.block]),
      getBoundingClientRect: () => ({}),
      classList: { remove: () => {}, add: (k) => calls.push(["flash", k]) },
    };
    return { col, el, calls };
  }
  it("scrolls a column that scrolls on its own, not the page", () => {
    const { col, el, calls } = setup("auto");
    reveal(col, el);
    expect(calls).toEqual([["column", 392], ["flash", "is-flash"]]);
  });
  it("scrolls the page as little as it can when the column is static, however tall", () => {
    const { col, el, calls } = setup("visible");
    reveal(col, el);
    expect(calls).toEqual([["page", "nearest"], ["flash", "is-flash"]]);
  });
});

describe("walkthrough pieces", () => {
  it("MemoHunk redraws a hunk only when one of its props changes", () => {
    const props = { hunk: diff.files[0].hunks[0], lang: "python", hl: null, onOpen: null };
    const m = new MemoHunk(props);
    m.props = props;
    expect(m.shouldComponentUpdate({ ...props })).toBe(false);
    expect(m.shouldComponentUpdate({ ...props, hl: () => "" })).toBe(true);
    expect(m.shouldComponentUpdate({ ...props, hunk: { ...props.hunk } })).toBe(true);
  });
  it("ReviewedToggle presses through to onToggle and reports its state", () => {
    let pressed = 0;
    const button = ReviewedToggle({ on: false, onToggle: () => { pressed++; }, error: null }).props.children[1];
    expect(button.props["aria-pressed"]).toBe("false");
    button.props.onClick();
    expect(pressed).toBe(1);
    // One accessible name, "reviewed", in both states: aria-pressed carries the
    // state, and the ✓ is decoration (a changing label plus pressed would be read twice).
    expect(render(<ReviewedToggle on onToggle={() => {}} error={null} />))
      .toContain('aria-pressed="true"><span aria-hidden="true">✓ </span>reviewed</button>');
    expect(render(<ReviewedToggle on={false} onToggle={() => {}} error={null} />))
      .toContain('aria-pressed="false">reviewed</button>');
  });
  it("CommentForm shows the text, the send hint and its buttons, and leaves the note to its box", () => {
    const html = render(
      <CommentForm stop="Adds a gauge" text="why?" busy={false} textRef={null}
        onInput={() => {}} onSend={() => {}} onCancel={() => {}} />,
    );
    expect(html).toContain('aria-label="comment on Adds a gauge">why?</textarea>');
    expect(html).toContain('<button type="button" class="wt-btn">send</button>');
    expect(html).toContain('<button type="button" class="wt-link">cancel</button>');
    expect(html).toMatch(/<span class="wt-hint">(⌘|Ctrl\+)↩ to send<\/span>/);
    expect(html).not.toContain("wt-comment-note");
    expect(render(
      <CommentForm stop="S" text="  " busy={false} textRef={null} onInput={() => {}} onSend={() => {}} onCancel={() => {}} />,
    )).toMatch(/<button type="button" class="wt-btn" disabled(="")?>send<\/button>/);
  });
  it("CommentForm holds cancel while a send is out: cancel discards the draft, and a failed send would have lost it", () => {
    const html = render(
      <CommentForm stop="S" text="why?" busy textRef={null} onInput={() => {}} onSend={() => {}} onCancel={() => {}} />,
    );
    expect(html).toMatch(/<button type="button" class="wt-link" disabled(="")?>cancel<\/button>/);
  });
  it("sendHint names the keys for the platform", () => {
    expect(sendHint("MacIntel")).toBe("⌘↩ to send");
    expect(sendHint("Win32")).toBe("Ctrl+↩ to send");
    expect(sendHint(undefined)).toBe("Ctrl+↩ to send");
  });
  it("commentOutcome closes the box on delivery or save, and keeps the text on error", () => {
    expect(commentOutcome({ ok: true, status: 200, data: {} })).toEqual({ close: true, note: "sent to the owning pane" });
    expect(commentOutcome({ ok: false, status: 409, data: { detail: "no pane" } })).toEqual({ close: true, note: "saved, no pane" });
    expect(commentOutcome({ ok: false, status: 500, data: {} })).toEqual({ close: false, note: "HTTP 500" });
  });
  it("commentOutcome reads only a string detail: FastAPI's 422 detail is a list", () => {
    const list = [{ loc: ["body", "stop"], msg: "Field required", type: "missing" }];
    expect(commentOutcome({ ok: false, status: 422, data: { detail: list } })).toEqual({ close: false, note: "HTTP 422" });
    expect(commentOutcome({ ok: false, status: 409, data: { detail: list } })).toEqual({ close: true, note: "saved, not delivered" });
    expect(commentOutcome({ ok: false, status: 400, data: { detail: "bad stop" } })).toEqual({ close: false, note: "bad stop" });
  });
});

// Minimal DOM shim so preact's real `render()` runs shouldComponentUpdate,
// useMemo and useEffect across re-renders in Node without jsdom.
function fakeDom() {
  class Node {
    constructor(type) {
      this.nodeType = type;
      this.parentNode = null;
      this.childNodes = [];
    }
    get firstChild() { return this.childNodes[0] || null; }
    get nextSibling() {
      const s = this.parentNode?.childNodes;
      if (!s) return null;
      const i = s.indexOf(this);
      return i >= 0 ? s[i + 1] || null : null;
    }
    get textContent() { return this.nodeType === 3 ? this.data : this.childNodes.map((c) => c.textContent).join(""); }
    insertBefore(child, before) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      const i = before ? this.childNodes.indexOf(before) : -1;
      if (i >= 0) this.childNodes.splice(i, 0, child);
      else this.childNodes.push(child);
      return child;
    }
    appendChild(child) { return this.insertBefore(child, null); }
    removeChild(child) {
      const i = this.childNodes.indexOf(child);
      if (i >= 0) this.childNodes.splice(i, 1);
      child.parentNode = null;
      return child;
    }
  }
  class Element extends Node {
    constructor(tag) {
      super(1);
      this.localName = tag;
      this.tagName = tag.toUpperCase();
      this.attrs = {};
      this.style = {};
      this.className = "";
    }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener() {}
    removeEventListener() {}
  }
  class Text extends Node {
    constructor(data) { super(3); this.data = String(data); }
  }
  const doc = {
    createElement: (tag) => new Element(tag),
    createElementNS: (_ns, tag) => new Element(tag),
    createTextNode: (t) => new Text(t),
  };
  return { doc, root: new Element("div") };
}

describe("refetch avoids re-highlighting unchanged hunks (THI-447)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("does not re-highlight any hunk across a 13-stop ~10k-line refetch with fresh JSON", () => {
    const { doc, root } = fakeDom();
    vi.stubGlobal("document", doc);

    // 13 stops x 3 files x 250 lines = 9,750 shown lines (each file <= COLLAPSE_LINES).
    const stops = [];
    const files = [];
    for (let s = 0; s < 13; s++) {
      const refs = [];
      for (let f = 0; f < 3; f++) {
        const path = `pkg/s${s}_f${f}.py`;
        refs.push(path);
        const lines = Array.from({ length: 250 }, (_, k) => ({ kind: "add", text: `v_${s}_${f}_${k} = ${k}` }));
        files.push({ path, status: "added", additions: 250, deletions: 0, sig: `sig_${s}_${f}`, hunks: [{ old_start: 0, new_start: 1, header: "", lines }] });
      }
      stops.push(`## Stop ${s + 1}\n> kind: extension · refs: ${refs.join(", ")}\n\nProse for stop ${s + 1}.\n`);
    }
    const data = {
      text: `# Big PR\n\n> branch: feat/big · head: abc1234\n\nProblem.\n\n${stops.join("\n")}`,
      comments: [],
      diff: { base: "deadbeef", truncated: 0, files },
      stale_by: 0,
    };
    const hl = vi.fn((code) => code);
    const draw = (d) => mount(
      <WalkthroughView data={d} repo="fdy" branch="feat/big" pr={null} hl={hl}
        reviewed={{}} toggleErrors={{}} error={null} onToggleReviewed={() => {}} onPosted={() => {}} />,
      root,
    );

    draw(data);
    expect(hl).toHaveBeenCalledTimes(13 * 3 * 250);

    // Simulate a refetch delivering brand-new parsed JSON with a new comment and unchanged diff.
    const refetched = JSON.parse(JSON.stringify(data));
    refetched.diff = reuseDiff(data.diff, refetched.diff);
    refetched.comments.push({ ts: "2026-10-29T12:00", stop: "Stop 1", resolved: false, body: "looks good" });
    draw(refetched);
    expect(hl).toHaveBeenCalledTimes(13 * 3 * 250);
    expect(root.textContent).toContain("looks good");

    mount(null, root);
  });

  it("re-highlights only the changed file and updates when hunk offsets or headers shift", () => {
    const { doc, root } = fakeDom();
    vi.stubGlobal("document", doc);

    const text = [
      "# Multi",
      "",
      "> branch: feat/m · head: abc",
      "",
      "## First",
      "> kind: reuse · refs: pkg/a.py",
      "",
      "Prose A.",
      "",
      "## Second",
      "> kind: reuse · refs: pkg/b.py",
      "",
      "Prose B.",
    ].join("\n");
    const makeData = (aHunk, bHunk) => ({
      text,
      comments: [],
      stale_by: 0,
      diff: {
        base: "base",
        truncated: 0,
        files: [
          { path: "pkg/a.py", status: "modified", sig: "aaa", hunks: [aHunk] },
          { path: "pkg/b.py", status: "modified", sig: "bbb", hunks: [bHunk] },
        ],
      },
    });
    const a0 = { old_start: 1, new_start: 1, header: "def a():", lines: [{ kind: "ctx", text: "a1" }, { kind: "add", text: "a2" }] };
    const b0 = { old_start: 1, new_start: 1, header: "def b():", lines: [{ kind: "ctx", text: "b1" }, { kind: "add", text: "b2" }] };

    const seen = [];
    const hl = vi.fn((code) => { seen.push(code); return code; });
    const draw = (d) => mount(
      <WalkthroughView data={d} repo="fdy" branch="feat/m" pr={null} hl={hl}
        reviewed={{}} toggleErrors={{}} error={null} onToggleReviewed={() => {}} onPosted={() => {}} />,
      root,
    );

    const d0 = makeData(a0, b0);
    draw(d0);
    expect(seen).toEqual(["a1", "a2", "b1", "b2"]);

    // Change only b.py's line: a.py must not re-highlight, b.py must.
    seen.length = 0;
    const b1 = { old_start: 1, new_start: 1, header: "def b():", lines: [{ kind: "ctx", text: "b1" }, { kind: "add", text: "b2_new" }] };
    const d1 = makeData(JSON.parse(JSON.stringify(a0)), b1);
    d1.diff = reuseDiff(d0.diff, d1.diff);
    draw(d1);
    expect(seen).toEqual(["b1", "b2_new"]);
    expect(root.textContent).toContain("b2_new");

    // Shift only a.py's new_start (same lines & file.sig): a.py must redraw with @@ 25, b.py must not.
    seen.length = 0;
    const aShifted = { ...JSON.parse(JSON.stringify(a0)), new_start: 25, header: "def a_moved():" };
    const d2 = makeData(aShifted, JSON.parse(JSON.stringify(b1)));
    d2.diff = reuseDiff(d1.diff, d2.diff);
    draw(d2);
    expect(seen).toEqual(["a1", "a2"]);
    expect(root.textContent).toContain("@@ 25");
    expect(root.textContent).toContain("def a_moved():");

    mount(null, root);
  });

  it("Walkthrough reuses unchanged diff across sig refetches and keeps prior content on failed refetches", async () => {
    const { doc, root } = fakeDom();
    vi.stubGlobal("document", doc);

    const payloadA = (comments = []) => ({
      text: "# A\n\n> branch: feat/a · head: 111\n\n## Stop A\n> kind: reuse · refs: pkg/a.py\n\nBody A.\n",
      comments,
      reviewed: {},
      stale_by: 0,
      diff: {
        base: "base-a",
        truncated: 0,
        files: [{ path: "pkg/a.py", status: "modified", sig: "sa", hunks: [{ old_start: 1, new_start: 1, header: "def a", lines: [{ kind: "add", text: "alpha = 1" }] }] }],
      },
    });

    const first = payloadA([]);
    const firstHunk = first.diff.files[0].hunks[0];
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => first })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => payloadA([{ ts: "2026-10-29T12:00", stop: "Stop A", resolved: false, body: "reply landed" }]),
      })
      .mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({ detail: "boom" }) })
      .mockRejectedValueOnce(new Error("offline"));
    vi.stubGlobal("fetch", fetchMock);

    const renderSpy = vi.spyOn(MemoHunk.prototype, "render");
    const scuSpy = vi.spyOn(MemoHunk.prototype, "shouldComponentUpdate");
    mount(<Walkthrough repo="fdy" branch="feat/a" pr={null} sig="s1" />, root);
    // Wait until both the initial fetch and the lazy highlightCode import have
    // settled so a late setHl can't muddy the refetch assertions below.
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(root.textContent).toContain("alpha = 1");
      expect(renderSpy.mock.calls.some(([p]) => p.hl === highlightCode)).toBe(true);
    });
    const afterInitial = renderSpy.mock.calls.length;
    scuSpy.mockClear();

    // Poll-driven refetch (sig changed, new comment, identical diff in fresh JSON):
    // comment updates, reuseDiff preserves hunk identity, zero extra MemoHunk renders.
    mount(<Walkthrough repo="fdy" branch="feat/a" pr={null} sig="s2" />, root);
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(root.textContent).toContain("reply landed");
    });
    expect(scuSpy).toHaveBeenCalled();
    expect(scuSpy.mock.calls.at(-1)[0].hunk).toBe(firstHunk);
    expect(renderSpy.mock.calls.length).toBe(afterInitial);

    // Failed refetch (!res.ok): keeps prior content, shows error, zero extra MemoHunk renders.
    mount(<Walkthrough repo="fdy" branch="feat/a" pr={null} sig="s3" />, root);
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(root.textContent).toContain("refresh failed: boom");
    });
    expect(root.textContent).toContain("alpha = 1");
    expect(root.textContent).toContain("reply landed");
    expect(renderSpy.mock.calls.length).toBe(afterInitial);

    // Rejected fetch: keeps prior content, shows error, zero extra MemoHunk renders.
    mount(<Walkthrough repo="fdy" branch="feat/a" pr={null} sig="s4" />, root);
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(root.textContent).toContain("refresh failed: Error: offline");
    });
    expect(root.textContent).toContain("alpha = 1");
    expect(root.textContent).toContain("reply landed");
    expect(renderSpy.mock.calls.length).toBe(afterInitial);

    mount(null, root);
  });
});
