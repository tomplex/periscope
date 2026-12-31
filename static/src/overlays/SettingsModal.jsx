// Settings modal: GET /api/settings on open, PATCH /api/settings on save.
// Ported from static/settings-modal.js. The innerHTML override rows become
// JSX; overrides are held in component state (add/remove/edit) and collected
// on submit. The positive-integer validation on idle-days is preserved.
//
// CSS contract preserved: #settings-modal / .settings-modal-overlay / -card /
// -head / -error / -actions, .settings-overrides-row / -repo / -layout /
// -remove / -empty / -hint, body.settings-modal-open. Escape closes via the
// shared LIFO useEscape hook.
import { signal } from "@preact/signals";
import { useEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../chrome/Icons.jsx";
import { useEscape } from "../hooks/useEscape.js";
import { idleCloseLine, verdictWords } from "../idleClose.js";
import { getBlipTileFields, setBlipTileField, setLayout } from "../prefs.js";
import { LEAN } from "../split/panels.js";
import { track } from "../track.js";
import { FontPicker } from "./FontPicker.jsx";
import { modalRequest } from "./modalRequest.js";
import { NotifySettings } from "./NotifySettings.jsx";
import { TabColourPicker } from "./TabColourPicker.jsx";
import { TamaPicker } from "./TamaPicker.jsx";
import { VersionLine } from "./VersionLine.jsx";

const open = signal(false);

export function openSettingsModal() {
  open.value = true;
  track("overlay.open", { which: "settings" });
}
export function closeSettingsModal() {
  open.value = false;
}
const close = closeSettingsModal;

// Saves on change, like Fonts. The layout is fixed at load, so the page
// reloads, without a ?layout= that would outrank the new choice.
async function pickLayout(id) {
  if (!(await setLayout(id))) return;
  const url = new URL(location.href);
  url.searchParams.delete("layout");
  location.replace(url);
}

// What a wide lean tile shows besides the pane name. Saves on change, like
// Notifications; only the lean layout has the tiles.
const TILE_FIELDS = [
  ["directory", "Directory"],
  ["branch", "Branch"],
  ["changes", "Line changes"],
  ["pr", "PR number and CI"],
  ["linear", "Linear ticket, as a link"],
];

function TileFieldSettings() {
  const fields = getBlipTileFields();
  return (
    <fieldset>
      <legend>Wide lean tiles show</legend>
      <p class="settings-overrides-hint">The pane name always shows.</p>
      {TILE_FIELDS.map(([key, label]) => (
        <label key={key} class="tile-field-option">
          <input type="checkbox" name={`tile-${key}`} checked={fields[key]}
                 onChange={(e) => setBlipTileField(key, e.currentTarget.checked)} />
          {label}
        </label>
      ))}
    </fieldset>
  );
}

const SETTINGS_TABS = [
  ["appearance", "Appearance"],
  ["notifications", "Notifications"],
  ["workspaces", "Workspaces"],
  ["automation", "Automation"],
];

export function SettingsModal() {
  useEscape(close, open.value);
  const [tab, setTab] = useState("appearance");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [idleDays, setIdleDays] = useState(14);
  const [idleClose, setIdleClose] = useState("");  // weekdays; "" is off
  const [idleCloseRows, setIdleCloseRows] = useState(null);  // null: the setting is off
  const [layoutDefault, setLayoutDefault] = useState("sibling");
  // overrides: array of { repo, layout } so editing/removing is stable.
  const [overrides, setOverrides] = useState([]);
  const [editor, setEditor] = useState("");
  const [editorsAvailable, setEditorsAvailable] = useState([]);
  const [roots, setRoots] = useState("");   // textarea text, one root per line
  const [version, setVersion] = useState(null);
  const prevFocusRef = useRef(null);
  const cardRef = useRef(null);

  useEffect(() => {
    const btn = document.getElementById("settings-btn");
    if (btn) btn.addEventListener("click", openSettingsModal);
    return () => { if (btn) btn.removeEventListener("click", openSettingsModal); };
  }, []);

  useEffect(() => {
    if (!open.value) {
      const prev = prevFocusRef.current;
      prevFocusRef.current = null;
      if (prev && typeof prev.focus === "function" && prev.isConnected) prev.focus();
      return;
    }
    prevFocusRef.current = document.activeElement;
    setError("");
    setLoading(true);
    setVersion(null);  // a failed load must not show the last open's version
    requestAnimationFrame(() => cardRef.current?.focus());
    (async () => {
      const { data: body, error: err } = await modalRequest("load settings", "/api/settings");
      setLoading(false);
      if (err) { setError(err); return; }
      const s = body.settings || {};
      setVersion(body.version ?? null);
      setIdleDays(s.cleanup_idle_days ?? 14);
      setLayoutDefault(s.worktree_layout_default ?? "sibling");
      setOverrides(Object.entries(s.worktree_layout_overrides || {}).map(([repo, layout]) => ({ repo, layout })));
      // editors_available is derived server-side (a scan of /Applications), so
      // an app uninstalled since the setting was saved just isn't listed —
      // the stored value then shows as "(none)" rather than a dead option.
      setEditorsAvailable(body.editors_available || []);
      setEditor(s.editor ?? "");
      // Unset shows the server default (store.DEFAULT_REPO_ROOTS) so a fresh
      // install sees where periscope is looking before it saves anything.
      setRoots((s.repo_roots ?? ["~/dev"]).join("\n"));
      setIdleClose(s.idle_close_weekdays ?? "");
      setIdleCloseRows(null);
      if (s.idle_close_weekdays) {
        const { data: rows } = await modalRequest("load idle close preview", "/api/idle-close/preview");
        setIdleCloseRows(rows ?? null);
      }
    })();
  }, [open.value]);

  function editIdleClose(weekdays) {
    setIdleClose(weekdays);
    setIdleCloseRows(null);  // the preview is for the saved value
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError("");
    const idle = parseInt(idleDays, 10);
    if (!idle || idle < 1) { setError("cleanup idle days must be a positive integer"); return; }
    const overridesMap = {};
    for (const { repo, layout } of overrides) {
      if (repo && layout) overridesMap[repo] = layout;
    }
    const patch = {
      cleanup_idle_days: idle,
      idle_close_weekdays: idleClose === "" ? null : Number(idleClose),  // null turns it off
      worktree_layout_default: layoutDefault,
      worktree_layout_overrides: overridesMap,
      // null clears; the server rejects any name it can't currently detect.
      editor: editor || null,
      repo_roots: roots.split("\n").map((r) => r.trim()).filter(Boolean),
    };
    setSubmitting(true);
    const { error: err } = await modalRequest("save settings", "/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    setSubmitting(false);
    if (err) { setError(err); return; }
    close();
  }

  if (!open.value) return null;

  const isInstantTab = tab === "appearance" || tab === "notifications";

  return (
    <div
      id="settings-modal"
      class="settings-modal-overlay"
      onClick={(e) => { if (e.target.id === "settings-modal") close(); }}
    >
      <div
        class="settings-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
        tabIndex={-1}
        ref={cardRef}
      >
        <header class="settings-modal-head">
          <h2 id="settings-modal-title"><Icon name="settings" size={16} /> settings</h2>
          <VersionLine version={version} onRestart={close} />
          <button type="button" id="settings-modal-close" aria-label="Close settings" title="close" onClick={close}>×</button>
        </header>
        <div class="settings-tabs" role="tablist" aria-label="Settings categories">
          {SETTINGS_TABS.map(([id, label]) => (
            <button
              type="button"
              key={id}
              role="tab"
              aria-selected={tab === id}
              class={`settings-tab${tab === id ? " is-active" : ""}`}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <form id="settings-form" onSubmit={handleSubmit}>
          {tab === "appearance" && (
            <>
              <label>
                Layout
                <select id="settings-layout" value={LEAN ? "lean" : "classic"} onChange={(e) => pickLayout(e.currentTarget.value)}>
                  <option value="classic">classic — the header and the rail</option>
                  <option value="lean">lean — a column of pane tiles</option>
                </select>
              </label>
              <p class="settings-overrides-hint">Saves on change and reloads the page.</p>
              {LEAN && <TileFieldSettings />}
              <FontPicker />
              <TabColourPicker />
              <TamaPicker />
            </>
          )}
          {tab === "notifications" && <NotifySettings />}
          {tab === "workspaces" && (
            <>
              <label>
                Preferred editor
                <select
                  id="settings-editor"
                  value={editor}
                  disabled={loading}
                  onChange={(e) => setEditor(e.currentTarget.value)}
                >
                  <option value="">(none — hides the rail's ↗ action)</option>
                  {editorsAvailable.map((name) => (
                    <option key={name} value={name}>{name}</option>
                  ))}
                </select>
              </label>
              <label>
                Repo roots
                <textarea
                  id="settings-repo-roots"
                  rows={3}
                  spellcheck={false}
                  disabled={loading}
                  value={roots}
                  onInput={(e) => setRoots(e.currentTarget.value)}
                />
              </label>
              <p class="settings-overrides-hint">
                One directory per line. Repos one level under each are offered in ⌘K;
                a repo elsewhere can be opened once by typing its path there.
              </p>
              <label>
                Default worktree layout
                <select
                  id="settings-worktree-default"
                  value={layoutDefault}
                  disabled={loading}
                  onChange={(e) => setLayoutDefault(e.currentTarget.value)}
                >
                  <option value="sibling">sibling — ~/dev/worktrees/&lt;repo&gt;/&lt;branch&gt;</option>
                  <option value="inline">inline — &lt;repo&gt;/.worktrees/&lt;branch&gt;</option>
                </select>
              </label>
              <fieldset>
                <legend>Per-repo overrides</legend>
                <div id="settings-overrides-list">
                  {overrides.length === 0 ? (
                    <div class="settings-overrides-empty">(none yet)</div>
                          aria-label={`Worktree layout for ${o.repo}`}
                  ) : (
                    overrides.map((o, i) => (
                      <div key={o.repo} class="settings-overrides-row" data-repo={o.repo}>
                        <span class="settings-overrides-repo">{o.repo}</span>
                        <select
                          class="settings-overrides-layout"
                          value={o.layout}
                          onChange={(e) => {
                            const v = e.currentTarget.value;
                            setOverrides((prev) => prev.map((x, xi) => (xi === i ? { ...x, layout: v } : x)));
                          }}
                        >
                          <option value="sibling">sibling</option>
                          <option value="inline">inline</option>
                        </select>
                        <button
                          type="button"
                          class="settings-overrides-remove"
                          aria-label={`Remove override for ${o.repo}`}
                          title="remove override"
                          onClick={() => setOverrides((prev) => prev.filter((_, xi) => xi !== i))}
                        >×</button>
                      </div>
                    ))
                  )}
                </div>
                <p class="settings-overrides-hint">
                  Auto-detected when a repo is first opened via ⌘K. Edit or remove rows here.
                </p>
              </fieldset>
            </>
          )}
          {tab === "automation" && (
            <>
              <label>
                Cleanup idle threshold (days)
                <input
                  id="settings-cleanup-idle-days"
                  type="number"
                  min="1"
                  disabled={loading}
                  value={idleDays}
                  onInput={(e) => setIdleDays(e.currentTarget.value)}
                />
              </label>
              <div class="settings-idle-close">
                <div class="settings-idle-close-row">
                  <label for="settings-idle-close">Close idle Claude panes after</label>
                  <input
                    id="settings-idle-close"
                    type="number"
                    min="1"
                    max="30"
                    placeholder="off"
                    disabled={loading}
                    value={idleClose}
                    onInput={(e) => editIdleClose(e.currentTarget.value)}
                  />
                  <span>weekdays</span>
                  <button type="button" disabled={loading || idleClose === ""} onClick={() => editIdleClose("")}>off</button>
                </div>
                {idleCloseRows && (
                  <>
                    <p class="settings-overrides-hint">{idleCloseLine(idleCloseRows)}</p>
                    {idleCloseRows.length > 0 && (
                      <ul class="settings-idle-close-list">
                        {idleCloseRows.map((r, i) => (
                          <li key={`${r.name}-${i}`} class="settings-idle-close-item">
                            <span class="settings-idle-close-name">{r.name}</span>
                            <span class={`hist-verdict${r.verdict === "closes" ? " is-closes" : ""}`}>
                              {verdictWords(r.verdict)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                )}
              </div>
            </>
          )}
          <div id="settings-modal-error" class="settings-modal-error" role="alert" hidden={!error}>{error}</div>
          <div class="settings-modal-actions">
            {isInstantTab ? (
              <>
                <span class="settings-autosave-note">Changes on this tab save automatically.</span>
                <button type="button" id="settings-cancel" onClick={close}>done</button>
              </>
            ) : (
              <>
                <button type="button" id="settings-cancel" onClick={close}>cancel</button>
                <button type="submit" id="settings-submit" disabled={loading || submitting}>
                  {loading ? "loading…" : submitting ? "saving…" : "save"}
                </button>
              </>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
