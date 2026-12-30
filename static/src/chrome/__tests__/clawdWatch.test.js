// The merge watch (clawdWatch.js): a PR seen going open → merged is one party, and one you have
// seen stays for the critter that plays it.
import { expect, it } from "vitest";
import { windows } from "../../store.js";
import { mergeParties, seeParty, startClawdWatch } from "../clawdWatch.js";

it("throws one party for a merge, and marks it once you have seen it", () => {
  const pane = (pr_state) => ({ pid: "a", target: "s:1", pr: 9, pr_state });
  windows.value = [pane("open")];
  startClawdWatch();
  expect(mergeParties.value).toEqual([]);
  windows.value = [pane("merged")];
  windows.value = [pane("merged")]; // the next poll: same party
  expect(mergeParties.value).toMatchObject([{ key: "a#9", pid: "a", pr: 9 }]);
  seeParty("a#9");
  windows.value = [pane("merged")];
  expect(mergeParties.value).toMatchObject([{ key: "a#9", isSeen: true }]);
});
