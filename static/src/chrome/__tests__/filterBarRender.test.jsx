// Render test for <FilterBar>: the state filter button highlights with
// .active whenever a non-"all" filter is selected.
import render from "preact-render-to-string";
import { afterEach, describe, expect, it } from "vitest";
import { currentFilter } from "../../store.js";
import { FilterBar } from "../FilterBar.jsx";

afterEach(() => {
  currentFilter.value = "all";
});

describe("<FilterBar>", () => {
  it("omits .active on #filter-dd-toggle when filter is 'all'", () => {
    currentFilter.value = "all";
    const html = render(<FilterBar />);
    expect(html).toContain('class="filter-btn tb-dd-toggle" id="filter-dd-toggle"');
    expect(html).toContain('<span id="filter-dd-label">all</span>');
  });

  it("adds .active on #filter-dd-toggle when a state filter is active", () => {
    for (const [key, label] of [
      ["needs-input", "needs input"],
      ["working", "working"],
      ["ci-bad", "CI ✗"],
    ]) {
      currentFilter.value = key;
      const html = render(<FilterBar />);
      expect(html).toContain('class="filter-btn tb-dd-toggle active" id="filter-dd-toggle"');
      expect(html).toContain(`<span id="filter-dd-label">${label}</span>`);
    }
  });
});
