// Stylesheet-wide checks biome can't make (it lints only JS and JSX).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const keyframeNames = (css) =>
  [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]);

// @keyframes are global: a second definition silently restyles every user of
// the first (the tamagotchi's mood flush once took over the fireplace's glow).
describe("styles.css", () => {
  it("defines each keyframes name once", () => {
    const names = keyframeNames(readFileSync(new URL("../../styles.css", import.meta.url), "utf8"));
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
  });

  it("shares no keyframes name with the generated critters.css", () => {
    // Both sheets load on one page, so a clash would restyle across them.
    const read = (f) => keyframeNames(readFileSync(new URL(`../../${f}`, import.meta.url), "utf8"));
    const critters = read("critters.css");
    expect(critters.length).toBeGreaterThan(0);
    expect(critters.filter((n) => read("styles.css").includes(n))).toEqual([]);
    expect(critters.filter((n, i) => critters.indexOf(n) !== i)).toEqual([]);
  });

  it("doesn't count a commented-out block", () => {
    expect(keyframeNames("/* @keyframes spin { } */ @keyframes spin { }")).toEqual(["spin"]);
  });

  const readStyles = () =>
    readFileSync(new URL("../../styles.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

  const ruleBody = (css, sel) => {
    const escaped = sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = css.match(new RegExp(`(?:^|[}\\n])\\s*${escaped}\\s*\\{([^}]*)\\}`));
    return m ? m[1] : null;
  };

  const parseDecls = (body) => {
    const decls = {};
    for (const part of body.split(";")) {
      const idx = part.indexOf(":");
      if (idx < 0) continue;
      const prop = part.slice(0, idx).trim().toLowerCase();
      const val = part.slice(idx + 1).trim().replace(/\s+/g, " ");
      if (prop) decls[prop] = val;
    }
    return decls;
  };

  it("defines distinct non-color geometric shapes for every paneBlip state", () => {
    const css = readStyles();
    const baseBody = ruleBody(css, ".blip::after");
    expect(baseBody).not.toBeNull();
    const baseDecls = parseDecls(baseBody);

    const states = ["asks", "working", "broken", "done", "done-old", "unknown", "idle", "shell"];
    for (const s of states) {
      expect(ruleBody(css, `.blip-${s}::after`), `missing .blip-${s}::after`).not.toBeNull();
    }

    // Merge each state onto .blip::after defaults, strip colour/animation, and sort
    // properties so declaration order or restated defaults cannot cause false uniqueness.
    const shapeOf = (s) => {
      const merged = { ...baseDecls, ...parseDecls(ruleBody(css, `.blip-${s}::after`)) };
      delete merged.animation;
      return Object.entries(merged)
        .map(([prop, val]) => [
          prop,
          val.replace(/var\(--[\w-]+\)/g, "COLOR").replace(/color-mix\([^)]*\)/g, "COLOR"),
        ])
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([prop, val]) => `${prop}:${val}`)
        .join(";");
    };
    const primary = ["asks", "working", "broken", "done", "unknown", "idle", "shell"];
    const shapes = primary.map(shapeOf);
    expect(new Set(shapes).size).toBe(primary.length);
  });

  it("sizes PaneRow's inline state blip cleanly and keeps Column Rule alignment at 36px", () => {
    const css = readStyles();
    const declsOf = (sel) => {
      const body = ruleBody(css, sel);
      expect(body, `missing rule ${sel}`).not.toBeNull();
      return parseDecls(body);
    };

    const rowBlip = declsOf(".pane-row-main .blip");
    expect(rowBlip.width).toBe("11px");
    expect(rowBlip.height).toBe("11px");
    expect(rowBlip["margin-right"]).toBe("-3px");

    const rowBlipAfter = declsOf(".pane-row-main .blip::after");
    expect(rowBlipAfter.animation).toBe("none");

    const meta = declsOf(".rail-meta");
    expect(meta["margin-left"]).toBe("36px");

    const foot = declsOf(".pane-foot");
    const footLeft = foot["margin-left"] ?? foot.margin?.split(" ")[3];
    expect(footLeft).toBe("36px");
  });

  it("matches DESIGN.md foreground token values", () => {
    const css = readFileSync(new URL("../../styles.css", import.meta.url), "utf8");
    const doc = readFileSync(new URL("../../../DESIGN.md", import.meta.url), "utf8");
    for (const token of ["fg-0", "fg-1", "fg-2", "fg-3", "fg-4"]) {
      const cssMatch = css.match(new RegExp(`--${token}:\\s*([^;]+);`));
      const docMatch = doc.match(new RegExp(`^\\s*${token}:\\s*"([^"]+)"`, "m"));
      expect(cssMatch?.[1]?.trim(), `--${token} in styles.css`).toBeTruthy();
      expect(docMatch?.[1]?.trim(), `${token} in DESIGN.md`).toBe(cssMatch[1].trim());
    }
  });
});

describe("history-styles.css", () => {
  // A var() with no definition is invalid at computed-value time, so the
  // property inherits instead: /history's tickets once lost Ticket Purple.
  it("uses only custom properties that a stylesheet on /history defines", () => {
    const read = (f) => readFileSync(new URL(`../../${f}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const [shared, history] = ["styles.css", "history-styles.css"].map(read);
    const defined = new Set([...`${shared}${history}`.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
    const used = [...history.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter((v) => !defined.has(v))).toEqual([]);
  });
});
