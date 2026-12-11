// The top bar's meters: plan usage, the resource pill, the spawn pins and the
// update pill. The classic header and the lean layout's ⋯ popover both show
// them, so a new meter goes here once.
import { ResourcePill } from "./ResourcePill.jsx";
import { SpawnAccountPicker } from "./SpawnAccountPicker.jsx";
import { SpawnEffortPicker } from "./SpawnEffortPicker.jsx";
import { SpawnModelPicker } from "./SpawnModelPicker.jsx";
import { UpdatePill } from "./UpdatePill.jsx";
import { UsagePill } from "./UsagePill.jsx";

export function Meters() {
  return (
    <>
      <UsagePill />
      <ResourcePill />
      {/* The spawn pins stack as one block to the right of the usage
          meters and the resource pill: account, model, effort, labels
          aligned so the chips read as a 3-row table. */}
      <div class="spawn-pins">
        <SpawnAccountPicker />
        <SpawnModelPicker />
        <SpawnEffortPicker />
      </div>
      <UpdatePill />
    </>
  );
}
