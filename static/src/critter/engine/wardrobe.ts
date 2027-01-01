import { wearsEars } from './critter'
import { BLUE, dressed, edge, paint, PAPER, r } from './pixels'
import type { Everyone, Look } from './types'

/** Nobody has clothes on here. All that is left is the nightcap he puts on by himself, out of usage. */
export const NOTHING: Look = {}
export const NOBODY: Everyone = { him: NOTHING, minis: [NOTHING, NOTHING, NOTHING, NOTHING, NOTHING] }
export const isSameLook = (one: Look, other: Look): boolean => one === other

/** Clears what the last picture left on him. The ears of a critter count as a hat does. */
export const dress = (): void => {
  for (const key in dressed) delete dressed[key as keyof typeof dressed]
  paint.isLetGo = false
  wearsEars()
}
/** His nightcap, on a head whose top left is there. */
export const nightcapOn = (x: number, y: number): void => {
  r(x, y - 5, 22, 3, BLUE)
  r(x - 1, y - 8, 19, 3, BLUE)
  r(x + 1, y - 10, 12, 2, BLUE)
  r(x - 4, y - 6, 4, 7, BLUE)
  edge(x - 6, Math.round(y) + 1, 5, 5)
  r(x - 6, y + 1, 5, 5, PAPER)
  r(x - 1, y - 2, 26, 3, PAPER)
}
