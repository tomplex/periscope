import { describe, expect, it, vi } from "vitest";
import {
  handleRailKeyDown,
  isEditableTarget,
  nextTreeAction,
  onRowActivateKey,
  resolveActiveRowKey,
} from "../railNav.js";

describe("resolveActiveRowKey", () => {
  const visible = ["sec:projects", "track:t1", "pane:p1", "pane:p2", "sec:activity"];

  it("keeps focusedKey when still visible", () => {
    expect(resolveActiveRowKey(visible, "track:t1", "pane:p2")).toBe("track:t1");
  });

  it("falls back to selectedKey when focusedKey is absent or hidden", () => {
    expect(resolveActiveRowKey(visible, null, "pane:p2")).toBe("pane:p2");
    expect(resolveActiveRowKey(visible, "pane:closed", "pane:p2")).toBe("pane:p2");
  });

  it("falls back to the first visible row when neither focusedKey nor selectedKey is visible", () => {
    expect(resolveActiveRowKey(visible, "pane:hidden", "pane:also-hidden")).toBe("sec:projects");
    expect(resolveActiveRowKey(visible, null, null)).toBe("sec:projects");
  });

  it("returns null for an empty list", () => {
    expect(resolveActiveRowKey([], "pane:p1", "pane:p1")).toBeNull();
  });
});

describe("onRowActivateKey", () => {
  it("activates on Enter or Space when the row itself is the target", () => {
    const fn = vi.fn();
    const handler = onRowActivateKey(fn);
    const row = {};

    const eEnter = { key: "Enter", target: row, currentTarget: row, preventDefault: vi.fn() };
    handler(eEnter);
    expect(eEnter.preventDefault).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledTimes(1);

    const eSpace = { key: " ", target: row, currentTarget: row, preventDefault: vi.fn() };
    handler(eSpace);
    expect(eSpace.preventDefault).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("ignores nested targets and non-activation keys", () => {
    const fn = vi.fn();
    const handler = onRowActivateKey(fn);
    const row = {};
    const child = {};

    const eChild = { key: "Enter", target: child, currentTarget: row, preventDefault: vi.fn() };
    handler(eChild);
    const eOther = { key: "a", target: row, currentTarget: row, preventDefault: vi.fn() };
    handler(eOther);

    expect(fn).not.toHaveBeenCalled();
    expect(eChild.preventDefault).not.toHaveBeenCalled();
    expect(eOther.preventDefault).not.toHaveBeenCalled();
  });
});

describe("isEditableTarget", () => {
  it("returns false for null, undefined, and non-matching targets", () => {
    expect(isEditableTarget(null)).toBe(false);
    expect(isEditableTarget(undefined)).toBe(false);
    expect(isEditableTarget({})).toBe(false);
    expect(isEditableTarget({ closest: () => null })).toBe(false);
  });

  it("queries closest with [contenteditable]:not([contenteditable=\"false\"]) and editable/terminal selectors", () => {
    let seenSelector = "";
    const target = {
      closest: (sel) => {
        seenSelector = sel;
        return null;
      },
    };
    expect(isEditableTarget(target)).toBe(false);
    expect(seenSelector).toContain('[contenteditable]:not([contenteditable="false"])');
    expect(seenSelector).toContain("input");
    expect(seenSelector).toContain("textarea");
    expect(seenSelector).toContain("select");
    expect(seenSelector).toContain(".xterm");
  });
});

describe("nextTreeAction", () => {
  const tree = [
    { key: "sec:pinned", parentKey: null, expanded: true },
    { key: "pin:p1", parentKey: "sec:pinned", expanded: null },
    { key: "sec:projects", parentKey: null, expanded: true },
    { key: "track:empty", parentKey: "sec:projects", expanded: true },
    { key: "track:t1", parentKey: "sec:projects", expanded: true },
    { key: "pane:p1", parentKey: "track:t1", expanded: null },
    { key: "wt:t1::feat", parentKey: "track:t1", expanded: true },
    { key: "pane:p2", parentKey: "wt:t1::feat", expanded: null },
    { key: "track:closed", parentKey: "sec:projects", expanded: false },
    { key: "sec:activity", parentKey: null, expanded: false },
  ];
  const at = (key) => tree.findIndex((r) => r.key === key);

  it("moves linearly on ArrowDown, ArrowUp, Home, and End", () => {
    expect(nextTreeAction(tree, 0, "ArrowDown")).toEqual({ type: "focus", index: 1 });
    expect(nextTreeAction(tree, 0, "ArrowUp")).toBeNull();
    expect(nextTreeAction(tree, tree.length - 1, "ArrowDown")).toBeNull();
    expect(nextTreeAction(tree, 4, "ArrowUp")).toEqual({ type: "focus", index: 3 });
    expect(nextTreeAction(tree, 4, "Home")).toEqual({ type: "focus", index: 0 });
    expect(nextTreeAction(tree, 0, "Home")).toBeNull();
    expect(nextTreeAction(tree, 4, "End")).toEqual({ type: "focus", index: tree.length - 1 });
    expect(nextTreeAction(tree, tree.length - 1, "End")).toBeNull();
  });

  it("ArrowRight expands a collapsed node without moving focus", () => {
    expect(nextTreeAction(tree, at("track:closed"), "ArrowRight")).toEqual({
      type: "expand",
      index: at("track:closed"),
      key: "track:closed",
    });
    expect(nextTreeAction(tree, at("sec:activity"), "ArrowRight")).toEqual({
      type: "expand",
      index: at("sec:activity"),
      key: "sec:activity",
    });
  });

  it("ArrowRight moves from an expanded node to its first direct child", () => {
    expect(nextTreeAction(tree, at("sec:pinned"), "ArrowRight")).toEqual({ type: "focus", index: at("pin:p1") });
    expect(nextTreeAction(tree, at("sec:projects"), "ArrowRight")).toEqual({ type: "focus", index: at("track:empty") });
    expect(nextTreeAction(tree, at("track:t1"), "ArrowRight")).toEqual({ type: "focus", index: at("pane:p1") });
    expect(nextTreeAction(tree, at("wt:t1::feat"), "ArrowRight")).toEqual({ type: "focus", index: at("pane:p2") });
  });

  it("ArrowRight does nothing on an empty expanded node or a leaf row", () => {
    // Empty expanded track must NOT jump to the next sibling track.
    expect(nextTreeAction(tree, at("track:empty"), "ArrowRight")).toBeNull();
    expect(nextTreeAction(tree, at("pane:p1"), "ArrowRight")).toBeNull();
    expect(nextTreeAction(tree, at("pin:p1"), "ArrowRight")).toBeNull();
  });

  it("ArrowLeft collapses an expanded node without moving focus", () => {
    expect(nextTreeAction(tree, at("sec:projects"), "ArrowLeft")).toEqual({
      type: "collapse",
      index: at("sec:projects"),
      key: "sec:projects",
    });
    expect(nextTreeAction(tree, at("track:t1"), "ArrowLeft")).toEqual({
      type: "collapse",
      index: at("track:t1"),
      key: "track:t1",
    });
    expect(nextTreeAction(tree, at("wt:t1::feat"), "ArrowLeft")).toEqual({
      type: "collapse",
      index: at("wt:t1::feat"),
      key: "wt:t1::feat",
    });
  });

  it("ArrowLeft moves from a leaf or collapsed child node to its parent row", () => {
    expect(nextTreeAction(tree, at("pane:p2"), "ArrowLeft")).toEqual({ type: "focus", index: at("wt:t1::feat") });
    expect(nextTreeAction(tree, at("pane:p1"), "ArrowLeft")).toEqual({ type: "focus", index: at("track:t1") });
    expect(nextTreeAction(tree, at("track:closed"), "ArrowLeft")).toEqual({ type: "focus", index: at("sec:projects") });
    expect(nextTreeAction(tree, at("pin:p1"), "ArrowLeft")).toEqual({ type: "focus", index: at("sec:pinned") });
  });

  it("ArrowLeft does nothing on a collapsed root section", () => {
    expect(nextTreeAction(tree, at("sec:activity"), "ArrowLeft")).toBeNull();
  });
});

describe("handleRailKeyDown & editable/terminal guards", () => {
  function makeRow(key, { parentKey = null, collapseKey = null, expanded = null } = {}) {
    const dataset = { rowKey: key };
    if (parentKey) dataset.parentKey = parentKey;
    if (collapseKey) dataset.collapseKey = collapseKey;
    const el = {
      dataset,
      getAttribute: (name) => (name === "aria-expanded" && expanded != null ? String(expanded) : null),
      closest: (sel) => (sel === ".rail-row[data-row-key]" ? el : null),
      focus: vi.fn(),
    };
    return el;
  }

  function makeEvent(key, target, rowEls, extra = {}) {
    return {
      key,
      target,
      currentTarget: { querySelectorAll: () => rowEls },
      preventDefault: vi.fn(),
      ...extra,
    };
  }

  it("moves focus and updates roving key for ArrowDown, ArrowUp, Home, and End", () => {
    const r1 = makeRow("sec:projects", { collapseKey: "sec:projects", expanded: true });
    const r2 = makeRow("track:t1", { parentKey: "sec:projects", collapseKey: "repo:t1", expanded: true });
    const r3 = makeRow("pane:p1", { parentKey: "track:t1" });
    const rows = [r1, r2, r3];
    const onFocusKey = vi.fn();
    const onSetExpanded = vi.fn();

    const eDown = makeEvent("ArrowDown", r1, rows);
    expect(handleRailKeyDown(eDown, { onFocusKey, onSetExpanded })).toBe(true);
    expect(eDown.preventDefault).toHaveBeenCalledTimes(1);
    expect(onFocusKey).toHaveBeenLastCalledWith("track:t1");
    expect(r2.focus).toHaveBeenCalledTimes(1);

    const eUp = makeEvent("ArrowUp", r3, rows);
    expect(handleRailKeyDown(eUp, { onFocusKey, onSetExpanded })).toBe(true);
    expect(eUp.preventDefault).toHaveBeenCalledTimes(1);
    expect(onFocusKey).toHaveBeenLastCalledWith("track:t1");
    expect(r2.focus).toHaveBeenCalledTimes(2);

    const eHome = makeEvent("Home", r3, rows);
    expect(handleRailKeyDown(eHome, { onFocusKey, onSetExpanded })).toBe(true);
    expect(eHome.preventDefault).toHaveBeenCalledTimes(1);
    expect(onFocusKey).toHaveBeenLastCalledWith("sec:projects");
    expect(r1.focus).toHaveBeenCalledTimes(1);

    const eEnd = makeEvent("End", r1, rows);
    expect(handleRailKeyDown(eEnd, { onFocusKey, onSetExpanded })).toBe(true);
    expect(eEnd.preventDefault).toHaveBeenCalledTimes(1);
    expect(onFocusKey).toHaveBeenLastCalledWith("pane:p1");
    expect(r3.focus).toHaveBeenCalledTimes(1);

    expect(onSetExpanded).not.toHaveBeenCalled();
  });

  it("moves to parent on ArrowLeft from a child and to first child on ArrowRight from an expanded parent", () => {
    const sec = makeRow("sec:projects", { collapseKey: "sec:projects", expanded: true });
    const track = makeRow("track:t1", { parentKey: "sec:projects", collapseKey: "repo:t1", expanded: true });
    const pane = makeRow("pane:p1", { parentKey: "track:t1" });
    const rows = [sec, track, pane];
    const onFocusKey = vi.fn();
    const onSetExpanded = vi.fn();

    const eRight = makeEvent("ArrowRight", track, rows);
    expect(handleRailKeyDown(eRight, { onFocusKey, onSetExpanded })).toBe(true);
    expect(eRight.preventDefault).toHaveBeenCalledTimes(1);
    expect(onFocusKey).toHaveBeenLastCalledWith("pane:p1");
    expect(pane.focus).toHaveBeenCalledTimes(1);

    const eLeft = makeEvent("ArrowLeft", pane, rows);
    expect(handleRailKeyDown(eLeft, { onFocusKey, onSetExpanded })).toBe(true);
    expect(eLeft.preventDefault).toHaveBeenCalledTimes(1);
    expect(onFocusKey).toHaveBeenLastCalledWith("track:t1");
    expect(track.focus).toHaveBeenCalledTimes(1);

    expect(onSetExpanded).not.toHaveBeenCalled();
  });

  it("passes data-collapse-key to onSetExpanded on ArrowLeft collapse and ArrowRight expand", () => {
    const open = makeRow("track:t1", { parentKey: "sec:projects", collapseKey: "repo:t1", expanded: true });
    const closed = makeRow("track:t2", { parentKey: "sec:projects", collapseKey: "repo:t2", expanded: false });
    const onFocusKey = vi.fn();
    const onSetExpanded = vi.fn();

    const eLeft = makeEvent("ArrowLeft", open, [open, closed]);
    expect(handleRailKeyDown(eLeft, { onFocusKey, onSetExpanded })).toBe(true);
    expect(eLeft.preventDefault).toHaveBeenCalledTimes(1);
    expect(onSetExpanded).toHaveBeenCalledWith("repo:t1", false);

    const eRight = makeEvent("ArrowRight", closed, [open, closed]);
    expect(handleRailKeyDown(eRight, { onFocusKey, onSetExpanded })).toBe(true);
    expect(eRight.preventDefault).toHaveBeenCalledTimes(1);
    expect(onSetExpanded).toHaveBeenCalledWith("repo:t2", true);
  });

  it("ignores keys inside .track-menu-pop even when nested in an expanded rail row", () => {
    const track = makeRow("track:t1", { parentKey: "sec:projects", collapseKey: "repo:t1", expanded: true });
    const pane = makeRow("pane:p1", { parentKey: "track:t1" });
    const menuItem = {
      closest: (sel) => {
        if (sel === ".track-menu-pop") return {};
        if (sel === ".rail-row[data-row-key]") return track;
        return null;
      },
    };
    const onFocusKey = vi.fn();
    const onSetExpanded = vi.fn();

    for (const key of ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"]) {
      const e = makeEvent(key, menuItem, [track, pane]);
      expect(handleRailKeyDown(e, { onFocusKey, onSetExpanded })).toBe(false);
      expect(e.preventDefault).not.toHaveBeenCalled();
    }
    expect(onFocusKey).not.toHaveBeenCalled();
    expect(onSetExpanded).not.toHaveBeenCalled();
  });

  it("ignores keys while typing in inputs, contenteditable, or xterm", () => {
    const r1 = makeRow("track:t1", { collapseKey: "repo:t1", expanded: true });
    const r2 = makeRow("pane:p1", { parentKey: "track:t1" });
    const onFocusKey = vi.fn();
    const onSetExpanded = vi.fn();

    for (const kind of ["input", "textarea", "select", "contenteditable", ".xterm"]) {
      const target = {
        closest: (sel) => {
          if (sel.includes(kind)) return {};
          if (sel === ".rail-row[data-row-key]") return r1;
          return null;
        },
      };
      expect(isEditableTarget(target)).toBe(true);
      const e = makeEvent("ArrowDown", target, [r1, r2]);
      expect(handleRailKeyDown(e, { onFocusKey, onSetExpanded })).toBe(false);
      expect(e.preventDefault).not.toHaveBeenCalled();
    }
    expect(onFocusKey).not.toHaveBeenCalled();
    expect(onSetExpanded).not.toHaveBeenCalled();
    expect(r2.focus).not.toHaveBeenCalled();
  });

  it("ignores non-tree keys, modified arrow keys, and targets outside rail rows", () => {
    const r1 = makeRow("sec:projects", { collapseKey: "sec:projects", expanded: true });
    const r2 = makeRow("track:t1", { parentKey: "sec:projects", collapseKey: "repo:t1", expanded: true });
    const onFocusKey = vi.fn();
    const onSetExpanded = vi.fn();

    for (const key of ["Enter", "Tab", " ", "Escape"]) {
      const ev = makeEvent(key, r1, [r1, r2]);
      expect(handleRailKeyDown(ev, { onFocusKey, onSetExpanded })).toBe(false);
      expect(ev.preventDefault).not.toHaveBeenCalled();
    }

    const modEv = makeEvent("ArrowDown", r1, [r1, r2], { metaKey: true });
    expect(handleRailKeyDown(modEv, { onFocusKey, onSetExpanded })).toBe(false);

    const outsideTarget = { closest: () => null };
    const outsideEv = makeEvent("ArrowDown", outsideTarget, [r1, r2]);
    expect(handleRailKeyDown(outsideEv, { onFocusKey, onSetExpanded })).toBe(false);
    expect(onFocusKey).not.toHaveBeenCalled();
    expect(onSetExpanded).not.toHaveBeenCalled();
  });
});
