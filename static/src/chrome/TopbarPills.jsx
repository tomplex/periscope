// The topbar's pills: plan usage, resources, standing spawn defaults, and the
// update/restart pill. Shared by the classic header and the lean layout's ⋯
// popover, so a new topbar item goes here once.
import { NotifyPausedPill } from "./NotifyPausedPill.jsx";
import { ResourcePill } from "./ResourcePill.jsx";
import { SpawnDefaultsPill } from "./SpawnDefaultsPill.jsx";
import { UpdatePill } from "./UpdatePill.jsx";
import { UsagePill } from "./UsagePill.jsx";

export function TopbarPills() {
  return (
    <>
      <UsagePill />
      <ResourcePill />
      <SpawnDefaultsPill />
      <NotifyPausedPill />
      <UpdatePill />
    </>
  );
}
