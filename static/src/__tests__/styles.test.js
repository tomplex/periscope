// Stylesheet-wide checks biome can't make (it lints only JS and JSX).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const readCss = (file, { comments = false } = {}) => {
  const raw = readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  return comments ? raw : stripComments(raw);
};

const keyframeNames = (css) =>
  [...stripComments(css).matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]);

// Balanced parser for color-mix(...) so nested var(...) parentheses don't cut
// the expression short.
function extractColorMixes(css) {
  const out = [];
  const re = /color-mix\(/g;
  for (const m of css.matchAll(re)) {
    let depth = 1;
    let i = m.index + m[0].length;
    while (i < css.length && depth > 0) {
      if (css[i] === "(") depth += 1;
      else if (css[i] === ")") depth -= 1;
      i += 1;
    }
    if (depth === 0) out.push(css.slice(m.index, i));
  }
  return out;
}

// Extract pixel font-size values from both `font-size:` and `font:` shorthand
// declarations (ignoring line-height after `/`).
function extractFontSizesPx(css) {
  const hits = [];
  for (const m of css.matchAll(/font-size\s*:\s*(\d+(?:\.\d+)?)px/g)) {
    hits.push({ raw: m[0], px: Number(m[1]) });
  }
  for (const m of css.matchAll(/(?:^|[;{\s])font\s*:([^;{}]+)/g)) {
    const val = m[1];
    const sizeMatch = val.match(/(?:^|\s)(\d+(?:\.\d+)?)px(?:\s*\/|\s|$)/);
    if (sizeMatch) hits.push({ raw: `font:${val.trim()}`, px: Number(sizeMatch[1]) });
  }
  return hits;
}

// @keyframes are global: a second definition silently restyles every user of
// the first.
describe("styles.css", () => {
  // With any duration `visibility` turns late, and PaneMenu focuses itself as soon as it is placed.
  it("stops every transition under reduced motion, so the pane menu can take the focus", () => {
    const [, duration] = readCss("styles.css").match(/prefers-reduced-motion: reduce\)[\s\S]*?\*, \*::before, \*::after \{ transition-duration: ([^ ;]+)/);
    expect(duration).toBe("0s");
  });

  // Allow sits under the command, and isCommandClipped sees only the server's clip.
  it("shows all the lines of a command in the Next card and the flyout", () => {
    expect(readCss("styles.css")).toMatch(/:is\(\.next-words, \.blip-fly-ask\):has\(\.next-code\)\s*\{[^}]*-webkit-line-clamp:\s*none/);
  });

  it("defines each keyframes name once", () => {
    const names = keyframeNames(readCss("styles.css"));
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
  });

  it("doesn't count a commented-out block", () => {
    expect(keyframeNames("/* @keyframes spin { } */ @keyframes spin { }")).toEqual(["spin"]);
  });

  // Design-token and rail polish invariants.
  it("defines --pin-gold once and never hardcodes #d8b33a elsewhere", () => {
    const css = readCss("styles.css");
    expect(css).toMatch(/--pin-gold\s*:\s*#d8b33a\s*;/);
    const hexHits = [...css.matchAll(/#d8b33a/gi)];
    expect(hexHits).toHaveLength(1);
    expect(css).toContain("var(--pin-gold)");
  });

  it("keeps all font-size and font shorthand declarations at or above the 10px scale floor", () => {
    const css = readCss("styles.css");
    const sizes = extractFontSizesPx(css);
    expect(sizes.length).toBeGreaterThan(0);
    expect(sizes.filter((s) => s.px < 10).map((s) => s.raw)).toEqual([]);
    // Sanity check that shorthand parsing catches sub-10px values.
    expect(extractFontSizesPx(".x { font: 400 9.5px/15px var(--mono); }").filter((s) => s.px < 10)).toHaveLength(1);
  });

  it("mixes danger and warning tints against opaque surfaces in srgb, never oklch", () => {
    const css = readCss("styles.css");
    const badMixes = extractColorMixes(css).filter(
      (expr) =>
        /^color-mix\(\s*in\s+oklch\b/.test(expr) &&
        !expr.includes("transparent") &&
        /var\(--s-(?:danger|working)\)/.test(expr)
    );
    expect(badMixes).toEqual([]);
    // Sanity check that balanced parsing catches either operand position.
    expect(
      extractColorMixes("a { background: color-mix(in oklch, var(--bg-1) 80%, var(--s-danger)); }")
    ).toEqual(["color-mix(in oklch, var(--bg-1) 80%, var(--s-danger))"]);
  });

  it("keeps rail rows pointer-cursor, review labels upright, and dimmed pane rows compact", () => {
    const css = readCss("styles.css");
    expect(css).toMatch(/\.rail-row\[draggable="true"\]\s*\{[^}]*cursor:\s*pointer;/);
    expect(css).not.toMatch(/\.rail-row\[draggable="true"\][^{]*\{[^}]*cursor:\s*grab(?:bing)?\b/);
    expect(css).not.toMatch(/\.rail-review\s+\.rail-label\s*\{[^}]*font-style:\s*italic/);
    expect(css).toMatch(/#rail\s+\.pane-row\.rail-dim:not\(\.pane-expanded\)\s+\.rail-meta\s*\{[^}]*display:\s*none\s*;/);
  });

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
    const css = readCss("styles.css");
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
    const css = readCss("styles.css");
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
    const [shared, history] = ["styles.css", "history-styles.css"].map((f) => readCss(f));
    const defined = new Set([...`${shared}${history}`.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
    const used = [...history.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter((v) => !defined.has(v))).toEqual([]);
  });
});
