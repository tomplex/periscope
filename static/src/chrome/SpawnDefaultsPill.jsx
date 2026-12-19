// Compact summary pill for the standing spawn defaults (account · model ·
// effort). Replaces the 3-row always-visible button matrix in the topbar so the
// header stays single-row (44px) while keeping all three pickers one click away
// in a shared popover.
import { useCallback, useRef, useState } from "preact/hooks";
import { accountLabel, multiAccount } from "../accounts.js";
import { usePopoverDismiss } from "../hooks/usePopoverDismiss.js";
import { launchDefault, spawnAccount, spawnEffort, spawnModel } from "../store.js";
import { SpawnAccountPicker } from "./SpawnAccountPicker.jsx";
import { SpawnEffortPicker } from "./SpawnEffortPicker.jsx";
import { SpawnModelPicker } from "./SpawnModelPicker.jsx";

export function spawnDefaultsSummary() {
  const auto = launchDefault.value;
  const parts = [];
  if (multiAccount()) {
    const acct = spawnAccount.value || null;
    parts.push(acct ? accountLabel(acct) : auto?.account ? `auto (${accountLabel(auto.account)})` : "auto");
  }
  const model = spawnModel.value || "auto";
  parts.push(model === "auto" ? (auto?.model ?? "auto") : model);
  const effort = spawnEffort.value || "default";
  if (effort !== "default") parts.push(effort);
  return parts.join(" · ");
}

export function SpawnDefaultsPill() {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const close = useCallback(() => setOpen(false), []);
  usePopoverDismiss(ref, open, close);
  const summary = spawnDefaultsSummary();
  const pinned = Boolean(
    (multiAccount() && spawnAccount.value)
    || (spawnModel.value && spawnModel.value !== "auto")
    || (spawnEffort.value && spawnEffort.value !== "default"),
  );

  return (
    <div class="pill-dd spawn-defaults-dd" ref={ref}>
      <button
        type="button"
        class={`res-pill spawn-defaults-pill${pinned ? " is-pinned" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={open ? "true" : "false"}
        aria-label={`New agent defaults: ${summary}`}
        title={`New Claude pane defaults (${summary}) — click to pin account, model, or effort`}
        onClick={() => setOpen((v) => !v)}
      >
        <span class="spawn-defaults-text">{summary}</span>
        <span class="tb-dd-chev" aria-hidden="true">▾</span>
      </button>
      <div class="tb-dd-menu spawn-defaults-menu" role="dialog" aria-label="New agent defaults" hidden={!open}>
        <div class="spawn-defaults-head">New Claude defaults</div>
        <div class="spawn-pins">
          <SpawnAccountPicker />
          <SpawnModelPicker />
          <SpawnEffortPicker />
        </div>
      </div>
    </div>
  );
}
