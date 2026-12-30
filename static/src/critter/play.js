// Plays a critter: lets its time go by, a frame at a time, and gives the rectangles to draw.
import { greet, isGreeting, step, typing } from "./engine/clicks";
import { betweenOf, dropOf, FRAMES_PER_TICK, idleOf, isMoving, isSwarming, isTypingAway, move, stillOf, stillTimeOf, tick, timeOf } from "./engine/motion";
import { STILL_PAGE } from "./engine/nap";
import { deliver } from "./engine/post";
import { frame, JUMP } from "./engine/scenes";
import { TINY_HOPS } from "./engine/tiny";
import { STILL_RED, stillPage } from "./engine/trying";

// All that the original leaves out until someone ticks it.
export const CHOSEN = { "spent/bar": true, "trial/pile": true, "trial/page": true, "trial/mishap": true, "trial/lock": true, "trial/plan": true };

// One frame of `live`, the `n`th. Says whether there can be something new to draw:
// between ticks, only while someone moves.
export function playFrame(live, n, { room, isStill, now }) {
  const isTick = n % FRAMES_PER_TICK === 0;
  live.now = now;
  if (isTick) tick(live, !isStill, room);
  deliver(live, room, isStill);
  move(live, room, isStill);
  step(live, isStill);
  return isTick || isMoving(live) || isGreeting(live) || isTypingAway(live) || isSwarming(live);
}

// [x, y, width, height, colour] of all there is to see, back to front.
// `isStill` gives the one picture that says the most of it, for reduced motion.
export function partsOf(live, { room, isStill }) {
  greet(live, isStill);
  if (!isStill) {
    return frame(live.scene, timeOf(live), live.computer, live.shown, { helpers: typing(live), room, most: live.most, swarm: live.swarm, tiny: live.tiny }, dropOf(live), idleOf(live), live.lids.shut > 0, betweenOf(live));
  }
  const rest = (one, leaving) => ({ ...one, age: 60, isBlinking: false, ...(one.leaving !== undefined && { leaving }) });
  const { shown } = live;
  const page = shown && { ...shown, t: shown.act === "zeds" ? STILL_PAGE : stillPage(shown.act), ...(shown.red !== undefined && { red: STILL_RED }) };
  const helpers = live.helpers.map((one) => rest(one, one.cut === undefined ? JUMP : 3));
  const tiny = live.tiny.map((one) => rest(one, TINY_HOPS));
  return frame(live.scene, stillTimeOf(live), live.computer, page, { helpers, room, most: live.most, swarm: live.swarm, tiny }, dropOf(live), undefined, false, stillOf(live));
}
