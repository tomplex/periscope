// Shared section-header primitive for the left rail: a collapse chevron, an
// uppercase label, and an optional right-aligned count badge. Presentational
// only — collapse state and count are owned by the caller (prefs / computed),
// never here. Instanced for PINNED / TRACKS / ACTIVITY.
export function SectionHeader({
  icon, label, count, collapsed, onToggle, rowKey, collapseKey = rowKey, tabIndex = -1, level = 1,
}) {
  return (
    <button
      type="button"
      class="rail-row section-header"
      role="treeitem"
      aria-level={level}
      tabIndex={tabIndex}
      aria-expanded={!collapsed}
      data-row-key={rowKey}
      data-collapse-key={collapseKey}
      onClick={onToggle}
    >
      <span class="rail-chev" aria-hidden="true">{collapsed ? "▸" : "▾"}</span>
      {icon ? <span class="section-header-icon" aria-hidden="true">{icon}</span> : null}
      <span class="section-header-label">{label}</span>
      {count != null && count > 0
        ? <span class="section-header-count">{count}</span>
        : null}
    </button>
  );
}
