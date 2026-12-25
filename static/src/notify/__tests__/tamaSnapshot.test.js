import { effect } from "@preact/signals";
import { h } from "preact";
import renderToString from "preact-render-to-string";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CRITTERS, critterById } from "../../chrome/critters.js";
import { TamaScene } from "../../chrome/Tamagotchi.jsx";
import { dayOf, sceneProps } from "../../chrome/tamagotchi.js";
import { prefsSignal } from "../../prefs.js";
import { alerts, usage, wallSpans, walls, windows } from "../../store.js";
import {
  clearSnapshotCache,
  currentSceneProps,
  DEFAULT_BG,
  DEFAULT_MONO,
  inlineStyles,
  poseForKind,
  SNAPSHOT_HEIGHT,
  SNAPSHOT_WIDTH,
  snapshotCacheKey,
  snapshotForKind,
  snapshotScene,
} from "../tamaSnapshot.js";

afterEach(() => {
  clearSnapshotCache();
  prefsSignal.value = { ...prefsSignal.value, ui: {} };
  usage.value = null;
  walls.value = null;
  wallSpans.value = [];
  windows.value = [];
  alerts.value = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("poseForKind", () => {
  it("maps every supported banner kind to its Tamagotchi duty pose", () => {
    expect(poseForKind("needs_input")).toEqual({ duty: { kind: "bell" }, party: false });
    expect(poseForKind("question")).toEqual({ duty: { kind: "bell" }, party: false });
    expect(poseForKind("summary")).toEqual({ duty: { kind: "bell" }, party: false });
    expect(poseForKind("done")).toEqual({ duty: { kind: "done" }, party: false });
    expect(poseForKind("pr_merged")).toEqual({ duty: { kind: "merged" }, party: true });
    expect(poseForKind("ci_failed")).toEqual({ duty: { kind: "ci" }, party: false });
    expect(poseForKind("usage")).toEqual({ duty: { kind: "api" }, party: false });
  });

  it("returns null for unsupported or unknown kinds", () => {
    expect(poseForKind("notice")).toBeNull();
    expect(poseForKind("unknown")).toBeNull();
    expect(poseForKind(undefined)).toBeNull();
  });
});

describe("sceneProps (shared by live dock and banner snapshots)", () => {
  it("works for every critter in CRITTERS and defaults to Clawd", () => {
    const noon = new Date(2026, 6, 15, 14, 0);
    for (const c of CRITTERS) {
      const p = sceneProps(noon, { critter: c, duty: { kind: "done" } });
      expect(p.critter).toBe(c);
      expect(p.activity).toBe("code");
      const html = renderToString(h(TamaScene, p));
      expect(html).toContain('data-duty="done"');
      expect(html).not.toContain("tama-bubble");
    }
    expect(sceneProps(noon, { critter: null }).critter).toBe(CRITTERS[0]);
  });

  it("produces the right pose at desk, night, pastime, meal, and walled nap", () => {
    // Desk coding with morning coffee (9:30am weekday) + pr_merged party.
    const desk = sceneProps(new Date(2026, 6, 15, 9, 30), {
      critter: critterById("nox"),
      ...poseForKind("pr_merged"),
      working: 2,
    });
    expect(desk).toMatchObject({ activity: "code", coffee: true, party: true, duty: { kind: "merged" } });
    const deskHtml = renderToString(h(TamaScene, desk));
    expect(deskHtml).toContain("tama-hat-party");
    expect(deskHtml).not.toContain("tama-bubble");
    // Without a bubble, Fireworks uses BURSTS (2); with a bubble label, BURSTS_CLEAR (3).
    expect(deskHtml.match(/class="tama-firework"/g)).toHaveLength(2);
    const labeledHtml = renderToString(h(TamaScene, { ...desk, duty: { kind: "merged", label: "1", more: 0 } }));
    expect(labeledHtml).toContain("tama-bubble");
    expect(labeledHtml.match(/class="tama-firework"/g)).toHaveLength(3);

    // Night sleep (11pm) + bell -> wakes with alarm clock.
    const night = sceneProps(new Date(2026, 6, 15, 23, 0), { ...poseForKind("needs_input") });
    expect(night.activity).toBe("sleep");
    expect(renderToString(h(TamaScene, night))).toContain("tama-alarm");

    // Evening pastime (5:15pm weekday) + bell -> startle (!).
    const pastime = sceneProps(new Date(2026, 6, 15, 17, 15), { ...poseForKind("question") });
    expect(pastime.activity).not.toBe("code");
    expect(renderToString(h(TamaScene, pastime))).toContain("tama-startle");

    // Lunch (12:30pm weekday) carries a dish.
    const lunch = sceneProps(new Date(2026, 6, 15, 12, 30));
    expect(lunch.activity).toBe("eat");
    expect(lunch.dish).toBeTruthy();

    // Walled weekday coding hour -> nap at desk, deriving walled from day.walls when omitted.
    const at = new Date(2026, 6, 15, 14, 0);
    const until = new Date(2026, 6, 15, 15, 0).getTime() / 1000;
    const nap = sceneProps(at, { day: dayOf(at, null, [{ since: at.getTime() / 1000 - 600, until }]) });
    expect(nap.activity).toBe("nap");
    expect(nap.walled).toEqual({ day: null, time: "3pm" });
    expect(renderToString(h(TamaScene, nap))).toContain("3pm");

    // Open-ended wall span (until: null) and direct <TamaScene activity="nap" walled={null} /> never crash.
    const openNap = sceneProps(at, { day: dayOf(at, null, [{ since: at.getTime() / 1000 - 600, until: null }]) });
    expect(openNap.walled).toEqual({ day: null, time: "later" });
    expect(renderToString(h(TamaScene, { activity: "nap", walled: null }))).toContain("later");
  });
});

describe("snapshotCacheKey", () => {
  const base = () => ({
    critter: CRITTERS[0],
    activity: "code",
    dish: undefined,
    trick: false,
    season: "summer",
    occasion: null,
    coffee: false,
    mood: "calm",
    duty: { kind: "bell" },
    party: false,
    working: 2,
    walled: null,
  });

  it("changes whenever a drawn attribute changes and caps working panes at 4", () => {
    const k0 = snapshotCacheKey(base(), "#282b30");
    expect(snapshotCacheKey({ ...base(), critter: CRITTERS[1] }, "#282b30")).not.toBe(k0);
    expect(snapshotCacheKey({ ...base(), duty: { kind: "done" } }, "#282b30")).not.toBe(k0);
    expect(snapshotCacheKey({ ...base(), party: true }, "#282b30")).not.toBe(k0);
    expect(snapshotCacheKey({ ...base(), activity: "eat", dish: "ramen" }, "#282b30")).not.toBe(k0);
    expect(snapshotCacheKey({ ...base(), season: "winter" }, "#282b30")).not.toBe(k0);
    expect(snapshotCacheKey({ ...base(), occasion: "yearend" }, "#282b30")).not.toBe(k0);
    expect(snapshotCacheKey({ ...base(), mood: "furious" }, "#282b30")).not.toBe(k0);
    expect(snapshotCacheKey({ ...base(), walled: { day: null, time: "3pm" } }, "#282b30")).not.toBe(k0);
    expect(snapshotCacheKey(base(), "#111111")).not.toBe(k0);

    expect(snapshotCacheKey({ ...base(), working: 4 }, "#282b30")).toBe(
      snapshotCacheKey({ ...base(), working: 9 }, "#282b30"),
    );
  });
});

// Minimal DOM tree stub for testing inlineStyles + snapshotScene without jsdom.
function makeEl(tag, attrs = {}, children = [], computed = {}) {
  const map = new Map(Object.entries(attrs));
  const el = {
    tagName: tag,
    style: {},
    children,
    _computed: computed,
    getAttribute: (k) => (map.has(k) ? map.get(k) : null),
    setAttribute: (k, v) => { map.set(k, String(v)); },
    hasAttribute: (k) => map.has(k),
    querySelectorAll: () => {
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          out.push(c);
          walk(c);
        }
      };
      walk(el);
      return out;
    },
    cloneNode: () => {
      const clone = (node) =>
        makeEl(node.tagName, Object.fromEntries(node._attrs()), node.children.map(clone), node._computed);
      return clone(el);
    },
    _attrs: () => map,
  };
  return el;
}

function serializeEl(node) {
  const attrs = [...node._attrs().entries()].map(([k, v]) => ` ${k}="${v}"`).join("");
  const kids = node.children.map(serializeEl).join("");
  return `<${node.tagName}${attrs}>${kids}</${node.tagName}>`;
}

describe("inlineStyles", () => {
  it("resolves CSS vars, copies styles, hides awake lids, skips defaults, and preserves SVG transforms", () => {
    const line = makeEl("rect", { fill: "var(--line)" }, [], {
      fill: "rgba(120, 125, 135, 0.3)", stroke: "none", strokeWidth: "1px",
      opacity: "1", visibility: "visible", transform: "none",
    });
    const fallbackRect = makeEl("rect", { fill: "var(--accent)" }, [], { fill: "" });
    const varFallback = makeEl("rect", { fill: "var(--unset, #abc)" }, [], { fill: "" });
    const hiddenLegs = makeEl("g", { class: "tama-legs-b" }, [], { opacity: "0", display: "inline" });
    const displayNone = makeEl("g", {}, [], { display: "none" });
    const visHidden = makeEl("g", {}, [], { visibility: "hidden" });
    const lid = makeEl("g", { "data-role": "lid" }, [], { display: "inline" });
    const stroked = makeEl("path", {}, [], { stroke: "rgb(10, 20, 30)", strokeWidth: "0.8px" });
    const critterGroup = makeEl(
      "g",
      { class: "tama-critter", transform: "translate(2 3) scale(0.75)" },
      [],
      { transform: "matrix(0.75, 0, 0, 0.75, 2, 3)" },
    );
    const cssTransformed = makeEl(
      "g",
      { class: "css-only" },
      [],
      { transform: "translateY(-1px)", transformOrigin: "center", transformBox: "fill-box" },
    );
    const label = makeEl(
      "text",
      { "font-family": "var(--mono)", "font-size": "3.6", stroke: "var(--fg-3)" },
      [],
      { fontFamily: "", stroke: "", strokeWidth: "0.3px", fontWeight: "700" },
    );
    const defaultMonoLabel = makeEl("text", { "font-family": "var(--missing-font)" }, [], { fontFamily: "" });

    // Omit viewBox to exercise the default viewBox fallback too.
    const svg = makeEl("svg", {}, [
      line, fallbackRect, varFallback, hiddenLegs, displayNone, visHidden, lid, stroked,
      critterGroup, cssTransformed, label, defaultMonoLabel,
    ]);
    const clone = svg.cloneNode(true);
    const rootVars = { "--accent": "#52b4ea", "--fg-3": "#99a0ad", "--mono": "Menlo, monospace" };
    const rootStyle = { getPropertyValue: (k) => rootVars[k] || "" };

    inlineStyles(svg, clone, (el) => el._computed, rootStyle);

    expect(clone.getAttribute("xmlns")).toBe("http://www.w3.org/2000/svg");
    expect(clone.getAttribute("width")).toBe(String(SNAPSHOT_WIDTH));
    expect(clone.getAttribute("height")).toBe(String(SNAPSHOT_HEIGHT));
    expect(clone.getAttribute("viewBox")).toBe("0 0 34 24");

    const [
      cLine, cFallback, cVarFallback, cLegs, cDisplayNone, cVisHidden, cLid, cStroked,
      cCritter, cCss, cLabel, cDefaultMono,
    ] = clone.children;
    expect(cLine.getAttribute("fill")).toBe("rgba(120, 125, 135, 0.3)");
    expect(cLine.hasAttribute("stroke")).toBe(false);
    expect(cLine.hasAttribute("stroke-width")).toBe(false);
    expect(cLine.hasAttribute("visibility")).toBe(false);
    expect(cLine.style.transform).toBeUndefined();

    expect(cFallback.getAttribute("fill")).toBe("#52b4ea");
    expect(cVarFallback.getAttribute("fill")).toBe("#abc");
    expect(cLegs.getAttribute("opacity")).toBe("0");
    expect(cDisplayNone.getAttribute("display")).toBe("none");
    expect(cVisHidden.getAttribute("visibility")).toBe("hidden");
    expect(cLid.getAttribute("display")).toBe("none");
    expect(cStroked.getAttribute("stroke")).toBe("rgb(10, 20, 30)");
    expect(cStroked.getAttribute("stroke-width")).toBe("0.8px");
    expect(cCritter.getAttribute("transform")).toBe("translate(2 3) scale(0.75)");
    expect(cCritter.style.transform).toBeUndefined();
    expect(cCss.style.transform).toBe("translateY(-1px)");
    expect(cCss.style.transformOrigin).toBe("center");
    expect(cCss.style.transformBox).toBe("fill-box");
    expect(cLabel.getAttribute("font-family")).toBe("Menlo, monospace");
    expect(cLabel.getAttribute("stroke")).toBe("#99a0ad");
    expect(cLabel.getAttribute("stroke-width")).toBe("0.3px");
    expect(cLabel.getAttribute("font-weight")).toBe("700");
    expect(cDefaultMono.getAttribute("font-family")).toBe(DEFAULT_MONO);
  });
});

describe("snapshotScene", () => {
  function makeMockEnv({
    bg = "rgb(40, 43, 48)",
    tamaBg = null,
    loadMode = "sync",
    hasSvg = true,
    hasCtx = true,
    mountThrows = false,
    toDataURL = () => "data:image/png;base64,iVBORw0KGgo=",
  } = {}) {
    const calls = {
      mount: 0, mountArgs: null, unmount: 0, removed: 0, host: null,
      drawImage: 0, fillRectArgs: null, drawImageArgs: null, fillStyle: null, smoothing: null, canvasSize: null, src: null,
    };
    const svg = makeEl("svg", { viewBox: "0 0 34 24" }, [
      makeEl("rect", { fill: "var(--line)" }, [], { fill: "rgb(90, 95, 105)" }),
    ]);
    const existingTama = tamaBg !== null ? { _tamaBg: tamaBg } : null;

    const ctx = {
      imageSmoothingEnabled: true,
      fillStyle: "",
      fillRect: vi.fn((...args) => {
        calls.fillRectArgs = args;
        calls.fillStyle = ctx.fillStyle;
      }),
      drawImage: vi.fn((...args) => {
        calls.drawImage += 1;
        calls.drawImageArgs = args;
        calls.smoothing = ctx.imageSmoothingEnabled;
      }),
    };
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => (hasCtx ? ctx : null),
      toDataURL: () => {
        calls.canvasSize = [canvas.width, canvas.height];
        return toDataURL();
      },
    };
    const doc = {
      documentElement: {},
      body: { appendChild: vi.fn() },
      querySelector: (sel) => (sel === ".tama" ? existingTama : null),
      createElement: (tag) => {
        if (tag === "canvas") return canvas;
        const host = {
          className: "",
          style: {},
          querySelector: () => (hasSvg ? svg : null),
          remove: () => { calls.removed += 1; },
        };
        calls.host = host;
        return host;
      },
    };
    const win = {
      getComputedStyle: (el) => {
        if (el === doc.documentElement) return { getPropertyValue: () => bg };
        if (el === existingTama) return { backgroundColor: existingTama._tamaBg };
        if (el?._computed) return el._computed;
        return { backgroundColor: bg };
      },
    };

    class FakeImage {
      set src(v) {
        calls.src = v;
        if (loadMode === "sync") queueMicrotask(() => this.onload?.());
        else if (loadMode === "error") queueMicrotask(() => this.onerror?.());
        else if (loadMode === "hang") { /* never resolves */ }
      }
    }

    class FakeXMLSerializer {
      serializeToString(node) {
        return serializeEl(node);
      }
    }

    return {
      calls,
      env: {
        document: doc,
        window: win,
        Image: FakeImage,
        XMLSerializer: FakeXMLSerializer,
        mount: (props, host) => {
          calls.mount += 1;
          calls.mountArgs = [props, host];
          if (mountThrows) throw new Error("mount failed");
        },
        unmount: () => { calls.unmount += 1; },
        timeoutMs: 50,
      },
    };
  }

  it("renders into .tama.tama-snapshot at 16x with smoothing off, inlines styles, and caches hits", async () => {
    const { env, calls } = makeMockEnv();
    const props = sceneProps(new Date(2026, 6, 15, 14, 0), { ...poseForKind("done") });

    const first = await snapshotScene(props, env);
    expect(first).toBe("iVBORw0KGgo=");
    expect(calls.mount).toBe(1);
    expect(calls.mountArgs).toEqual([props, calls.host]);
    expect(calls.host.className).toBe("tama tama-snapshot");
    expect(calls.host.style.cssText).toContain("opacity:0");
    expect(calls.host.style.cssText).not.toContain("visibility:hidden");
    expect(calls.unmount).toBe(1);
    expect(calls.removed).toBe(1);
    expect(calls.smoothing).toBe(false);
    expect(calls.fillStyle).toBe("rgb(40, 43, 48)");
    expect(calls.fillRectArgs).toEqual([0, 0, SNAPSHOT_WIDTH, SNAPSHOT_HEIGHT]);
    expect(calls.drawImageArgs.slice(1)).toEqual([0, 0, SNAPSHOT_WIDTH, SNAPSHOT_HEIGHT]);
    expect(calls.canvasSize).toEqual([SNAPSHOT_WIDTH, SNAPSHOT_HEIGHT]);
    expect(calls.src).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
    const decodedSvg = decodeURIComponent(calls.src.slice("data:image/svg+xml;charset=utf-8,".length));
    expect(decodedSvg).toContain('fill="rgb(90, 95, 105)"');
    expect(decodedSvg).not.toContain("var(--line)");

    // Second call hits the cache without mounting or drawing again.
    const second = await snapshotScene(props, env);
    expect(second).toBe("iVBORw0KGgo=");
    expect(calls.mount).toBe(1);
    expect(calls.drawImage).toBe(1);
  });

  it("coalesces concurrent captures for the same key and evicts the oldest entry past 48", async () => {
    const { env, calls } = makeMockEnv();
    const base = new Date(2026, 6, 15, 14, 0);
    const props = sceneProps(base, { ...poseForKind("ci_failed") });
    const [a, b] = await Promise.all([snapshotScene(props, env), snapshotScene(props, env)]);
    expect(a).toBe("iVBORw0KGgo=");
    expect(b).toBe("iVBORw0KGgo=");
    expect(calls.mount).toBe(1);

    // Fill cache beyond MAX_CACHE (48) distinct keys; key 0 is evicted.
    clearSnapshotCache();
    const m = makeMockEnv();
    const firstKey = { ...props, dish: "dish-0" };
    await snapshotScene(firstKey, m.env);
    for (let i = 1; i <= 48; i++) {
      await snapshotScene({ ...props, dish: `dish-${i}` }, m.env);
    }
    expect(m.calls.mount).toBe(49);
    await snapshotScene(firstKey, m.env);
    expect(m.calls.mount).toBe(50);
  });

  it("resolves background from opaque .tama first, skipping transparent to --bg-1, then DEFAULT_BG", async () => {
    const props = sceneProps(new Date(2026, 6, 15, 14, 0), { ...poseForKind("done") });

    const opaque = makeMockEnv({ bg: "rgb(1, 2, 3)", tamaBg: "rgb(10, 20, 30)" });
    await snapshotScene(props, opaque.env);
    expect(opaque.calls.fillStyle).toBe("rgb(10, 20, 30)");

    clearSnapshotCache();
    const rgba0 = makeMockEnv({ bg: "rgb(4, 5, 6)", tamaBg: "rgba(0, 0, 0, 0)" });
    await snapshotScene(props, rgba0.env);
    expect(rgba0.calls.fillStyle).toBe("rgb(4, 5, 6)");

    clearSnapshotCache();
    const transparent = makeMockEnv({ bg: "rgb(7, 8, 9)", tamaBg: "transparent" });
    await snapshotScene(props, transparent.env);
    expect(transparent.calls.fillStyle).toBe("rgb(7, 8, 9)");

    clearSnapshotCache();
    const fallback = makeMockEnv({ bg: "" });
    await snapshotScene(props, fallback.env);
    expect(fallback.calls.fillStyle).toBe(DEFAULT_BG);
  });

  it("returns null on timeout, warns, cleans up, and does not poison the cache", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { env, calls } = makeMockEnv({ loadMode: "hang" });
    const props = sceneProps(new Date(2026, 6, 15, 14, 0), { ...poseForKind("needs_input") });

    const p = snapshotScene(props, env);
    await vi.advanceTimersByTimeAsync(50);
    expect(await p).toBeNull();
    expect(calls.unmount).toBe(1);
    expect(calls.removed).toBe(1);
    expect(warn).toHaveBeenCalled();

    // Next attempt with working Image succeeds (timeout wasn't cached).
    const ok = makeMockEnv();
    vi.useRealTimers();
    expect(await snapshotScene(props, ok.env)).toBe("iVBORw0KGgo=");
  });

  it("returns null and warns on missing DOM globals, missing svg, mount throw, null 2d context, load error, or tainted canvas", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const props = sceneProps(new Date(2026, 6, 15, 14, 0), { ...poseForKind("usage") });

    // No DOM globals in Node -> returns null cleanly without throwing.
    expect(await snapshotScene(props)).toBeNull();

    const noSvg = makeMockEnv({ hasSvg: false });
    expect(await snapshotScene(props, noSvg.env)).toBeNull();
    expect(noSvg.calls.removed).toBe(1);

    const threw = makeMockEnv({ mountThrows: true });
    expect(await snapshotScene(props, threw.env)).toBeNull();
    expect(threw.calls.unmount).toBe(1);
    expect(threw.calls.removed).toBe(1);

    expect(await snapshotScene(props, makeMockEnv({ hasCtx: false }).env)).toBeNull();
    expect(await snapshotScene(props, makeMockEnv({ loadMode: "error" }).env)).toBeNull();
    expect(
      await snapshotScene(props, makeMockEnv({ toDataURL: () => { throw new Error("SecurityError"); } }).env),
    ).toBeNull();
    expect(warn.mock.calls.length).toBeGreaterThanOrEqual(5);
  });

  it("snapshotForKind captures supported kinds and returns null for unsupported kinds", async () => {
    const { env } = makeMockEnv();
    const now = new Date(2026, 6, 15, 14, 0);
    expect(await snapshotForKind("done", { now, env })).toBe("iVBORw0KGgo=");
    expect(await snapshotForKind("notice", { now, env })).toBeNull();
  });
});

describe("currentSceneProps", () => {
  it("reads the picked critter and live signals without subscribing reactive effects", () => {
    prefsSignal.value = { ...prefsSignal.value, loaded: true, ui: { tama_critter: "ember" } };
    alerts.value = null;
    windows.value = [{ pid: "p1", state: "working" }];

    let runs = 0;
    const dispose = effect(() => {
      runs += 1;
      const p = currentSceneProps("pr_merged", new Date(2026, 6, 15, 14, 0));
      expect(p.critter.id).toBe("ember");
      expect(p.duty).toEqual({ kind: "merged" });
      expect(p.party).toBe(true);
      expect(p.working).toBeNull();
    });
    expect(runs).toBe(1);

    // Mutating signals read inside currentSceneProps must not re-run the effect.
    alerts.value = [];
    prefsSignal.value = { ...prefsSignal.value, ui: { tama_critter: "nox" } };
    expect(runs).toBe(1);
    dispose();

    // Hot usage surfaces furious mood, and wallSpans nap with walls=null still yields a valid reset time.
    const now = new Date(2026, 6, 15, 14, 0);
    const nowSec = now.getTime() / 1000;
    usage.value = {
      plan: {
        default: {
          available: true,
          fetched_at: nowSec,
          meters: { session: { percent: 80, hot: true, projected_percent: 120 } },
        },
      },
    };
    const moody = currentSceneProps("done", now);
    expect(moody.mood).toBe("furious");
    expect(moody.working).toBe(1);

    walls.value = null;
    wallSpans.value = [{ since: nowSec - 600, until: nowSec + 3600 }];
    const nap = currentSceneProps("done", now);
    expect(nap.activity).toBe("nap");
    expect(nap.walled).toEqual({ day: null, time: "3pm" });
    expect(renderToString(h(TamaScene, nap))).toContain("3pm");

    expect(currentSceneProps("unknown")).toBeNull();
  });
});
