// Header segmented control pinning which account new Claude panes land on.
// "auto" (the default) leaves it to launch_policy — earliest weekly reset
// first; A/B pins EVERY unnamed spawn path — launcher New Tab, unified open,
// MCP spawn_claude — because the pin is honored server-side inside
// usage.choose_launch(), the choke point they all share. An explicitly chosen
// account (the launcher's per-launch picker, a tool's account arg) still wins
// over the pin.
//
// The value is a server setting (settings.spawn_account), not a client pref:
// MCP spawns never see client prefs. It rides /api/state as `spawn_account`,
// so this control writes optimistically and lets the poll confirm.
import { accountLabel, multiAccount } from "../accounts.js";
import { accounts, launchDefault, spawnAccount } from "../store.js";
import { apiCall } from "../util.js";

// Exported for a usage banner's "Spawn on {B}" (notify/actions.js), which pins
// every new spawn to B exactly as clicking B here does.
export async function pickSpawnAccount(id) {
  const prev = spawnAccount.value;
  spawnAccount.value = id; // optimistic; the poll carries the persisted value
  const res = await apiCall("spawn account", "/api/settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ spawn_account: id }),
  });
  if (!res) spawnAccount.value = prev;
  return !!res;
}

export function SpawnAccountPicker() {
  if (!multiAccount()) return null;
  const choices = [{ id: null, label: "auto" }, ...accounts.value];
  const cur = spawnAccount.value || null;
  const auto = launchDefault.value;
  return (
    <div
      class="spawn-acct"
      title={
        "which account new Claude panes launch on\n" +
        "auto — the account whose weekly reset is soonest (drain it before it resets)\n" +
        "a letter — pin every spawn (New Tab, + new, spawned workers) to one subscription"
      }
    >
      <span class="spawn-acct-label">spawn</span>
      {choices.map((c) => (
        <button
          type="button"
          key={c.id ?? "auto"}
          class={`spawn-acct-btn${cur === c.id ? " is-active" : ""}`}
          aria-pressed={cur === c.id}
          title={c.id === null ? auto?.reason : undefined}
          onClick={() => pickSpawnAccount(c.id)}
        >
          {c.id === null && cur === null && auto ? `auto → ${accountLabel(auto.account)}` : c.label}
        </button>
      ))}
    </div>
  );
}
