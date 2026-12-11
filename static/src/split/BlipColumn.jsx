// The lean layout's navigator (/?layout=lean): a 52px column with every pane
// as a blip, grouped by track, and what wants you on top. Hovering a blip names
// it. The full rail slides out over the terminal (⌘B or the cursor), and the
// header's controls live in the ⋯ popover at the foot, beside Clawd.
import { effect } from "@preact/signals";
import { useEffect, useRef, useState } from "preact/hooks";
import { PanelIcon } from "../chrome/PanelToggles.jsx";
import { ResourcePill } from "../chrome/ResourcePill.jsx";
import { SpawnAccountPicker } from "../chrome/SpawnAccountPicker.jsx";
import { SpawnEffortPicker } from "../chrome/SpawnEffortPicker.jsx";
import { SpawnModelPicker } from "../chrome/SpawnModelPicker.jsx";
import { Tamagotchi } from "../chrome/Tamagotchi.jsx";
import { UpdatePill } from "../chrome/UpdatePill.jsx";
import { UsagePill } from "../chrome/UsagePill.jsx";
import { usePopoverDismiss } from "../hooks/usePopoverDismiss.js";
import { useEscape } from "../hooks/useEscape.js";
import * as prefs from "../prefs.js";
import { unresolvedTotal } from "../review/walkthrough.js";
import { projects, railSelection, reviews, tracks, windows, workspaces } from "../store.js";
import { paneLabel } from "../util.js";
import { nextEntries, openNextEntry, selectPane, selectReviewsQueue, waitingSince } from "./alertFeed.js";
import { paneBlip } from "./attention.js";
import { closeLeanRail, railHidden, sideHidden, togglePanel } from "./panels.js";
import { mergeLiveAndPrefs, stripTracks } from "./railTree.js";
import { blipState } from "./SonarStrip.jsx";

function Group({ label, isTrack, children }) {
  return (
    <div class="blip-col-group">
      <span class={`blip-col-label${isTrack ? " is-track" : ""}`} title={label}>{label}</span>
      <span class="blip-col-blips">{children}</span>
    </div>
  );
}

export function BlipColumn() {
  const live = windows.value;
  const selected = railSelection.value;
  const waiting = waitingSince.value;
  const nowS = Math.floor(Date.now() / 1000);
  const { trackOrder, tabsByTrack } = mergeLiveAndPrefs(live, projects.value, workspaces.value, {
    trackOrder: prefs.getTrackOrder(),
    tabsByTrack: prefs.getTabsByTrack(),
  }, tracks.value);
  const rows = stripTracks(trackOrder, tabsByTrack, live, tracks.value);
  const next = nextEntries.value.filter((e) => e.w);
  const railOpen = !railHidden.value;
  const sideOpen = !sideHidden.value;

  // The hovered or focused blip's pane, beside the column.
  const [fly, setFly] = useState(null);
  const blipProps = (w, state) => {
    const show = (e) => setFly({ w, state, top: e.currentTarget.getBoundingClientRect().top });
    return {
      "aria-label": `${paneLabel(w)}: ${state}`,
      onPointerEnter: show, onFocus: show, onPointerLeave: () => setFly(null), onBlur: () => setFly(null),
    };
  };

  // The slid-out rail closes on a pick, a click outside it, or Escape.
  useEffect(() => effect(() => { void railSelection.value; closeLeanRail(); }), []);
  useEscape(closeLeanRail, railOpen);
  useEffect(() => {
    if (!railOpen) return;
    const away = (e) => { if (!e.target.closest("#rail, .blip-col-home")) closeLeanRail(); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [railOpen]);

  // Always mounted, hidden when closed: Settings, Cleanup and Commands find
  // their buttons by id when they mount (Overlays.jsx).
  const [more, setMore] = useState(false);
  const moreRef = useRef(null);
  usePopoverDismiss(moreRef, more, () => setMore(false));
  const unresolved = unresolvedTotal(reviews.value);

  return (
    <nav class="blip-col" aria-label="Panes">
      <button type="button" class="blip-col-home" aria-pressed={railOpen}
              title={`${railOpen ? "Hide" : "Show"} every pane (⌘B)`} onClick={() => togglePanel("rail")}>
        <i class="brand-cursor"></i>
      </button>
      <div class="blip-col-groups">
        {next.length > 0 && (
          <Group label="next">
            {next.map((e) => (
              <button type="button" key={e.key} class={`blip blip-${e.kind}`}
                      onClick={() => openNextEntry(e)} {...blipProps(e.w, e.message || e.kind)}></button>
            ))}
          </Group>
        )}
        {rows.map((t) => (
          <Group key={t.id} label={t.label} isTrack>
            {t.panes.map((w) => {
              const blip = paneBlip(w, nowS, waiting.has(w.pid));
              const isSel = selected === `pane:${w.pid}`;
              return (
                <button type="button" key={w.pid} class={`blip blip-${blip}${isSel ? " is-selected" : ""}`}
                        aria-current={isSel ? "true" : undefined}
                        onClick={() => selectPane(w)} {...blipProps(w, blipState(w, blip))}></button>
              );
            })}
          </Group>
        ))}
      </div>
      <div class="blip-col-foot">
        <button type="button" class="blip-col-btn" aria-pressed={sideOpen}
                title={`${sideOpen ? "Hide" : "Show"} the context column (⌥⌘B)`} onClick={() => togglePanel("side")}>
          <PanelIcon side="right" shown={sideOpen} />
        </button>
        <div class="blip-col-more" ref={moreRef}>
          <button type="button" class="blip-col-btn" aria-expanded={more} aria-haspopup="dialog"
                  title="Usage, new sessions, settings" onClick={() => setMore((v) => !v)}>⋯</button>
          <div class="blip-col-pop" hidden={!more}>
            <div class="topbar">
              <UsagePill />
              <ResourcePill />
              <div class="spawn-pins">
                <SpawnAccountPicker />
                <SpawnModelPicker />
                <SpawnEffortPicker />
              </div>
              <UpdatePill />
            </div>
            <div class="blip-col-actions" onClick={() => setMore(false)}>
              <button type="button" class="tb-dd-item" onClick={() => window.__periscopeOpenOmnibox?.()}>
                + new <span class="ps-kbd">⌘K</span>
              </button>
              <button type="button" class="tb-dd-item" onClick={selectReviewsQueue}>
                ◉ reviews{unresolved ? <span class="rail-review-badge">{unresolved}</span> : null}
              </button>
              <a class="tb-dd-item" href="/history">🔍 history <span class="ps-kbd">⌘/</span></a>
              <button type="button" id="cleanup-btn" class="tb-dd-item">🧹 cleanup</button>
              <button type="button" id="settings-btn" class="tb-dd-item">🛠 settings</button>
              <button type="button" id="open-commands" class="tb-dd-item">⚙ commands</button>
            </div>
          </div>
        </div>
        <Tamagotchi />
      </div>
      {fly && (
        <div class="blip-fly" style={{ top: `${fly.top - 6}px` }} role="tooltip">
          <div class="blip-fly-name">{paneLabel(fly.w)}</div>
          <div class="blip-fly-state">{fly.state}</div>
          {(fly.w.status_rail || fly.w.status_line) && <div class="blip-fly-said">{fly.w.status_rail || fly.w.status_line}</div>}
        </div>
      )}
    </nav>
  );
}
