// The critter in the rail, the header or the lean column. It acts out what the open session does
// (critter/), and the line under it says that in words, with what other panes want beside it
// (clawdDuty.js). A click opens the pane that wants something, or pets the critter when none does;
// a double click always pets it.
import { computed, useComputed, useSignal } from "@preact/signals";
import { useEffect, useRef, useState } from "preact/hooks";
import { CritterScene, critterWords, hasMinis, petCritter } from "../critter/CritterScene.jsx";
import { dutyWords } from "../critter/words.js";
import { getTamaCritter } from "../prefs.js";
import { selectedPid } from "../split/alertFeed.js";
import {
  alerts, dismissedAlertIds, dismissedNeedsPids, dismissedReadyPids, railSelection, updateInfo, windows,
} from "../store.js";
import { clickHandlers } from "./clawdClick.js";
import { dutyItems } from "./clawdDuty.js";
import { mergeParties, startClawdWatch } from "./clawdWatch.js";
import { critterById } from "./critters.js";

// The picked critter, as its own signal: prefsSignal is one blob of every ui pref.
const pickedCritter = computed(() => critterById(getTamaCritter()));

export function Tamagotchi() {
  // The waits in the tooltip and a merge's ten minutes move on without a poll.
  const minute = useSignal(0);
  useEffect(() => {
    const i = setInterval(() => { minute.value += 1; }, 60_000);
    return () => clearInterval(i);
  }, []);
  useEffect(() => { startClawdWatch(); }, []);

  // As a string: every poll replaces `windows`, mostly with nothing new for this.
  const dutyKey = useComputed(() => {
    minute.value;
    return JSON.stringify(dutyItems({
      windows: windows.value || [], alerts: alerts.value || [],
      dismissedAlertIds: dismissedAlertIds.value, dismissedNeedsPids: dismissedNeedsPids.value,
      dismissedReadyPids: dismissedReadyPids.value, selectedPid: selectedPid(railSelection.value),
      parties: mergeParties.value, update: updateInfo.value, nowSec: Date.now() / 1000,
    }));
  });
  const items = JSON.parse(dutyKey.value);
  const top = items[0] || null;

  // Clicks read the current item through a ref, so the handlers and their pending double-click
  // timer live as long as the widget.
  const topRef = useRef(top);
  topRef.current = top;
  const [click] = useState(() => clickHandlers({ target: () => topRef.current?.target, pet: petCritter }));
  useEffect(() => () => click.dispose(), []);

  const critter = pickedCritter.value;
  const { text, time } = critterWords.value;
  const isNarrow = typeof matchMedia === "function" && matchMedia("(max-width: 1100px)").matches;
  const duty = top && dutyWords(top, isNarrow);
  // Without the time, which would change the tooltip every second.
  const act = critter.name + (text && `: ${text}`);
  const wants = [...items.map((i) => i.phrase), ...(top ? [`click to ${top.target.says}`] : [])];
  return (
    // The name has the words that show, so that somebody who controls the page by voice can say them.
    <button type="button" class={`tama${hasMinis.value ? " has-minis" : ""}`}
            title={[act, ...wants].join(" · ")} aria-label={[act, ...(duty ? [duty] : []), ...wants].join(" · ")}
            onClick={click.onClick} onDblClick={click.onDblClick}>
      <CritterScene critter={critter.id} />
      <span class="tama-line">
        <span class="tama-act">{text}{time && <span class="tama-time"> {time}</span>}</span>
        {top && <span class="tama-duty" data-duty={top.kind}>{duty}</span>}
      </span>
      {top && <span class="tama-dot" data-duty={top.kind} />}
    </button>
  );
}
