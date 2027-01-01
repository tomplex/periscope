// Pure keyboard navigation and roving-tabindex helpers for the split-view rail
// tree ([role="tree"]). Kept DOM-free (aside from reading Element attributes
// in handleRailKeyDown) so tree navigation and editable-target guards can be
// unit-tested directly without mounting the full rail.

const EDITABLE_SELECTOR =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), .xterm';

export function isEditableTarget(target) {
  return Boolean(target?.closest?.(EDITABLE_SELECTOR));
}

// Shared Enter/Space activation handler for <div role="treeitem"> rows.
// Checking e.target === e.currentTarget keeps nested inputs, links, and action
// buttons from activating the parent row.
export function onRowActivateKey(onActivate) {
  return (e) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onActivate();
    }
  };
}

// Pick the single row key that owns tabIndex={0} in [role="tree"]:
//   1. the last focused/clicked row, if still visible
//   2. otherwise the currently selected row (e.g. "pane:<pid>"), if visible
//   3. otherwise the first visible row
export function resolveActiveRowKey(visibleKeys, focusedKey, selectedKey) {
  if (!visibleKeys.length) return null;
  if (focusedKey && visibleKeys.includes(focusedKey)) return focusedKey;
  if (selectedKey && visibleKeys.includes(selectedKey)) return selectedKey;
  return visibleKeys[0];
}

// WAI-ARIA Tree View keyboard action for a visible row list:
//   rows: [{ key, parentKey, expanded: true | false | null }]
//   idx:  index of the currently focused row
//   key:  KeyboardEvent.key
// Returns { type: "focus", index } | { type: "expand", index, key } |
//         { type: "collapse", index, key } | null.
export function nextTreeAction(rows, idx, key) {
  if (!rows.length || idx < 0 || idx >= rows.length) return null;
  const cur = rows[idx];
  switch (key) {
    case "ArrowDown": {
      const next = Math.min(idx + 1, rows.length - 1);
      return next !== idx ? { type: "focus", index: next } : null;
    }
    case "ArrowUp": {
      const next = Math.max(idx - 1, 0);
      return next !== idx ? { type: "focus", index: next } : null;
    }
    case "Home":
      return idx !== 0 ? { type: "focus", index: 0 } : null;
    case "End":
      return idx !== rows.length - 1 ? { type: "focus", index: rows.length - 1 } : null;
    case "ArrowRight": {
      if (cur.expanded === false) return { type: "expand", index: idx, key: cur.key };
      if (cur.expanded === true) {
        for (let i = idx + 1; i < rows.length; i++) {
          if (rows[i].parentKey === cur.key) return { type: "focus", index: i };
        }
      }
      return null;
    }
    case "ArrowLeft": {
      if (cur.expanded === true) return { type: "collapse", index: idx, key: cur.key };
      if (cur.parentKey) {
        const parentIdx = rows.findIndex((r) => r.key === cur.parentKey);
        if (parentIdx >= 0) return { type: "focus", index: parentIdx };
      }
      return null;
    }
    default:
      return null;
  }
}

const TREE_KEYS = new Set(["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"]);

// Handle keydown on the [role="tree"] container. Accepts callbacks so Rail.jsx
// stays thin and the full event dispatch (including editable/terminal/modifier
// guards) is directly testable.
export function handleRailKeyDown(e, { onFocusKey, onSetExpanded }) {
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  if (isEditableTarget(e.target)) return false;
  if (e.target?.closest?.(".track-menu-pop")) return false;
  if (!TREE_KEYS.has(e.key)) return false;
  const currentRow = e.target?.closest?.(".rail-row[data-row-key]");
  if (!currentRow) return false;
  const rowEls = [...e.currentTarget.querySelectorAll(".rail-row[data-row-key]")];
  const idx = rowEls.indexOf(currentRow);
  if (idx < 0) return false;
  const rows = rowEls.map((el) => {
    const raw = el.getAttribute("aria-expanded");
    return {
      key: el.dataset.rowKey,
      parentKey: el.dataset.parentKey || null,
      expanded: raw === "true" ? true : raw === "false" ? false : null,
    };
  });
  const action = nextTreeAction(rows, idx, e.key);
  if (!action) return false;
  e.preventDefault();
  if (action.type === "focus") {
    const targetEl = rowEls[action.index];
    if (targetEl) {
      onFocusKey?.(targetEl.dataset.rowKey);
      targetEl.focus();
    }
    return true;
  }
  if (action.type === "expand" || action.type === "collapse") {
    const collapseKey = rowEls[action.index]?.dataset.collapseKey;
    if (collapseKey) onSetExpanded?.(collapseKey, action.type === "expand");
    return true;
  }
  return false;
}
