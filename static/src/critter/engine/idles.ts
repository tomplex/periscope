import { art, crown, foot, outOf, turnedEyes } from './critter'
import { BESIDE_HIM, FALLS, lettingGo } from './held'
import { BLUE, body, CLAY, dressed, ease, edge, eyes, GOLD, GRAY, GREEN, HAND, hand, INK, legs, LINE, paint, PALE, PAPER, pick, put, r, RED, stub, times, within } from './pixels'
import type { Look } from './pixels'
import type { Kind, Turn } from './repertoire'

/**
 * Small ways to pass the time. Each is a few quiet seconds, close to him and no taller than his thoughts, and starts and
 * ends with him just standing there. When something comes up, `paint.into` falls from 1 to 0 and he puts it away.
 */
export type Pastime = Turn & {
  lasts: number
  /** `free` is how many pixels there are to his left for him to wander into: where the minis would be, while none is there. */
  draw: (t: number, free: number) => void
  /** Where one that wanders off has him then, in pixels off his own place. */
  at?: (t: number, free: number) => number
}
/** How far to the left he is still in his own place, and can be back in it in a moment. */
export const OWN = 20

const PINK = '#ee8fb4'

/** Up over the first moments of a pastime, back down over its last. */
export const during = (t: number, from: number, to: number, soft = 4): number => ease(t, from, from + soft) - ease(t, to - soft, to)
const wave = (t: number, period: number): number => Math.sin((t / period) * Math.PI * 2)
export const isIn = (t: number, from: number, to: number): boolean => t >= from && t < to

type Pose = {
  look?: Look | 'none'
  /** Where he is looking, in pixels off straight ahead. */
  ex?: number
  ey?: number
  /** How high each arm is raised. */
  left?: number
  right?: number
  /** How much he gives, or, below zero, stretches. */
  squash?: number
  /** How far his body leans off his feet, and how far all of him has moved. */
  lean?: number
  dx?: number
  /** How far each foot is off the ground. */
  feet?: readonly [number, number, number, number]
  /** How far each foot has slid along from under him, and what he has on it. */
  slid?: readonly [number, number, number, number]
  shoe?: (x: number, up: number) => void
  /** How flat on his face he lies, from 0 to 1, with his feet out behind him to the right. */
  flat?: number
  /** How far his mouth is open, and where the top of it is, if nothing is in its way there. */
  mouth?: readonly [size: number, y: number]
}
export const him = ({ look = 'open', ex = 0, ey = 0, left = 0, right = 0, squash = 0, lean = 0, dx = 0, feet = [0, 0, 0, 0], slid = [0, 0, 0, 0], shoe, flat = 0, mouth }: Pose = {}): void => {
  const { into } = paint
  const at = (dx + lean) * into
  const give = Math.round(squash * into)
  ;([2, 6, 16, 20] as const).forEach((q, i) => {
    const x = 12 + dx * into + q + Math.round((slid[i] ?? 0) * into)
    const up = Math.round((feet[i] ?? 0) * into)
    if (art === undefined) r(x, 43, 2, 5 - up, CLAY)
    else foot(i, x, 43, 2, 5 - up)
    shoe?.(x, up)
  })
  const lies = flat * into
  /** Somewhere on him as he stands, on its way to where it is as he lies there. */
  const to = (stands: number, down: number): number => stands + (down - stands) * lies
  const top = Math.round(to(28 + give, 40))
  if (lies > 0.5) [41, 45].forEach(y => r(36 + at, y, (lies - 0.5) * 12, 2, art?.hand ?? CLAY))
  stub(8 + at, to(36 - left * into + give, 44))
  // This one is under him then.
  stub(to(35, 29) + at, to(36 - right * into + give, 44), true)
  body(12 + at, top, Math.round(to(44, 48)) - top)
  // It is under whatever is on his face.
  if (mouth !== undefined && dressed.isCovered !== true) {
    const [size, y] = mouth
    r(24 - size / 2, dressed.mouth === undefined ? y : 28 + give + dressed.mouth - size, size, size, INK)
  }
  if (look !== 'none') eyes(16 + at + ex * into, top + 4 - Math.round(2 * lies) + ey * into, into < 0.5 ? 'open' : look, 14)
}
/** Something he has with him, which goes down behind the message box as he puts it away, or off over the top. */
const thing = (draw: () => void, away = 24): void => {
  const { drop } = paint
  paint.drop += away * (1 - paint.into)
  draw()
  paint.drop = drop
}
export const mug = (x: number, y: number, t: number): void => {
  times(2, i => {
    const u = (t + i * 8) % 16
    // No steam before there is a mug to see.
    if (u < 13 && y < 44) r(x + 1 + i * 2, y - 2 - u / 4, 1, 1, LINE)
  })
  const [left, top] = [Math.round(x), Math.round(y)]
  edge(left, top, 5, 5)
  edge(left + 5, top + 1, 1, 3)
  r(x, y, 5, 5, PAPER)
  r(x, y + 2, 5, 1, RED)
  r(x + 5, y + 1, 1, 3, PAPER)
}
/** Only its head, as it comes and goes. */
const note = (x: number, y: number, isWhole: boolean): void => {
  r(x, y + 4, 3, 2, LINE)
  if (!isWhole) return
  r(x + 2, y, 1, 5, LINE)
  r(x + 3, y, 2, 1, LINE)
}

/** What shows of his face once it has gone `paint.turned` pixels round to one side. His own left side is at `x`, and his left eye would be at `left`. */
export const turnedFace = (x: number, left: number, y: number, gap: number): void => {
  const { turned } = paint
  if (art !== undefined) return turnedEyes(left, y, gap)
  within(x, 0, x + 24, 48, () => dressed.face?.(left + turned, y, gap))
  const [from, to] = dressed.view ?? [0, 24]
  ;[left, left + gap].forEach(eye => {
    const at = eye + turned
    if (at >= x + Math.max(1, from) && at <= x - 2 + Math.min(23, to)) r(at, y, 2, 4, INK)
  })
}
/** Him with his front gone `slide` pixels round to one side: past 12 he has his back to us. */
export const turning = (slide: number, pose: Pose = {}): void => {
  const dx = Math.round((pose.dx ?? 0) * paint.into)
  const high = 32 + Math.round((pose.squash ?? 0) * paint.into)
  paint.turned = Math.round(slide)
  him({ ...pose, look: 'none' })
  turnedFace(12 + dx, 16 + dx, high, 14)
  paint.turned = 0
}
/** A step every other tenth of a second, for his feet as he walks. */
const walking = (t: number, isWalking: boolean): readonly [number, number, number, number] => {
  const up = (side: number): number => (isWalking && Math.floor(t / 2) % 2 === side ? 2 : 0)

  return [up(0), up(1), up(0), up(1)]
}

// ---- The moonwalk ----

/** When he has his shoes and his glove on and sets off, and when he is back. */
const [SETS_OFF, IS_BACK] = [12, 85] as const
/** How much of each crossing he glides. For the rest of it he spins round to face the other way. */
const GLIDES = 0.78
/** Once there and back if there is somewhere to go, and otherwise a few times on the spot. */
const crossings = (free: number): number => (free > 0 ? 2 : 6)
/** Which crossing he is on, and how far into it. */
const crossing = (t: number, free: number): readonly [n: number, p: number] => {
  const all = (Math.max(0, Math.min(IS_BACK - SETS_OFF, t - SETS_OFF)) / (IS_BACK - SETS_OFF)) * crossings(free)
  const n = Math.min(crossings(free) - 1, Math.floor(all))

  return [n, all - n]
}
const moonwalkAt = (t: number, free: number): number => {
  const [n, p] = crossing(t, free)
  const gone = ease(p, 0, GLIDES)

  return -(free > 0 ? Math.min(140, 12 + free) : 7) * (n % 2 === 0 ? gone : 1 - gone)
}
const twinkle = (x: number, y: number, isBig: boolean): void => {
  r(x, y, 1, 1, PAPER)
  if (!isBig) return
  r(x - 2, y, 2, 1, GOLD)
  r(x + 1, y, 2, 1, GOLD)
  r(x, y - 2, 1, 2, GOLD)
  r(x, y + 1, 1, 2, GOLD)
}
/** Black, but light enough to show on black, or his hat comes apart where its band is. */
const [FELT, BAND] = ['#4a4a52', '#34343c']
/** A fedora on a head whose top left is there, pinched at the front, its brim a little over his forehead. */
const fedora = (x: number, y: number): void => {
  r(x + 5, y - 7, 6, 1, FELT)
  r(x + 13, y - 7, 6, 1, FELT)
  r(x + 4, y - 6, 16, 5, FELT)
  r(x + 11, y - 6, 2, 1, BAND)
  r(x + 4, y - 3, 16, 2, BAND)
  r(x - 2, y - 1, 28, 2, FELT)
  put(x - 2, y - 1, 6, 0.5, GRAY)
  put(x + 20, y - 1, 6, 0.5, GRAY)
}
const moonwalk = (t: number, free: number): void => {
  const dx = moonwalkAt(t, free)
  const [n, p] = crossing(t, free)
  const isOff = isIn(t, SETS_OFF, IS_BACK)
  const isGliding = isOff && p < GLIDES
  // He faces away from where he is going, which is the whole trick.
  const faces = n % 2 === 0 ? 1 : -1
  const has = during(t, 2, 108, 5) * paint.into
  // One foot lies flat and slides back under him, while the other is up on its toe.
  const steps = Math.abs(dx) / (free > 0 ? 9 : 3)
  const slides = Math.floor(steps) % 2
  const by = steps % 1 < 0.5 ? 1 : -1
  const foot = (side: number): number => (isGliding ? faces * (side === slides ? by : -by) : 0)
  const onToe = (side: number): number => (isGliding && side !== slides ? 1 : 0)
  // At the end he is up on all his toes, with his glove in the air.
  const pose = during(t, IS_BACK, 110, 6)
  const right = 9 * pose
  const squash = -2 * pose
  const lean = isGliding ? faces * during(p, 0, GLIDES, 0.12) : 0
  const it: Pose = {
    dx,
    lean,
    right,
    squash,
    ex: isGliding ? 3 * faces : 0,
    ey: isIn(t, 3, 11) ? 3 : 0,
    look: pose > 0.35 ? 'happy' : 'open',
    feet: pose > 0.6 ? [1, 1, 1, 1] : [onToe(0), onToe(1), onToe(0), onToe(1)],
    slid: [foot(0), foot(1), foot(0), foot(1)],
    shoe: (x, up) => {
      const high = Math.round(3 * has)
      if (high === 0) return
      const toe = faces > 0 ? x : x - 1
      // White socks, or nobody would look at his feet.
      if (high === 3) r(x, 45 - up, 2, 1, PAPER)
      // So shiny that they show on black as well.
      r(x, 48 - Math.min(2, high) - up, 2, 2, GRAY)
      r(toe, 47, 3, 1, INK)
      if (high === 3) r(faces > 0 ? x + 2 : x - 1, 46, 1, 1, PALE)
    },
  }
  // His hat drops onto his head, and is off over the top again at the end, unless he has something on there already. Called
  // away, he lets it slip down behind him, or it goes back up if it had only just come.
  // It is big, so it goes at an even pace, or it would jump.
  const high = 30 * Math.max(0, 1 - (t - 1) / 10, (t - 96) / 10)
  const gone = Math.acos(2 * paint.into - 1) / Math.PI
  const isBehind = gone > 0 && high <= 10
  const wear = (): void => {
    if ((dressed.hat !== undefined && art === undefined) || high >= 30) return
    fedora(12 + Math.round((dx + lean) * paint.into), 28 - crown() + Math.round(squash * paint.into - high + (isBehind ? high + 9 : high - 30) * gone))
  }
  if (isBehind) wear()
  // Round once at each end if he has gone anywhere, and only a glance the other way if not.
  const spin = isOff && free > 0 && p >= GLIDES ? (p - GLIDES) / (1 - GLIDES) : 0
  if (spin > 0) turning((spin < 0.5 ? spin * 48 : (spin - 1) * 48) * faces * paint.into, it)
  else him(it)
  if (!isBehind) wear()

  // One glove only. It goes on from his fingertips.
  const wide = Math.round(4 * has)
  if (wide === 0) return
  const { into } = paint
  const x = 41 - wide + Math.round((dx + lean) * into)
  const y = 36 - Math.round(right * into) + Math.round(squash * into)
  edge(x, y - 1, wide, 5)
  r(x, y - 1, wide, 5, PAPER)
  if (wide < 4) return
  const glint = Math.floor(t / 2)
  r(x + pick([0, 2, 1, 3], glint), y + pick([0, 2, 3, 1], glint), 1, 1, BLUE)
  r(x + pick([3, 1, 2, 0], glint), y + pick([2, 0, 1, 3], glint), 1, 1, GOLD)
  if (into === 1 && (isIn(t, 8, 11) || isIn(t, 92, 96))) twinkle(x + 3, y - 3, isIn(t, 9, 10) || isIn(t, 93, 95))
}

// ---- The trip ----

/** When he trips, hits the floor, and starts to get up, and when he sets off home. */
const [TRIPS, LANDS, GETS_UP, GOES_HOME] = [23, 32, 43, 80] as const
/** With nowhere to go he only takes a step or two, and manages it all the same. */
const tripsFrom = (free: number): number => (free > 0 ? 2 : 15)
const tripAt = (t: number, free: number): number => {
  const from = tripsFrom(free)
  const far = free > 0 ? Math.min(70, 1 + free) : 4
  // Further than he meant to.
  const lurch = (free > 0 ? 8 : 5) * (1 - (1 - Math.max(0, Math.min(1, (t - TRIPS) / 7))) ** 2)
  const walked = 1 - (1 - Math.min(1, Math.max(0, t - from) / (TRIPS - from))) ** 1.2

  return -(far * walked + lurch) * (1 - ease(t, GOES_HOME, 107))
}
/** How flat on the floor he is, from 0 to 1: down faster and faster, a small bounce, and slowly up again. */
const flatAt = (t: number): number => {
  const fall = Math.max(0, Math.min(1, (t - LANDS + 4) / 4)) ** 2
  const bounce = isIn(t, LANDS, LANDS + 3) ? 0.2 * Math.sin(((t - LANDS) / 3) * Math.PI) : 0

  return (fall - bounce) * (1 - ease(t, GETS_UP, GETS_UP + 7))
}
const trip = (t: number, free: number): void => {
  const dx = tripAt(t, free)
  const isStumbling = isIn(t, TRIPS, LANDS - 2)
  const over = ease(t, TRIPS - 1, TRIPS + 3) - ease(t, LANDS - 3, LANDS)
  const flail = isStumbling ? 3 * wave(t, 2.5) * over : 0
  // It never happened. He looks to see whether anyone saw, has a word with the floor, and whistles all the way home.
  const ex = isIn(t, 1, TRIPS) ? -3 : isIn(t, 54, 60) ? -3 : isIn(t, 61, 67) ? 3 : isIn(t, 69, 75) ? 3 : isIn(t, GOES_HOME - 1, 107) ? 3 : 0
  // The notes come up behind him, or they would go over the ribbon of a headband.
  if (t >= GOES_HOME) {
    ;[80, 91].forEach((from, i) => {
      const u = t - from
      if (u > 0 && u < 14 && paint.into > 0.5) note(41 + dx * paint.into + i * 2 + wave(u, 9), 29 - u * 0.7, u > 1.5 && u < 12.5 && paint.into === 1)
    })
  }
  const gone = Math.min((t - LANDS + 2) / FALLS, 1 - ease(t, GETS_UP + 2, GETS_UP + 7))
  lettingGo(gone * paint.into, 10 + dx * paint.into, () => him({
    dx,
    ex,
    ey: isStumbling ? 2 : isIn(t, 69, 75) ? 3 : isIn(t, 81, 105) ? -1 : 0,
    // He lies there for a moment before he opens his eyes.
    look: isIn(t, LANDS - 1, GETS_UP - 4) || isIn(t, 60, 61) || isIn(t, 67, 69) ? 'shut' : isIn(t, 75, 79) ? 'happy' : 'open',
    lean: -3 * over,
    squash: 4 * over - 2 * during(t, 49, 55, 2),
    left: 9 * over + flail,
    right: 9 * over - flail,
    slid: [0, 0, 0, isStumbling ? -1 : 0],
    feet: isStumbling ? [0, 0, 3 - (Math.floor(t) % 2) * 2, 3] : walking(t, isIn(t, tripsFrom(free), TRIPS) || isIn(t, 81, 106)),
    flat: flatAt(t),
  }))
  // Dust flies up on either side of him.
  if (isIn(t, LANDS, LANDS + 6) && paint.into === 1) {
    const u = (t - LANDS) / 6
    const size = u > 0.6 ? 1 : 2
    ;([[-1, 5, 3], [-1, 9, 7], [1, 5, 4], [1, 9, 8]] as const).forEach(([side, out, up]) => r(24 + dx + side * (19 + out * u * 0.4) - (side < 0 ? size : 0), 45 - up * Math.sin(u * 2.4), size, size, LINE))
  }
}

/** To teach him another, add it here. `lasts` and `still` are in tenths of a second. */
export const IDLES: readonly Pastime[] = [
  { id: 'around', name: 'Looks around', lasts: 36, still: 8, draw: t => him({ ex: isIn(t, 3, 13) ? -3 : isIn(t, 17, 30) ? 3 : 0, look: isIn(t, 14, 16) ? 'shut' : 'open' }) },
  { id: 'box', name: 'Looks at the message box', lasts: 30, draw: t => him({ ey: 3 * during(t, 2, 26), look: isIn(t, 13, 15) ? 'shut' : 'open' }) },
  {
    id: 'yawn',
    name: 'Yawns',
    lasts: 34,
    draw: t => {
      const open = during(t, 4, 26, 7)
      him({ look: open > 0.25 ? 'shut' : 'open', squash: -1.6 * open, left: 2 * open, right: 2 * open, mouth: [Math.round(open * paint.into * 5), 37 - open * 1.5] })
    },
  },
  {
    id: 'stretch',
    name: 'Stretches',
    lasts: 36,
    draw: t => {
      const up = during(t, 3, 30, 8)
      him({ look: up > 0.4 ? 'shut' : 'open', squash: -2.6 * up, left: 9 * up, right: 9 * up, lean: isIn(t, 13, 21) ? wave(t - 13, 8) : 0 })
    },
  },
  { id: 'tap', name: 'Taps his foot', lasts: 40, still: 18, draw: t => him({ feet: [0, 0, 0, isIn(t, 4, 36) && Math.floor(t / 2) % 2 === 1 ? 2 : 0], ex: isIn(t, 12, 28) ? 2 : 0 }) },
  { id: 'sway', name: 'Sways', lasts: 48, still: 18, draw: t => him({ lean: 2 * wave(t, 24), look: isIn(t, 6, 42) ? 'shut' : 'open' }) },
  {
    id: 'hum',
    name: 'Hums a tune',
    lasts: 56,
    still: 24,
    draw: t => {
      him({ look: isIn(t, 5, 50) ? 'shut' : 'open', squash: isIn(t, 4, 50) ? Math.max(0, wave(t, 6)) : 0 })
      ;[6, 20, 34].forEach((from, i) => {
        const u = t - from
        if (u > 0 && u < 20 && paint.into > 0.5) note(41 + i * 3 + wave(u, 12), 30 - u * 0.65, u > 1.5 && u < 18.5 && paint.into === 1)
      })
    },
  },
  { id: 'wave', name: 'Waves', lasts: 30, still: 16, draw: t => him({ look: isIn(t, 4, 26) ? 'happy' : 'open', right: 7 * during(t, 2, 27) + (isIn(t, 6, 23) ? 2 * wave(t, 5) : 0) }) },
  {
    id: 'coffee',
    name: 'Has a coffee',
    lasts: 80,
    draw: t => {
      const has = during(t, 0, 78, 5)
      const sip = during(t, 18, 34, 6) + during(t, 50, 64, 6)
      him({ look: sip > 0.7 ? 'shut' : 'open', right: sip - has })
      const x = 38 - sip * 14
      const y = 48 - has * 13 - sip
      thing(() => {
        mug(x, y, t)
        hand(x + 5, y + 1)
      })
    },
  },
  {
    id: 'book',
    name: 'Reads a little book',
    lasts: 100,
    draw: t => {
      const y = 49 - 9 * during(t, 0, 98, 6)
      // That takes both his hands.
      lettingGo(during(t, 0, 98, 6) * paint.into, BESIDE_HIM, () => him({ ey: isIn(t, 2, 96) ? 1 : 0, ex: isIn(t, 2, 96) ? Math.round(wave(t, 26) * 2) : 0 }))
      thing(() => {
        r(15, y - 1, 18, 9, RED)
        r(16, y - 1, 7.6, 8, PAPER)
        r(25, y - 1, 8, 8, PAPER)
        times(3, i => {
          r(17, y + 1 + i * 2, 5, 1, LINE)
          r(26, y + 1 + i * 2, pick([5, 4, 5], i), 1, LINE)
        })
        // A page turns, twice.
        ;[34, 68].forEach(from => {
          const u = ease(t, from, from + 7)
          if (u > 0 && u < 1) r(24 + Math.min(0, 8 - u * 16), y - 2, Math.abs(8 - u * 16), 9, PALE)
        })
        hand(12, y + 2)
        hand(32, y + 2)
      })
    },
  },
  {
    id: 'butterfly',
    name: 'Meets a butterfly',
    lasts: 100,
    draw: t => {
      const come = ease(t, 0, 34)
      const go = ease(t, 66, 98)
      // It comes in over the top, rests on his head or his hat, and goes out over the top again.
      const flutter = 2 * (1 - during(t, 30, 70))
      const tall = dressed.hat?.over(9, 14) ?? 0
      const x = 66 - come * 43 - go * 26 + wave(t, 13) * flutter
      const y = -7 + come * (31 - tall) - go * (33 - tall) + wave(t, 9) * flutter
      const isResting = come >= 1 && go <= 0 && paint.into === 1
      him({ ex: isIn(t, 1, 97) && x > 34 ? 3 : 0, ey: isIn(t, 1, 97) ? -2 : 0, look: isIn(t, 46, 60) ? 'happy' : 'open' })
      const wing = Math.floor((t + 9 * (1 - paint.into)) / (isResting ? 6 : 1.5)) % 2 === 0 ? 2 : 1
      thing(() => {
        r(x - wing, y, wing, 3, BLUE)
        r(x + 1, y, wing, 3, BLUE)
        r(x, y, 1, 4, PALE)
      }, -30)
    },
  },
  {
    id: 'sit',
    name: 'Sits down for a bit',
    lasts: 96,
    draw: t => {
      const down = Math.round(4 * during(t, 2, 92, 7) * paint.into)
      if (down === 0) return him()
      // His body comes down over his legs, and then his toes poke out.
      legs(12, 44)
      stub(8, 35 + down)
      stub(35, 35 + down, true)
      body(12, Math.min(31, 28 + down), down === 4 ? 17 : 16)
      if (down === 4) {
        r(14, 46, 5, 2, HAND)
        r(29, 46, 5, 2, HAND)
      }
      eyes(16 + (isIn(t, 30, 50) ? -2 : isIn(t, 58, 74) ? 2 : 0) * paint.into, Math.min(35, 32 + down), 'open', 14)
    },
  },
  {
    id: 'stroll',
    name: 'Goes for a little stroll',
    lasts: 84,
    still: 16,
    draw: t => {
      const dx = -12 * ease(t, 2, 28) + 12 * ease(t, 48, 74)
      const isWalking = isIn(t, 3, 27) || isIn(t, 49, 73)
      // Called away, he hurries back.
      const step = paint.into < 1 && dx !== 0 ? Math.floor(paint.into * 8) % 2 : isWalking ? Math.floor(t / 2) % 2 : -1
      const up = (side: number): number => (step === side ? 2 : 0)
      him({ dx, ex: isIn(t, 1, 30) ? -3 : isIn(t, 46, 75) ? 3 : 0, feet: [up(0), up(1), up(0), up(1)] })
    },
  },
  {
    id: 'sneeze',
    name: 'Sneezes',
    lasts: 40,
    still: 21,
    draw: t => {
      const breath = ease(t, 3, 17) - ease(t, 17.5, 18.5)
      const burst = ease(t, 17.5, 18.5) - ease(t, 19, 23)
      him({ look: isIn(t, 7, 23) || isIn(t, 28, 30) ? 'shut' : 'open', squash: -1.6 * breath + 3 * burst, lean: -2 * breath + 2 * burst })
      if (isIn(t, 18, 27) && paint.into > 0.5 && dressed.isSealed !== true) times(4, i => r(40 + (t - 18) * (1 + i * 0.35), 36 + (i - 1.5) * (t - 17) * 0.4, 1, 1, PALE))
    },
  },
  {
    id: 'balance',
    name: 'Balances on one side',
    lasts: 56,
    draw: t => {
      const up = during(t, 3, 52, 6)
      him({ feet: [3 * up, 3 * up, 0, 0], lean: 2 * up + during(t, 9, 46) * wave(t - 11, 11), left: 3 * up + up * wave(t, 11), right: 3 * up - up * wave(t, 11), ey: up > 0.5 ? 1 : 0 })
    },
  },
  {
    id: 'ball',
    name: 'Bounces a ball',
    lasts: 72,
    still: 39,
    draw: t => {
      const p = (t % 9) / 9
      const has = during(t, 0, 72, 4)
      const y = 45 - 13 * 4 * p * (1 - p) * has
      const isAt = isIn(t, 1, 71)
      him({ ex: isAt ? 3 : 0, ey: isAt && y > 38 ? 2 : 0, right: (isIn(p, 0.3, 0.7) ? 1 : -2) * has })
      // It pops up from behind the message box, rolls to him, and goes back the same way.
      thing(() => {
        const at = 3.5 * (1 - during(t, 0, 72, 2))
        r(42 + 14 * (1 - has), y + at, 3, 3, RED)
        r(42 + 14 * (1 - has), y + at, 1, 1, PINK)
      })
    },
  },
  {
    id: 'sprout',
    name: 'Watches a sprout grow',
    lasts: 110,
    still: 75,
    draw: t => {
      const tall = Math.round(9 * ease(t, 6, 60) * (1 - ease(t, 98, 109)) * paint.into)
      const isAt = isIn(t, 2, 108)
      const isGlad = isIn(t, 66, 90)
      // A smile is wider than an open eye, and that far to the side it would stick out past his face.
      him({ ex: isGlad ? 2 : isAt ? 3 : 0, ey: isIn(t, 10, 60) ? 2 : isAt ? 1 : 0, look: isGlad ? 'happy' : 'open' })
      r(46, 48 - tall, 1, tall, GREEN)
      if (tall > 3) r(47, 48 - tall + 2, 2, 1, GREEN)
      if (tall > 5) r(44, 48 - tall + 4, 2, 1, GREEN)
      if (tall > 7) {
        r(45, 47 - tall, 3, 3, GOLD)
        r(46, 48 - tall, 1, 1, HAND)
      }
    },
  },
  {
    id: 'music',
    name: 'Listens to music',
    lasts: 84,
    draw: t => {
      const on = during(t, 0, 83, 8) * paint.into
      const nod = isIn(t, 9, 74) ? Math.max(0, wave(t - 9, 7)) * 1.4 : 0
      const y = 27 + Math.round(nod * paint.into) + 23 * (1 - on)
      const headphones = (): void => {
        const [up, out] = [y - crown(), Math.max(0, outOf(true))]
        r(12, up - 1, 24, 2, GRAY)
        r(10 - out, up, 2 + out, 4, GRAY)
        r(36, up, 2 + out, 4, GRAY)
        r(9 - out, up + 3, 4, 6, PALE)
        r(35 + out, up + 3, 4, 6, PALE)
      }
      // With something on his ears he only nods along.
      const { hat } = dressed
      const has = hat?.isOnEars !== true
      // They come up behind him and go down there again, so they never just appear on his head.
      if (has && on < 1) headphones()
      him({ look: isIn(t, 7, 77) ? 'shut' : 'open', squash: nod, feet: [0, 0, 0, nod > 0.7 ? 1 : 0] })
      if (!has || on < 1) return
      headphones()
      // They go under a hat.
      hat?.draw(hat.x, hat.y)
      dressed.over?.()
    },
  },
  {
    id: 'leaf',
    name: 'Catches a leaf on his head',
    lasts: 84,
    draw: t => {
      const fall = Math.min(1, t / 36)
      // Called away, he lets it slip off, wherever it had got to.
      const slip = Math.max(ease(t, 58, 72), 1 - paint.into)
      const isDown = fall >= 1
      // On a hat it lies higher, and slips off on the other side, where there may be less of it.
      const tall = dressed.hat?.over(11, 15) ?? 0
      const side = dressed.hat === undefined ? 1 : -1
      him({ ey: isIn(t, 1, 34) ? -2 : 0, ex: t < 34 ? Math.round(wave(t, 18) * 2) : isIn(t, 58, 80) ? 3 * side : 0, lean: isIn(t, 52, 60) ? wave(t, 4) : 0, look: isIn(t, 37, 40) ? 'shut' : 'open' })
      const x = 23 + slip * (side > 0 ? 18 : -20) + (isDown ? 0 : wave(t, 18) * 6 * (1 - slip))
      const high = -3 + fall * (29 - tall)
      const y = high + slip * slip * (46 - high) + 4 * Math.max(ease(t, 74, 82), ease(slip, 0.9, 1) * (paint.into < 1 ? 1 : 0))
      r(x, y, 4, 2, GOLD)
      r(x + 1, y - 1, 2, 1, GOLD)
    },
  },
  {
    id: 'peek',
    name: 'Hides, then peeks',
    lasts: 60,
    still: 36,
    draw: t => {
      // Right down out of sight, then up just far enough to see over the edge.
      const tall = dressed.hat?.tall ?? 0
      const under = ((19 + tall) * during(t, 2, 56, 6) - (9 + tall) * during(t, 14, 46, 6)) * paint.into
      paint.drop += under
      him({ ex: isIn(t, 18, 28) ? -3 : isIn(t, 31, 42) ? 3 : 0, look: isIn(t, 28, 31) ? 'shut' : 'open' })
      paint.drop -= under
    },
  },
  {
    id: 'scratch',
    name: 'Scratches his head',
    lasts: 36,
    draw: t => him({ right: 9 * during(t, 2, 32) + (isIn(t, 7, 27) ? 1.5 * wave(t, 3) : 0), ex: isIn(t, 5, 28) ? 2 : 0, ey: isIn(t, 5, 28) ? -2 : 0 }),
  },
  {
    id: 'turn',
    name: 'Turns round',
    lasts: 60,
    draw: t => {
      // His eyes slide round one side, out of sight, and back from the other.
      const slide = (t < 8 ? ease(t, 2, 8) * 7 : t > 46 ? -7 * (1 - ease(t, 46, 53)) : 24) * paint.into
      turning(slide, { lean: isIn(t, 14, 40) ? wave(t, 13) : 0 })
    },
  },
  {
    id: 'bubble',
    name: 'Blows a bubble',
    lasts: 60,
    still: 40,
    draw: t => {
      const size = Math.round((1 + 8 * ease(t, 8, 40)) * paint.into)
      const isPopped = t >= 42
      const mouth = dressed.mouth === undefined ? 40 : 26 + dressed.mouth
      him({ ey: isIn(t, 14, 42) ? 1 : 0, look: isIn(t, 42, 46) || isIn(t, 50, 52) ? 'shut' : 'open' })
      if (dressed.isSealed === true) return
      if (isIn(t, 7, 42)) {
        r(24 - size / 2, mouth - size / 2, size, size, PINK)
        if (size > 4) r(24 - size / 2 + 1, mouth - size / 2 + 1, 1, 1, PAPER)
      } else if (isPopped && t < 47) times(4, i => r(23 + pick([-1, 1, -1, 1], i) * (t - 38), mouth - 1 + pick([-1, -1, 1, 1], i) * (t - 39) * 0.7, 1, 1, PINK))
    },
  },
  {
    id: 'sweep',
    name: 'Sweeps up',
    lasts: 80,
    draw: t => {
      const has = during(t, 0, 78, 6)
      const sweep = isIn(t, 10, 70) ? wave(t, 10) * 3 : 0
      const y = 48 - 21 * has
      const isAt = isIn(t, 2, 76)
      him({ ex: isAt ? 3 : 0, ey: isAt ? 2 : 0, right: has })
      thing(() => {
        r(42 + sweep * 0.4, y, 1, 16, HAND)
        r(40 + sweep, y + 16, 6, 2, GRAY)
        r(39 + sweep, y + 18, 8, 3, GOLD)
        hand(39 + sweep * 0.3, y + 8)
      })
      if (isIn(t, 10, 66) && paint.into > 0.5) times(3, i => r(50 + i * 3 + ((t + i * 5) % 10) * 0.6, 46 - ((t + i * 3) % 10) * 0.3, 1, 1, LINE))
    },
  },
  { id: 'moonwalk', name: 'Moonwalks', lasts: 110, still: 94, draw: moonwalk, at: moonwalkAt },
  { id: 'trip', name: 'Trips over nothing', lasts: 110, still: 34, draw: trip, at: tripAt },
  {
    id: 'shiver',
    name: 'Shivers',
    lasts: 44,
    still: 16,
    draw: t => {
      const cold = during(t, 3, 40, 5)
      him({ lean: 1.5 * wave(t, 2.5) * cold, squash: 1.6 * cold, left: 3 * cold, right: 3 * cold, look: isIn(t, 6, 36) ? 'shut' : 'open' })
    },
  },
]
export const IDLE: Kind<Pastime> = { id: 'idle', title: 'Waiting for you', when: 'Now and then, while there is nothing to do', mayBeNone: true, without: 'He just stands there.', turns: IDLES }
