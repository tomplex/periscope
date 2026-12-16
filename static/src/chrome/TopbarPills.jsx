// The topbar's pills: plan usage, resources, the spawn pins and the update.
// The classic header and the lean layout's ⋯ popover both show them, so a new
// topbar item goes here once.
import { ResourcePill } from "./ResourcePill.jsx";
import { SpawnAccountPicker } from "./SpawnAccountPicker.jsx";
import { SpawnEffortPicker } from "./SpawnEffortPicker.jsx";
import { SpawnModelPicker } from "./SpawnModelPicker.jsx";
import { UpdatePill } from "./UpdatePill.jsx";
import { UsagePill } from "./UsagePill.jsx";

export function TopbarPills() {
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
