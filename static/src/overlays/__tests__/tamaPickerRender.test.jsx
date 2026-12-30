// The Settings picker must show the saved critter as the checked radio, or a
// reopened modal lies about what's in the rail.

import render from "preact-render-to-string";
import { afterEach, describe, expect, it } from "vitest";
import { prefsSignal } from "../../prefs.js";
import { TamaPicker } from "../TamaPicker.jsx";

const withUI = (ui) => { prefsSignal.value = { ...prefsSignal.value, loaded: true, ui }; };
const checked = (html) => [...html.matchAll(/<input[^>]*value="(\w+)"[^>]*checked/g)].map((m) => m[1]);

describe("<TamaPicker>", () => {
  afterEach(() => withUI({}));

  it("offers the seven critters as real radios, each with a preview and its name", () => {
    const html = render(<TamaPicker />);
    expect(html.match(/<input type="radio" name="tama-critter"/g)).toHaveLength(7);
    expect(html.match(/class="critter-preview"/g)).toHaveLength(7);
    for (const name of ["Agy", "Clawd", "Codex", "Faradaysie", "Nox", "Octocat", "Scope"]) expect(html).toContain(`<span>${name}</span>`);
  });

  it("lists the radios sorted alphabetically by name", () => {
    const values = [...render(<TamaPicker />).matchAll(/<input type="radio" name="tama-critter"[^>]*value="(\w+)"/g)].map((m) => m[1]);
    expect(values).toEqual(["agy", "clawd", "codex", "faradaysie", "nox", "octocat", "scope"]);
  });

  it("checks Clawd when nothing is picked", () => {
    withUI({});
    expect(checked(render(<TamaPicker />))).toEqual(["clawd"]);
  });

  it("checks the saved critter", () => {
    withUI({ tama_critter: "nox" });
    expect(checked(render(<TamaPicker />))).toEqual(["nox"]);
  });
});
