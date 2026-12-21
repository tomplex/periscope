// Compact summary pill for the standing spawn defaults (agent, then Claude's
// account · model · effort, or the pinned agent's model · effort). Keeps the
// header single-row (44px) with every picker one click away in a popover.
import { useCallback, useRef, useState } from "preact/hooks";
import { accountLabel, multiAccount } from "../accounts.js";
import { usePopoverDismiss } from "../hooks/usePopoverDismiss.js";
import { launchDefault, spawnAccount, spawnAgent, spawnAgentEffort, spawnAgentModel, spawnEffort, spawnModel } from "../store.js";
import { AGENT_META } from "../util.js";
import { SpawnAccountPicker } from "./SpawnAccountPicker.jsx";
import { SpawnAgentModelPickers, SpawnAgentPicker } from "./SpawnAgentPicker.jsx";
import { SpawnEffortPicker } from "./SpawnEffortPicker.jsx";
import { SpawnModelPicker } from "./SpawnModelPicker.jsx";

export function spawnDefaultsSummary() {
  const agent = spawnAgent.value;
  if (agent) return [AGENT_META[agent]?.label ?? agent, spawnAgentModel.value, spawnAgentEffort.value].filter(Boolean).join(" · ");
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
  const agent = spawnAgent.value;
  const pinned = Boolean(
    agent
    || (multiAccount() && spawnAccount.value)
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
        title={`New pane defaults (${summary}) — click to pin the agent, account, model, or effort`}
        onClick={() => setOpen((v) => !v)}
      >
        <span class="spawn-defaults-text">{summary}</span>
        <span class="tb-dd-chev" aria-hidden="true">▾</span>
      </button>
      <div class="tb-dd-menu spawn-defaults-menu" role="dialog" aria-label="New agent defaults" hidden={!open}>
        <div class="spawn-defaults-head">New pane defaults</div>
        <div class="spawn-pins">
          <SpawnAgentPicker />
          {agent ? (
            // Mounted on open: listing the models runs the agent's CLI (~1.5 s for agy).
            open && <SpawnAgentModelPickers agent={agent} />
          ) : (
            <>
              <SpawnAccountPicker />
              <SpawnModelPicker />
              <SpawnEffortPicker />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
