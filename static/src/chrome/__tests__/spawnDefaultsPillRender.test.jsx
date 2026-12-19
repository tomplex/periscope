import render from "preact-render-to-string";
import { afterEach, describe, expect, it } from "vitest";
import { accounts, launchDefault, spawnAccount, spawnEffort, spawnModel } from "../../store.js";
import { SpawnDefaultsPill, spawnDefaultsSummary } from "../SpawnDefaultsPill.jsx";

afterEach(() => {
  accounts.value = [];
  launchDefault.value = null;
  spawnAccount.value = null;
  spawnModel.value = null;
  spawnEffort.value = null;
});

describe("<SpawnDefaultsPill>", () => {
  it("summarizes auto account and model when multi-account is active", () => {
    accounts.value = [{ id: "default", label: "A" }, { id: "b", label: "B" }];
    launchDefault.value = { account: "default", model: "opus 1m", reason: "soonest reset" };
    expect(spawnDefaultsSummary()).toBe("auto (A) · opus 1m");
    const html = render(<SpawnDefaultsPill />);
    expect(html).toContain("auto (A) · opus 1m");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("is-pinned");
  });

  it("highlights as pinned when account, model, or effort is explicitly pinned", () => {
    accounts.value = [{ id: "default", label: "A" }, { id: "b", label: "B" }];
    spawnAccount.value = "b";
    spawnModel.value = "sonnet";
    spawnEffort.value = "high";
    expect(spawnDefaultsSummary()).toBe("B · sonnet · high");
    const html = render(<SpawnDefaultsPill />);
    expect(html).toContain("is-pinned");
    expect(html).toContain("B · sonnet · high");
  });
});
