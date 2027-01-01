// Header pin of the agent an unnamed open starts: the ⌘K omnibox and the
// launcher preselect it, and POST /api/open or MCP `open` without an agent
// starts it (open_ops.open_target). null = Claude.
//
// While another agent is pinned, its model and effort rows sit above Claude's.
// They list what its CLI lists (`agy models`, `codex debug models`) and pin
// settings.spawn_agent_model / spawn_agent_effort; changing the agent clears
// both, because another CLI refuses those ids. Claude's rows stay: their pins
// keep applying to every Claude spawn (MCP spawn_claude, review prepare, resume).
import { useEffect } from "preact/hooks";
import { CLI_AGENTS, cliAgents, loadCliModels, modelEfforts, nextEffort } from "../overlays/LauncherModal.jsx";
import { installedAgents, spawnAgent, spawnAgentEffort, spawnAgentModel } from "../store.js";
import { apiCall, offeredAgents } from "../util.js";

const PIN_SIGNALS = { spawn_agent: spawnAgent, spawn_agent_model: spawnAgentModel, spawn_agent_effort: spawnAgentEffort };

// Optimistic, like the other spawn pins; the poll carries the persisted values.
async function pin(patch) {
  const prev = Object.fromEntries(Object.keys(patch).map((k) => [k, PIN_SIGNALS[k].value]));
  for (const [k, v] of Object.entries(patch)) PIN_SIGNALS[k].value = v;
  const res = await apiCall("spawn agent", "/api/settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!res) for (const [k, v] of Object.entries(prev)) PIN_SIGNALS[k].value = v;
}

function Row({ cls, label, title, options, value, onPick }) {
  return (
    <div class={`spawn-acct ${cls}`} title={title}>
      <span class="spawn-acct-label">{label}</span>
      {options.map((o) => (
        <button
          type="button"
          key={o.id}
          class={`spawn-acct-btn${value === o.id ? " is-active" : ""}`}
          aria-pressed={value === o.id}
          title={o.title}
          onClick={() => onPick(o.id)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

// The pinned agent while a pane can run it, else null (Claude): the server
// starts Claude for a pin whose program is gone (open_ops.open_target).
export function pinnedAgent() {
  const agent = spawnAgent.value;
  return offeredAgents(installedAgents.value).some(([id]) => id === agent) ? agent : null;
}

export function SpawnAgentPicker() {
  const offered = offeredAgents(installedAgents.value);
  if (offered.length < 2) return null;
  const cur = pinnedAgent() || "claude";
  return (
    <Row
      cls="spawn-agent"
      label="agent"
      title={
        "which agent new panes start (⌘K, New Tab, MCP open)\n" +
        "MCP spawn_claude, review prepare and resume always start Claude"
      }
      options={offered.map(([id, meta]) => ({ id, label: meta.label.toLowerCase() }))}
      value={cur}
      onPick={(id) => {
        if (id !== cur) pin({ spawn_agent: id === "claude" ? null : id, spawn_agent_model: null, spawn_agent_effort: null });
      }}
    />
  );
}

// The model and effort rows of a pinned non-Claude `agent`.
export function SpawnAgentModelPickers({ agent }) {
  useEffect(() => { loadCliModels(agent); }, [agent]);
  const { cli } = CLI_AGENTS[agent];
  const models = cliAgents[agent].models.value;
  if (models == null) return <div class="spawn-acct-note">loading {cli} models…</div>;
  if (!models.length) return <div class="spawn-acct-note">{cli} lists no models: new panes use its own settings</div>;
  const model = spawnAgentModel.value || "default";
  const effort = spawnAgentEffort.value || "default";
  const levels = modelEfforts(models, model);
  const asPin = (id) => (id === "default" ? null : id);
  return (
    <>
      <Row
        cls="spawn-agent-model"
        label="model"
        title={`which model new ${cli} panes start on\ndefault — ${cli}'s own setting`}
        options={[{ id: "default", label: "default" }, ...models.map((m) => ({ id: m.id, label: m.label, title: m.id }))]}
        value={model}
        onPick={(id) => pin({ spawn_agent_model: asPin(id), spawn_agent_effort: asPin(nextEffort(models, id, effort)) })}
      />
      {levels.length > 0 && (
        <Row
          cls="spawn-agent-effort"
          label="effort"
          title={`the effort new ${cli} panes start at\ndefault — ${cli}'s own setting`}
          options={["default", ...levels].map((id) => ({ id, label: id }))}
          value={effort}
          onPick={(id) => pin({ spawn_agent_effort: asPin(id) })}
        />
      )}
    </>
  );
}
