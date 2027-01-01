// The topbar's pills: resources, standing spawn defaults, and the
// update/restart pill. Shared by the classic header and the lean layout's ⋯
// popover, so a new topbar item goes here once.
import { NotifyPausedPill } from "./NotifyPausedPill.jsx";
import { ResourcePill } from "./ResourcePill.jsx";
import { SpawnDefaultsPill } from "./SpawnDefaultsPill.jsx";
import { UpdatePill } from "./UpdatePill.jsx";

export function TopbarPills() {
  return (
    <>
      <ResourcePill />
      <SpawnDefaultsPill />
      <NotifyPausedPill />
      <UpdatePill />
    </>
  );
}
