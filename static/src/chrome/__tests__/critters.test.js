import { afterEach, describe, expect, it } from "vitest";
import art from "../../critter/engine/critters.json";
import { getTamaCritter, prefsSignal } from "../../prefs.js";
import { CRITTERS, critterById } from "../critters.js";

afterEach(() => { prefsSignal.value = { ...prefsSignal.value, ui: {} }; });

describe("CRITTERS", () => {
  it("is Clawd, whom the engine draws, and every critter that has art", () => {
    expect(CRITTERS.map((c) => c.id).sort()).toEqual(["clawd", ...Object.keys(art)].sort());
  });
});

describe("the picked critter", () => {
  it("is found by its id", () => {
    expect(critterById("octocat").name).toBe("Octocat");
  });

  it("is Clawd for an unset, unknown or retired id", () => {
    for (const id of [undefined, "dragon", "moss", "jelly", "ember", "volt", "nox"]) {
      prefsSignal.value = { ...prefsSignal.value, ui: { tama_critter: id } };
      expect(getTamaCritter(), id).toBe("clawd");
    }
  });
});
