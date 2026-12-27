// Render-path tests for the isometric periscope brand mark (<PeriscopeMark>),
// its placement beside the `periscope` wordmark, and static icon wiring.
import { readFileSync } from "node:fs";
import render from "preact-render-to-string";
import { afterEach, describe, expect, it } from "vitest";
import { prefsSignal } from "../../prefs.js";
import { BlipColumn } from "../../split/BlipColumn.jsx";
import { Header } from "../Header.jsx";
import { PeriscopeMark } from "../PeriscopeMark.jsx";

afterEach(() => {
  prefsSignal.value = { ...prefsSignal.value, ui: {} };
});

describe("<PeriscopeMark>", () => {
  it("renders a 16px isometric SVG using opaque DESIGN.md token mixes with no bleed-through", () => {
    const html = render(<PeriscopeMark />);
    expect(html).toContain('class="brand-mark"');
    expect(html).toContain('width="16"');
    expect(html).toContain('height="16"');
    expect(html).toContain('viewBox="0 0 24 24"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('focusable="false"');
    expect(html).toContain('fill-rule="evenodd"');
    expect(html).toContain('fill="var(--accent)"');
    expect(html).toContain('fill="currentColor"');
    expect(html).toContain('fill="color-mix(in oklch, currentColor 42%, var(--bg-0))"');
    expect(html).toContain('fill="color-mix(in oklch, currentColor 76%, var(--bg-0))"');
    expect(html).not.toContain("fill-opacity");
  });

  it("renders beside the periscope wordmark in <Header>", () => {
    const html = render(<Header />);
    expect(html).toMatch(
      /<span class="brand"><svg class="brand-mark"[^>]*>[\s\S]*?<\/svg>periscope<i class="brand-cursor"><\/i><\/span>/,
    );
  });

  it("renders beside the periscope wordmark in wide <BlipColumn>", () => {
    prefsSignal.value = { ...prefsSignal.value, ui: { blip_column_wide: true } };
    const html = render(<BlipColumn />);
    expect(html).toMatch(
      /<span class="brand"><svg class="brand-mark"[^>]*>[\s\S]*?<\/svg>periscope<\/span>/,
    );
  });

  it("omits .brand-mark in default narrow <BlipColumn> while keeping .brand-cursor", () => {
    prefsSignal.value = { ...prefsSignal.value, ui: { blip_column_wide: false } };
    const html = render(<BlipColumn />);
    expect(html).not.toContain('class="brand-mark"');
    expect(html).toContain('<i class="brand-cursor"></i>');
  });
});

describe("static icon wiring", () => {
  const readStatic = (file) => readFileSync(new URL(`../../../${file}`, import.meta.url), "utf8");

  it("links the regenerated favicon and PWA icons from index.html, history.html, and manifest.webmanifest", () => {
    const indexHtml = readStatic("index.html");
    expect(indexHtml).toContain('href="/icon-32.png"');
    expect(indexHtml).toContain('href="/icon-192.png"');

    const historyHtml = readStatic("history.html");
    expect(historyHtml).toContain('href="/icon-32.png"');

    const manifest = JSON.parse(readStatic("manifest.webmanifest"));
    expect(manifest.icons.map((i) => [i.src, i.sizes])).toEqual([
      ["/icon-192.png", "192x192"],
      ["/icon-512.png", "512x512"],
    ]);
  });
});
