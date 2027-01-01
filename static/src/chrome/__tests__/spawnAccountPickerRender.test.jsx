// Render-path smoke test for <SpawnAccountPicker> — same rationale as
// updatePillRender.test.jsx: catches wiring errors (signal not read, active
// class on the wrong chip) that a build alone can't. Click → PATCH behavior
// is browser-verified.

import render from "preact-render-to-string";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { accounts, launchDefault, spawnAccount } from "../../store.js";
import { SpawnAccountPicker } from "../SpawnAccountPicker.jsx";

beforeEach(() => {
  accounts.value = [{ id: "default", label: "A" }, { id: "b", label: "B" }];
});

afterEach(() => {
  accounts.value = [];
  spawnAccount.value = null;
  launchDefault.value = null;
});

function activeLabel(html) {
  const m = html.match(/class="spawn-acct-btn is-active"[^>]*>([^<]+)</);
  return m && m[1];
}

describe("<SpawnAccountPicker>", () => {
  it("marks auto active when no pin is set and shows the account auto resolves to", () => {
    spawnAccount.value = null;
    launchDefault.value = { account: "b", model: "fable", reason: "b · week resets Wed 22:59 · fable" };
    expect(activeLabel(render(<SpawnAccountPicker />))).toBe("auto → B");
  });

  it("reads plain auto before the first poll", () => {
    expect(activeLabel(render(<SpawnAccountPicker />))).toBe("auto");
  });

  it("marks the pinned account's letter active", () => {
    spawnAccount.value = "b";
    const html = render(<SpawnAccountPicker />);
    expect(activeLabel(html)).toBe("B");
    // Exactly one chip is active.
    expect(html.match(/is-active/g)).toHaveLength(1);
  });

  it("renders nothing with a single registered account", () => {
    accounts.value = [{ id: "default", label: "A" }];
    expect(render(<SpawnAccountPicker />)).toBe("");
  });

  it("renders one chip per account plus auto", () => {
    const html = render(<SpawnAccountPicker />);
    expect(html.match(/spawn-acct-btn/g).length).toBe(3); // auto, A, B
  });
});
