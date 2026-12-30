import { body, dressed, ease, eyes, GRAY, GREEN, HAND, INK, legs, LINE, MINT, paint, PALE, PAPER, r, RED, stub, within } from './pixels'
import type { Look } from './pixels'
import { pickPlace } from './repertoire'
import type { Chosen, Kind, Turn } from './repertoire'
import { dress } from './wardrobe'

/**
 * How he turns up when a session has just been started, or switched on again: a new one each time, short, and from behind
 * the message box or right where he stands. Drawn 30 times a second, and each ends with him just standing there.
 */

/** Up and down again, once. */
const arc = (t: number, from: number, to: number): number => (t <= from || t >= to ? 0 : Math.sin(((t - from) / (to - from)) * Math.PI))
const along = (t: number, from: number, to: number): number => Math.min(1, Math.max(0, (t - from) / (to - from)))
const tallest = (): number => dressed.hat?.tall ?? 0
/** Far enough down for nothing of him to show, whatever he has on his head. */
const hidden = (): number => 20 + tallest()

type How = { down?: number; squash?: number; arms?: number; wave?: number; look?: Look; ex?: number; ey?: number }
const him = ({ down = 0, squash = 0, arms = 0, wave = 0, look = 'open', ex = 0, ey = 0 }: How = {}): void => {
  paint.drop += down
  legs(12, 44)
  stub(8, 36 - arms + squash)
  stub(35, 36 - arms - wave + squash, true)
  body(12, 28 + squash, 16 - squash)
  eyes(16 + ex, 32 + squash + ey, look, 14)
  paint.drop -= down
}
/** Up from behind the message box, a little too far, and settled. */
const popsUp = (t: number): How => ({ down: hidden() * (1 - ease(t, 0, 7)) - 4 * arc(t, 5, 13), squash: 3 * arc(t, 12, 18) })

/** How far down he is while only his eyes are over the edge. */
const PEEKING = 11
const climbsUp = (t: number): void => {
  // Hands over the edge, a look about, and then he heaves himself up.
  const grip = 3 * ease(t, 0, 4) * (1 - along(t, 33, 36))
  if (t >= 9) {
    const hop = 3 * arc(t, 34, 43)
    const down = t < 32 ? hidden() - (hidden() - PEEKING) * ease(t, 9, 14) : PEEKING * (1 - ease(t, 32, 39)) - hop
    const squash = 3 * arc(t, 42, 49) + 1.5 * arc(t, 28, 33)
    const [ex, look] = [t >= 16 && t < 22 ? -3 : t >= 24 && t < 30 ? 3 : 0, t >= 22 && t < 24 ? 'shut' : 'open'] as const
    if (t > 33) him({ down, squash, arms: hop, ex, look })
    else {
      paint.drop += down
      body(12, 28 + squash, 16 - squash)
      eyes(16 + ex, 32 + squash, look, 14)
      paint.drop -= down
    }
  }
  if (grip > 0) [6, 37].forEach(x => r(x, 48 - grip, 5, 3, HAND))
}

const dropsIn = (t: number): void => {
  him({ down: t < 9 ? -50 * (1 - along(t, 0, 9) ** 2) : -5 * arc(t, 14, 22), squash: 6 * arc(t, 8, 15) + 2.5 * arc(t, 21, 27), arms: t < 9 ? 5 : 0, look: t >= 9 && t < 15 ? 'shut' : 'open' })
  // A little dust to either side of where he lands.
  const late = t - 9
  if (late < 0 || late > 7) return
  for (const side of [-1, 1]) {
    r(24 + side * (17 + late * 1.3) - 1, 46 - late * 0.35, late < 3 ? 2 : 1, late < 3 ? 2 : 1, LINE)
    r(24 + side * (14 + late * 0.7) - 1, 44 - late * 0.7, 1, 1, LINE)
  }
}

const switchesOn = (t: number): void => {
  // As an old screen does: a dot, a line, and then the whole picture.
  if (t < 8) {
    const wide = 2 + 30 * ease(t, 2, 7)
    return r(24 - wide / 2, 36, wide, 1, PAPER)
  }
  const open = ease(t, 8, 14)
  const [top, low] = [36 - (8 + tallest()) * open, 37 + 11 * open]
  within(-12, top, 84, low, () => him({ look: t < 21 || (t >= 25 && t < 27) ? 'shut' : 'open' }))
  if (open < 1) [top, low - 1].forEach(y => r(8, y, 32, 1, PAPER))
}

const comesInALift = (t: number): void => {
  const up = ease(t, 0, 12) * (1 - ease(t, 44, 56))
  const [low, open] = [44 * (1 - up), ease(t, 18, 27)]
  const lift = (draw: () => void): void => {
    paint.drop += low
    draw()
    paint.drop -= low
  }
  lift(() => {
    r(2, 4, 44, 44, GRAY)
    r(5, 9, 38, 39, INK)
    // Drawn coarsely the light takes up all of the frame there, or it couldn't be seen.
    r(20, paint.isCoarse ? 4 : 5, 8, paint.isCoarse ? 5 : 2, t < 13 ? RED : GREEN)
  })
  const door = Math.round(19 * (1 - open))
  // Nothing of him shows past the doors before they are open.
  if (door === 0) him({ look: t >= 29 && t < 31 ? 'shut' : 'open', arms: 4 * arc(t, 32, 42) })
  else within(5 + door, -20, 43 - door, 60, () => him())
  if (door > 0) {
    lift(() => {
      r(5, 9, door, 39, PALE)
      r(43 - door, 9, door, 39, PALE)
      if (door > 2) [4 + door, 43 - door].forEach(x => r(x, 9, 1, 39, LINE))
    })
  }
}

const popsUpAndWaves = (t: number): void => {
  const up = ease(t, 13, 17) * (1 - ease(t, 34, 38))
  him({ ...popsUp(t), wave: up * (9 + 1.5 * Math.sin((t - 15) * 0.9)), look: up > 0.5 ? 'happy' : 'open' })
}

const springsUp = (t: number): void => {
  // Drawn coarsely the last few bounces would only be a flicker, so he is done as he next passes the middle.
  const x = paint.isCoarse && t >= 33.75 ? 0 : (hidden() + 1) * Math.exp(-t / 12) * Math.cos((Math.PI * t) / 7.5)
  const up = x < 0 ? Math.min(11, -x) : 0
  if (up > 1) for (let y = 0; y < up + 1; y += 2) r(19 + ((y / 2) % 2) * 2, 47 - y, 8, 1, y % 4 === 0 ? GRAY : LINE)
  him({ down: t <= 7 && x > 0 ? x : -up, squash: t > 7 && x > 0 ? Math.min(6, x) : 0, arms: Math.min(6, up * 0.8), look: up > 5 ? 'happy' : 'open' })
}

const sprouts = (t: number): void => {
  const down = hidden() * (1 - ease(t, 22, 31)) - 3 * arc(t, 28, 38)
  const squash = 2.5 * arc(t, 37, 43)
  const small = 1 - ease(t, 47, 53)
  // A sprout, which turns out to be growing on his head.
  const above = (from: number): number => dressed.hat?.over(from, from + 2) ?? 0
  // It keeps clear of a periscope, which is taller than its stem.
  const x = above(14) - above(11) > 7 ? 17 : 23
  const foot = t > 21 ? Math.min(48, 28 + squash - above(x - 12) + down) : 48
  const tall = 7 * ease(t, 0, 7) * small
  // Behind him it goes on down to where Clawd's head is, through antennas and when he is squashed.
  if (tall >= 1 && t > 21) r(x, foot, 2, above(x - 12), GREEN)
  if (t > 21) him({ down, squash, ey: t > 38 && t < 47 ? -2 : 0, look: t > 45 && t < 48 ? 'shut' : 'open' })
  if (tall < 1) return
  const sway = t > 12 && t < 23 ? Math.round(Math.sin(t * 0.9) * 1.2) : 0
  r(x, foot - tall, 2, tall, GREEN)
  const wide = Math.round(5 * ease(t, 6, 12) * small)
  if (wide < 1) return
  r(x - wide + sway, foot - tall - 1, wide, 2, MINT)
  r(x + 2 + sway, foot - tall - 2, wide, 2, GREEN)
  if (wide > 3 && !paint.isCoarse) {
    r(x - 1 - wide + sway, foot - tall - 2, 2, 2, MINT)
    r(x + 1 + wide + sway, foot - tall - 3, 2, 2, GREEN)
  }
}

/** From the feet up, and with his hat last. */
const SLABS = [[44, 48], [40, 44], [36, 40], [32, 36], [-20, 32]] as const
const buildsUp = (t: number): void => {
  if (t >= 27) return him({ squash: 2 * arc(t, 31, 37), look: t < 31 ? 'shut' : 'open' })
  SLABS.forEach(([top, low], i) => {
    const near = along(t, i * 5, i * 5 + 4)
    if (near === 0) return
    const off = Math.round(-8 * (1 - near * near))
    paint.drop += off
    within(-12, top, 84, low, () => him({ look: 'shut' }))
    paint.drop -= off
  })
}

const BOX = { side: '#c49a66', lid: '#a5784a', print: '#8f6a41' }
const isDelivered = (t: number): void => {
  const up = 18 * ease(t, 0, 7) * (1 - ease(t, 42, 51))
  const rim = 48 - up
  // Whatever of him is still in the parcel stays out of sight, his arms as well.
  if (t >= 22) {
    const down = Math.round(hidden() * (1 - ease(t, 22, 29)) - 9 * ease(t, 26, 30) * (1 - ease(t, 42, 50)))
    const how = { down, squash: 2 * arc(t, 29, 35) + 2 * arc(t, 49, 55), look: t < 40 ? 'happy' : 'open' } as const
    if (up === 0) him(how)
    else {
      within(-12, -40, 84, Math.round(rim) - down, () => him(how))
      // An arm that is cut off at the rim is not a raised one, whose sleeve would go on down to his shoulder.
      dress()
    }
  }
  if (up === 0) return
  const shake = t > 9 && t < 20 ? Math.round(Math.sin(t * 1.7) * 1.4) : 0
  if (t >= 21) [3, 38].forEach(x => r(x, rim - 1, 7, 2, BOX.lid))
  else r(9 + shake, rim - 1, 30, 1, BOX.lid)
  r(10 + shake, rim, 28, up, BOX.side)
  r(10 + shake, rim, 28, 2, BOX.lid)
  r(22 + shake, rim, 4, 7, PAPER)
  r(14 + shake, rim + 11, 5, 1, BOX.print)
  r(14 + shake, rim + 13, 3, 1, BOX.print)
}

/** `lasts` and `still` are in frames. The longer ones have a small `share`: together they come once in six times. */
export type Arrival = Turn & { lasts: number; draw: (t: number) => void }
const LONG = 0.4
export const ARRIVE: Kind<Arrival> = {
  id: 'arrive',
  title: 'Turning up',
  when: 'When a session starts, or is switched on again',
  mayBeNone: true,
  without: 'He is simply there.',
  turns: [
    { id: 'climb', name: 'Climbs up', lasts: 51, draw: climbsUp },
    { id: 'drop', name: 'Drops in', lasts: 29, still: 11, draw: dropsIn },
    { id: 'switch', name: 'Switches on', lasts: 30, still: 11, draw: switchesOn },
    { id: 'lift', name: 'Comes up in a lift', lasts: 58, still: 24, share: LONG, draw: comesInALift },
    { id: 'wave', name: 'Pops up and waves', lasts: 40, still: 23, draw: popsUpAndWaves },
    { id: 'spring', name: 'Springs up', lasts: 44, still: 8, draw: springsUp },
    { id: 'sprout', name: 'Sprouts', lasts: 55, still: 34, share: LONG, draw: sprouts },
    { id: 'build', name: 'Builds up', lasts: 39, still: 17, draw: buildsUp },
    { id: 'parcel', name: 'Is delivered', lasts: 57, still: 32, share: LONG, draw: isDelivered },
  ],
}
export const ARRIVALS = ARRIVE.turns
/**
 * Another one than the last time, by its place in the list, or `undefined` if he is simply to be there. `last` is an id, or its
 * place if an older version kept it.
 */
export const nextArrival = (last: unknown, chosen: Chosen = {}): number | undefined =>
  pickPlace(ARRIVE, chosen, typeof last === 'number' ? ARRIVALS[last]?.id : String(last))
export const arrive = (which: number, t: number): void => ARRIVALS[which]?.draw(t)
