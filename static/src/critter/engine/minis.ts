import { art, crown, foot } from './critter'
import { CLAY, paint, r } from './pixels'

/** The legs of a mini and its little hat. It is half his size. */

/** What it is wearing, a piece at a time, each right after the part of it that goes under. */
export type Worn = {
  /** A sleeve on what shows of an arm, a pixel wide, from `x` on. */
  arm: (x: number, y: number, isRight: boolean) => void
  /** The rest of that sleeve if the arm is up: from under it down to its shoulder. */
  side: (x: number, from: number, shoulder: number, isRight: boolean) => void
  /** All that is on its body and its head, by its left side, the top of its head and its hem. */
  body: (x: number, top: number, hem: number) => void
  /** What is on its face, by the left one of its eyes, just before they go over it. */
  face: (eye: number, y: number) => void
}

/** Nobody has clothes on here, so there is never anything. */
export const worn = (): Worn | undefined => undefined
/** Its legs, from its own left edge, some of them up as it takes a step. Drawn coarsely it has two, as wide as a character, or its eyes above them would be holes. */
export const miniLegs = (x: number, stride = 0): void => {
  if (paint.isCoarse) [1, 9].forEach((q, i) => r(x + q, 45, 4, stride === i + 1 ? 1 : 3, art?.hand ?? CLAY))
  else [2, 4, 9, 11].forEach((q, i) => (art === undefined ? r(x + q, 45, 1, 3 - (stride > 0 && i % 2 === stride - 1 ? 1 : 0), CLAY) : foot(i, x + 7 + [-5, 0, 0, 4][i]!, 45, 1, 3 - (stride > 0 && i % 2 === stride - 1 ? 1 : 0), 0.5)))
}
/** The little hat of one with nothing on, in the color of its bar. Drawn coarsely it comes down over its ears, or there would be nothing left of it. */
export const ownHat = (x: number, top: number, color: string): void => {
  top -= Math.round(crown() / 2)
  r(x + 4, top - 4, 4, 2, color)
  if (paint.isCoarse) r(x, top - 2, 12, 4, color)
  else r(x + 2, top - 2, 8, 2, color)
}
