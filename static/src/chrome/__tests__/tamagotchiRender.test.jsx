// The critter's box: its text line, its dot and its label. What the canvas shows is in critter/__tests__.
import render from "preact-render-to-string";
import { afterEach, describe, expect, it } from "vitest";
import { critterWords, hasMinis } from "../../critter/CritterScene.jsx";
import { prefsSignal } from "../../prefs.js";
import { railSelection, windows } from "../../store.js";
import { mergeParties } from "../clawdWatch.js";
import { Tamagotchi } from "../Tamagotchi.jsx";

const pane = (pid, more = {}) => ({ pid, target: `s:${pid}`, name: `pane-${pid}`, agent: "claude", state: "idle", ...more });
const asks = { state: "needs-input", waiting_for: "permission" };
const labelOf = (html) => html.match(/aria-label="([^"]*)"/)[1];
const textOf = (html) => html.replace(/(<[^>]*>)+/g, "|");

afterEach(() => {
  prefsSignal.value = { ...prefsSignal.value, ui: {} };
  critterWords.value = { text: "", time: "" };
  hasMinis.value = false;
  windows.value = [];
  railSelection.value = null;
  mergeParties.value = [];
});

describe("<Tamagotchi>", () => {
  it("says what the open session does, and names the picked critter", () => {
    prefsSignal.value = { ...prefsSignal.value, ui: { tama_critter: "scope" } };
    critterWords.value = { text: "Editing", time: "12s" };
    const html = render(<Tamagotchi />);
    expect(textOf(html)).toBe("|Editing| 12s|");
    // Without the time: a label that changes each second is read out each second.
    expect(labelOf(html)).toBe("Scope: Editing");
    expect(html).not.toContain("tama-dot");
  });

  it("says what other panes want, with a dot for the small boxes", () => {
    critterWords.value = { text: "Idle", time: "" };
    windows.value = [pane("a", asks), pane("b", asks), pane("c", { state: "done" })];
    const html = render(<Tamagotchi />);
    expect(textOf(html)).toBe("|Idle|2 others wait|");
    expect(html).toContain('<span class="tama-dot" data-duty="bell">');
    const wants = "needs you in 2 panes · pane-a has waited longest · pane-c finished · click to open pane-a";
    expect(labelOf(html)).toBe(`Clawd: Idle · 2 others wait · ${wants}`);
    expect(html).toContain(`title="Clawd: Idle · ${wants}"`);
  });

  it("leaves the open pane to the critter", () => {
    windows.value = [pane("a", asks)];
    railSelection.value = "pane:a";
    expect(render(<Tamagotchi />)).not.toContain("tama-duty");
  });

  it("widens for minis", () => {
    hasMinis.value = true;
    expect(render(<Tamagotchi />)).toContain('class="tama has-minis"');
  });
});
