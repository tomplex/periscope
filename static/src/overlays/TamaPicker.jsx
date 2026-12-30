// Settings → Tamagotchi: which critter plays the open session (chrome/critters.js).
// Saves on change, like a toggle — the modal's Save and Cancel are for its other
// fields, and Cancel doesn't undo a pick.
import { CRITTERS } from "../chrome/critters.js";
import { stillParts } from "../critter/draw.js";
import { getTamaCritter, setTamaCritter } from "../prefs.js";

function Preview({ critter }) {
  return (
    <svg class="critter-preview" viewBox="18 12 36 36" width="40" height="40" shape-rendering="crispEdges" aria-hidden="true">
      {stillParts(critter.id, "stands").map(([x, y, w, h, fill], i) => <rect key={i} x={x} y={y} width={w} height={h} fill={fill} />)}
    </svg>
  );
}

export function TamaPicker() {
  const current = getTamaCritter();
  const sorted = [...CRITTERS].sort((a, b) => a.name.localeCompare(b.name));
  return (
    <fieldset class="tama-picker">
      <legend>Tamagotchi</legend>
      <div class="tama-picker-options">
        {sorted.map((c) => (
          <label key={c.id} class="settings-tile tama-picker-option">
            <input type="radio" name="tama-critter" value={c.id} checked={c.id === current}
                   onChange={() => setTamaCritter(c.id)} />
            <Preview critter={c} />
            <span>{c.name}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
