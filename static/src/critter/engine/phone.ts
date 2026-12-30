import { DOWN } from './cells'
import { ease, GRAY, half, HEIGHT, LINE, paint, PALE, put, r } from './pixels'
import { thought } from './thoughts'

/**
 * A message that the person sent from somewhere else, such as their phone: one comes up beside him and buzzes, and what is
 * on it hops out, over his head, and is his thought. It is on his left, where nothing else ever stands. It has no say in when
 * he thinks or works, and is cut short if something else comes up. When it plays is in `motion.ts`. All in tenths of a second.
 */

const [WIDE, TALL] = [12, 23] as const
const SCREEN = '#2d4a63'
/** Where it stands, from its left side, and its top. */
const [LEFT_AT, TOP] = [-9, HEIGHT - TALL] as const
const [IS_UP, STILLS, HOPS_OUT, SINKS] = [3.5, 6.5, 7.5, 13] as const
/** When it is his thought, and when the phone is gone as well. */
export const LANDS = 14
export const PHONE_LASTS = 18

const mix = (a: number, b: number, p: number): number => a + (b - a) * p
/** Up with a touch too much, and settled. */
const popUp = (p: number): number => (p <= 0 ? 0 : p >= 1 ? 1 : 1 + 2.4 * (p - 1) ** 3 + 1.4 * (p - 1) ** 2)
/** Where he looks meanwhile: over at it, and then after what hops out of it. Drawn coarsely there is no room to look any further up. */
export const looksAt = (t: number): { ex: number; ey: number } => ({ ex: Math.round(mix(-3, 1, ease(t, HOPS_OUT, LANDS))), ey: Math.max(paint.isCoarse ? -1 : -3, -Math.round(3 * ease(t, HOPS_OUT - 1, HOPS_OUT + 2))) })
/** All of it `t` after it began. `gone` is how far it has been put away for something else, from 0 to 1. */
export const phone = (t: number, gone: number): void => {
  const { drop } = paint
  const isBuzzing = t >= IS_UP && t < STILLS
  const down = Math.max(TALL * (1 - popUp(t / IS_UP)) + TALL * ease(t, SINKS, PHONE_LASTS), 0) + HEIGHT * gone
  if (paint.isCoarse) {
    // Three whole characters each way, which it also moves by, as two colors is all that one has.
    paint.drop += DOWN * Math.round(down / DOWN)
    r(LEFT_AT + 1, 24, 12, 24, GRAY)
    r(LEFT_AT + 3, 28, 8, 16, SCREEN)
  } else {
    // Its frame with round corners, its screen, and on that where one speaks and a line to swipe.
    const x = LEFT_AT + (isBuzzing ? (Math.floor(t * 1.5) % 2 === 0 ? -0.5 : 0.5) : 0)
    paint.drop += down
    put(x + 1, TOP, WIDE - 2, TALL, GRAY)
    put(x, TOP + 1, WIDE, TALL - 2, GRAY)
    put(x + 1.5, TOP + 2, WIDE - 3, TALL - 4, SCREEN)
    ;[TOP + 3, TOP + TALL - 4].forEach(y => put(x + 4.5, y, 3, 1, GRAY))
    if (isBuzzing) [3, 15].forEach(dy => r(LEFT_AT + WIDE + 2 + Math.floor((t * 1.5) % 2), TOP + dy, 1, 4, LINE))
  }
  if (t >= 5 && t < LANDS) {
    // From a small one on its screen to the one over his head. The two dots under that come up as it gets there.
    const p = ease(t, HOPS_OUT, LANDS)
    const grows = popUp((t - 5) / 2)
    const [w, h] = [mix(8 * grows, 24, p), mix(6 * grows, 10, p)]
    const [cx, cy] = [mix(LEFT_AT + WIDE / 2, 18, p), mix(TOP + 11, 13, p) - 9 * Math.sin(p * Math.PI)]
    const [left, top, corner] = [half(cx - w / 2), half(Math.max(0.5, cy - h / 2)), Math.round(mix(1, 2, p))]
    if (p > 0) paint.drop = drop + HEIGHT * gone
    put(left, top + 1, half(w), half(h) - 2, PALE)
    put(left + corner, top, half(w) - corner * 2, half(h), PALE)
    if (p > 0.8) thought(0, 28, 0, 2 * (p - 0.8))
  }
  paint.drop = drop
}
