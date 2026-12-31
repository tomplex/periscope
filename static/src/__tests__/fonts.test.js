import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FONTS } from "../fonts.js";

const fonts = new URL("../../fonts/", import.meta.url);
const css = readFileSync(new URL("fonts.css", fonts), "utf8");
const INSTALLED = ["system-ui", "SF Mono", "Menlo"];

describe("the webfonts", () => {
  it("are all in static/fonts, for every face that Settings offers", () => {
    const faces = new Set([...css.matchAll(/font-family: '([^']+)'/g)].map((m) => m[1]));
    expect(FONTS.map((f) => f.face).filter((f) => !faces.has(f))).toEqual(INSTALLED);
    const files = [...css.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]);
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((f) => !existsSync(new URL(f, fonts)))).toEqual([]);
  });

  it("need no other server", () => {
    const styles = readFileSync(new URL("../../styles.css", import.meta.url), "utf8");
    expect([...(css + styles).matchAll(/url\(['"]?(https?:[^)]*)/g)].map((m) => m[1])).toEqual([]);
  });
});
