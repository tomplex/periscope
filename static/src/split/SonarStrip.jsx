// The sonar strip at the top of the rail: one line per track, one blip per
// pane, so every pane's state is on screen however long the tree below gets.
// The blip's shape says the state as well as its colour (attention.paneBlip),
// so it still reads for colour-blind eyes. Clicking a blip opens its pane;
// clicking a track's name shows only that track in the tree.
import { useEffect, useRef } from "preact/hooks";
import { blipReason } from "../notify/copy.js";
import { paneLabel, relTime } from "../util.js";
import { useFrozenRows } from "./layoutFreeze.js";

const LEGEND = ["asks", "broken", "done", "working", "idle", "unknown", "shell"];

// A blip's words, for its label and the blip column's flyout: the pane's
// reason, and how long ago a finished or idle pane last finished. `doneAt`
// is a Next entry's time, which for a notify(done) event is the event's.
export function blipWords(w, blip, doneAt = w.completed_at) {
  const reason = blipReason(w, blip);
  if (reason === "done") return `done ${relTime(doneAt)} ago`;
  if (reason === "idle" && w.completed_at) return `idle ${relTime(w.completed_at)}`;
  return reason;
}

// `rows`: sonarRows(), [{ id, label, panes: [w] }] in the tree's order. `blipOf(w)` is
// the rail's one paneBlip call, so a blip and its row's stripe always agree.
export function SonarStrip({ rows, blipOf, selectedKey, scope, onScope, onSelect }) {
  // Its lines hold still while you aim at the rail, as Next's cards do: a line
  // appearing above the queue would move every card under the pointer.
  const { rows: shown } = useFrozenRows(rows, (t) => t.id);
  // The tree scrolls under the strip, so a control that Shift+Tab focuses
  // would scroll to the rail's top edge, behind it. The rail keeps the strip's
  // height as its scroll padding (#rail's --sonar-h).
  const strip = useRef(null);
  useEffect(() => {
    const el = strip.current;
    const rail = el.parentElement;
    const sized = new ResizeObserver(() => rail.style.setProperty("--sonar-h", `${el.offsetHeight}px`));
    sized.observe(el);
    return () => {
      sized.disconnect();
      rail.style.removeProperty("--sonar-h");
    };
  }, []);
  return (
    <div class="sonar" role="group" aria-label="every pane, by track" ref={strip}>
      {shown.map(({ id, label, panes }) => {
        const scoped = scope === id;
        return (
          <div class="sonar-row" key={id}>
            <button
              class={`sonar-track${scoped ? " is-active" : ""}`}
              aria-pressed={scoped}
              title={scoped ? "show every track below" : `show only ${label} below`}
              onClick={() => onScope(scoped ? "all" : id)}
            >{label}</button>
            <span class="sonar-blips">
              {panes.map((w) => {
                const k = `pane:${w.pid}`;
                const blip = blipOf(w);
                const said = `${paneLabel(w)}: ${blipWords(w, blip)}`;
                return (
                  <button
                    key={k}
                    class={`blip blip-${blip}${k === selectedKey ? " is-selected" : ""}`}
                    aria-label={said}
                    aria-current={k === selectedKey ? "true" : undefined}
                    title={said}
                    onClick={() => onSelect(k)}
                  ></button>
                );
              })}
            </span>
            <span class="sonar-count">{panes.length}</span>
          </div>
        );
      })}
      <div class="sonar-legend" aria-hidden="true">
        {LEGEND.map((blip) => (
          <span key={blip}><span class={`blip blip-${blip}`}></span>{blip}</span>
        ))}
      </div>
    </div>
  );
}
