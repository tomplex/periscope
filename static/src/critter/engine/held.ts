import { dressed, LEFT, paint, put } from './pixels'
import type { Part } from './pixels'

/**
 * What he has in his hand, and what becomes of it when he lets go: it tips over, falls and lies there on its side. For picking it up again
 * all of that goes backwards. Whatever is on him, such as glasses, a bird or a pencil behind his ear, stays where it is.
 */

/** How long it takes to fall, in tenths of a second. */
export const FALLS = 4.5
/** From there on it is down, and only hops a little. */
const LANDS = 0.62
/** How far it has tipped over by then, and how high it hops. */
const [TIPS, HOPS] = [1.25, 2] as const
const FLOOR = 48
/** Where the end that was in his hand comes to lie as he stands on his feet. */
export const BESIDE_HIM = 6

export type Point = readonly [x: number, y: number]
/**
 * `pieces` of it around the middle of its lower end, `u` of the way from his hand to the floor. It falls to the left, away from
 * him, and its lower end comes to lie at `at`, or so much further to the right that all of it can be seen.
 */
export const tipping = (pieces: readonly Part[], u: number, [x, y]: Point, at: number): void => {
  const tall = Math.max(0, ...pieces.map(([, top]) => -top))
  const under = Math.min(0, ...pieces.map(([left]) => left))
  const end = Math.max(at, tall - LEFT)
  if (u >= LANDS) {
    const hop = HOPS * Math.sin(((u - LANDS) / (1 - LANDS)) * Math.PI)
    // A quarter turn: what was its top is at the left now, and what was at the left of it below.
    return pieces.forEach(([left, top, w, h, color]) => put(end + top, FLOOR - Math.round(hop) + under - left - w, h, w, color))
  }
  const p = u / LANDS
  const [across, down] = [x + (end - x) * p, y + (FLOOR - y) * p ** 2]
  // Drawn coarsely there is nothing between standing and lying.
  const [sin, cos] = paint.isCoarse ? [0, 1] : [Math.sin(TIPS * p), Math.cos(TIPS * p)]
  const rows = pieces.flatMap(([left, top, w, h, color]) =>
    Array.from({ length: h }, (_, i): Part => [Math.round(across + left + (top + i) * sin), Math.round(down + (top + i + 1) * cos) - 1, w, 1, color]),
  )
  // Tipped that far, the top of a long one would be out of sight for a moment.
  const hidden = Math.max(0, -LEFT - Math.min(...rows.map(([left]) => left)))
  rows.forEach(([left, top, w, h, color]) => put(left + hidden, top, w, h, color))
}
/**
 * Draws him without what he holds, and that on its way to the floor, `u` of it, or there. `from` is his hand, if that isn't at the end
 * of his arm, and `isBehind` has it fall behind him.
 */
export const lettingGo = (u: number, at: number, draw: () => void, from?: Point, isBehind = false): void => {
  const falls = dressed.falls
  if (u <= 0 || falls === undefined) return draw()
  const fall = (): void => falls(Math.min(1, u), at, from)
  if (isBehind) fall()
  // For the rest of this picture: whatever is put on him later, such as a nightcap, may have him drawn with all that is in front of him again.
  paint.isLetGo = true
  draw()
  if (!isBehind) fall()
}
/** The end of his left arm as he stands on his feet, for something that goes behind him and is drawn before he is. */
export const HIS_HAND: Point = [10, 36]
