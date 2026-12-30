import { armOf, art, crown, faced, skin } from './critter'
import type { Shell } from './types'
import type { JobKind } from './aside'
import { DOWN } from './cells'
import { nightcapOn } from './wardrobe'
import { BESIDE_HIM, lettingGo } from './held'
import { during, him, isIn, mug } from './idles'
import { miniLegs, ownHat } from './minis'
import type { Worn } from './minis'
import { BLUE, body, CLAY, clicked, drawnBy, dressed, ease, eyes, GOLD, GRAY, HAND, half, hand, INK, LINE, miniEyes, paint, PALE, PAPER, pick, put, r, RED, stub, times, within } from './pixels'
import type { Look } from './pixels'

/**
 * The times something is out of the ordinary: he can't get through to Claude, Claude's safeguards stop a response, the usage has
 * run out, a helper's work comes to nothing, a command still runs after he has left his desk, and the conversation is being
 * compacted.
 */

const BLACK = '#0c0c0c'
const TERM_GREEN = '#5fd38a'
const TERM_GRAY = '#8b9691'
/** The empty part of the bars, and of the signal. */
const DIM = '#3a4742'

/** A small picture in whole pixels, a row at a time. */
const sign = (x: number, y: number, rows: readonly string[], color: string): void =>
  rows.forEach((row, j) => {
    for (const run of row.matchAll(/#+/g)) put(x + run.index, y + j, run[0].length, 1, color)
  })
const CROSS = ['##..##', '.####.', '..##..', '.####.', '##..##'] as const
const TICK = ['.......##', '......##.', '##...##..', '.##.##...', '..###....', '...#.....'] as const

// ---- He can't get through ----

/** The rows of a signal, by part: its dot, then its three arcs. */
const FAN: readonly (readonly (readonly [number, number, number])[])[] = ([[0, 2.4], [5, 7.4], [9.6, 12], [14.2, 16.6]] as const).map(([near, far]) => {
  const runs: [number, number, number][] = []
  for (let y = -17; y <= 2; y++) {
    let from: number | undefined
    for (let x = -14; x <= 14; x++) {
      const [a, b] = [x + 0.5, y + 0.5]
      const d = Math.hypot(a, b)
      const isOn = d >= near && d < far && (near === 0 || Math.abs(a) <= -b + 0.5)
      if (isOn) from ??= x
      else if (from !== undefined) {
        runs.push([from, y, x - from])
        from = undefined
      }
    }
  }
  return runs
})
/** One try, in tenths of a second: he presses a key, the signal climbs, and it goes out again. */
export const TRY = 35
const GOES_OUT = 18
/** From here on, what is on that screen is the signal getting through after all. */
export const THROUGH = 1_000_000
const FULL = 12
const levelAt = (t: number): number => {
  if (t >= THROUGH) return Math.min(4, 2 + Math.floor((t - THROUGH) / 3))
  const p = t % TRY

  return p < 3 ? 1 : p < 9 ? 2 : p < GOES_OUT ? 3 : 1
}
/** A signal that climbs and never gets there, with a small cross beside it until it does. */
export const signal = (x: number, y: number, w: number, h: number, t: number): void => {
  r(x, y, w, h, INK)
  const [cx, cy] = [x + w / 2, y + Math.round(h / 2) + 7]
  FAN.forEach((runs, i) => runs.forEach(([a, b, c]) => r(cx + a, cy + b, c, 1, i < levelAt(t) ? BLUE : DIM)))
  if (t < THROUGH) [[0, 0], [4, 0], [2, 2], [0, 4], [4, 4]].forEach(([a = 0, b = 0]) => r(cx + 7 + a, cy - 3 + b, 2, 2, RED))
}
/** Where it can stop: gone out after a try, or all of it lit. */
export const signalRest = (t: number): number => (t >= THROUGH ? THROUGH + FULL : Math.max(t, t - (t % TRY) + GOES_OUT))

/** In every fourth try he leans in to peer at it, in the next he shrugs, and the other two he only watches. */
const LEANS = [18, 30] as const
const SHRUGS = [53, 62] as const
const isPeering = (t: number): boolean => isIn(t % (4 * TRY), ...LEANS)
const isAsking = (t: number): boolean => isIn(t % (4 * TRY), ...SHRUGS)
/** How he sits there `t` into it, with `screen` as far as the signal is. `leaving` is how far he is on his way to something else. */
export const trying = (t: number, screen: number, leaving: number): { lean: number; shrug: number; ex: number; look: Look } => ({
  lean: 2 * during(t % (4 * TRY), ...LEANS, 3) * (1 - leaving),
  shrug: 4 * during(t % (4 * TRY), ...SHRUGS, 2) * (1 - leaving),
  ex: isAsking(t) ? -1 : screen >= THROUGH ? 0 : 2,
  look: screen >= THROUGH + 8 ? 'happy' : 'open',
})

// ---- Claude's safeguards stopped it ----

/** When the shield has landed, in tenths of a second, for how long it still gives, and from when on nothing moves any more. */
const [THUD, GIVES] = [2.2, 2.4] as const
const STANDS = 9
/** A glint goes across it, for so long: once it stands there, and then once a minute, as it may stand there for hours. */
const [GLINTS, AGAIN, GLINT] = [30, 600, 7] as const
const glintAt = (t: number): number => (t - GLINTS) % AGAIN
/** Whether anything about it moves. For most of the time nothing does. */
export const isShieldMoving = (t: number): boolean => t < STANDS || (t >= GLINTS && glintAt(t) <= GLINT)
/** The moment to have it at if it was there already, as he is drawn anew. */
export const SHIELD_IS_UP = 10

const [STEEL, SHINE] = ['#5b7487', '#7b93a5'] as const
/** How wide it is so far down, both from 0 to 1: straight sides, and from there on round to a point. */
const widthAt = (down: number): number => (down < 0.42 ? 1 : 1 - ((down - 0.42) / 0.58) ** 2.3)
/** One plain shield with its top in the middle at `cx`, in halves of his pixels. What there is of each row is `cut` to what a glint takes in. */
const plate = (cx: number, top: number, wide: number, high: number, color: string, cut?: (y: number) => readonly [number, number]): void => {
  let last: readonly [from: number, to: number, y: number] | undefined
  const lay = (y: number): void => last && put(last[0], last[2], last[1] - last[0], y - last[2], color)
  for (let y = 0; y <= high; y += 0.5) {
    const side = y < high ? half((wide / 2) * widthAt((y + 0.25) / high)) : 0
    const [from, to] = cut === undefined ? [cx - side, cx + side] : [Math.max(cx - side, cut(y)[0]), Math.min(cx + side, cut(y)[1])]
    if (last !== undefined && last[0] === from && last[1] === to) continue
    lay(top + y)
    last = from < to ? [from, to, top + y] : undefined
  }
}
/** In a terminal, how far in from either side it is, a row of dots at a time: of two colors in a character there is one left for it, so it has no rim. */
const [ROWS, COARSEST_ROWS] = [[0, 0, 0, 0, 0, 0, 2, 2, 4, 4, 6, 10], [0, 0, 0, 2, 4, 8]] as const
const coarseEmblem = (cx: number, y: number, h: number): void => {
  const [left, top] = [Math.round((cx - 12 + paint.origin) / 4) * 4 - paint.origin, Math.ceil(y / DOWN) * DOWN]
  const [rows, tall] = paint.isCoarsest ? [COARSEST_ROWS, 4] : [ROWS, 2]
  // On a low screen its sides are shorter, and its point is still there.
  const fit = rows.slice(Math.max(0, rows.length - Math.round((y + h - top) / tall)))
  fit.forEach((by, i) => r(left + by, top + i * tall, 24 - 2 * by, tall, STEEL))
}
const emblem = (cx: number, top: number, high: number, glint: number | undefined): void => {
  const wide = 2 * Math.round(high * 0.55)
  plate(cx, top, wide, high, PALE)
  plate(cx, top + 2, wide - 4, high - 4.5, STEEL)
  if (glint === undefined) return
  const at = cx - wide + 2 * wide * (glint / GLINT)
  plate(cx, top + 2, wide - 4, high - 4.5, SHINE, y => [half(at - y / 2), half(at - y / 2) + 3.5])
}
/**
 * A shield as large as his screen. It comes down over `behind`, what he had there, and once he is `leaving`, from 0 to 1, it goes back up
 * the way it came.
 */
export const shield = (x: number, y: number, w: number, h: number, t: number, leaving: number, behind: () => void): void => {
  const there = Math.min(1, t / THUD) ** 2 * (1 - leaving ** 2)
  if (there < 1) behind()
  // In a terminal it goes by whole rows.
  const step = paint.isCoarse ? DOWN : 1
  const up = Math.round((h * (1 - there)) / step) * step
  const low = up === 0 ? y + h : Math.round((y + h - up) / step) * step
  const gives = t > THUD && t < THUD + GIVES ? Math.sin(((t - THUD) / GIVES) * Math.PI) : 0
  within(x, y, x + w, low, () => {
    r(x, y, w, h, INK)
    if (paint.isCoarse) coarseEmblem(x + w / 2, y - up, h)
    else emblem(x + w / 2, y + 1 - up - half(gives), h - 2, t >= GLINTS && glintAt(t) <= GLINT ? glintAt(t) : undefined)
  })
}
/**
 * How he sits there. It gives him a start, small as it is: he shuts his eyes, leans back and has his hands up off the keys. Then they are back on them, and
 * he only looks at it.
 */
export const facing = (t: number, leaving: number): { lean: number; shrug: number; ex: number; ey: number; look: Look } => {
  const start = ease(t, THUD - 0.4, THUD + 0.8) - ease(t, THUD + 2, THUD + 4.8)
  const isLooking = t >= THUD + 1.6 && leaving < 0.5

  return { lean: -1.4 * start, shrug: 3 * start, ex: isLooking ? 2 : 0, ey: isLooking ? -1 : 0, look: isIn(t, THUD, THUD + 1.4) ? 'shut' : 'open' }
}

// ---- The usage has run out ----

/** His screen going dark as an old one does, closing to a line. `u` is how far it has got, from 0 to 1. */
export const goesOff = (x: number, y: number, w: number, h: number, u: number): void => {
  if (u >= 1) return r(x, y, w, h, INK)
  const shut = Math.round((h / 2 - 1) * Math.min(1, u * 1.4))
  r(x, y, w, shut, INK)
  r(x, y + h - shut, w, shut, INK)
  if (u <= 0.7) return
  r(x, y + h / 2 - 1, w, 2, INK)
  r(x + w / 2 - 24 * (1 - u), y + h / 2 - 1, 48 * (1 - u), 1, PALE)
}
/**
 * His nightcap, on a head whose top is at `y`. It comes and goes over the top: `on` is how far down it is, from 0 to 1. With
 * the one from his wardrobe on already he needs no other.
 */
export const nightcap = (y: number, on: number): void => {
  if (on <= 0 || dressed.hasNightcap === true) return
  nightcapOn(12, y - crown() - Math.round(34 * (1 - ease(on, 0, 1))))
  dressed.over?.()
}
/** One quiet round: a sip of cocoa, and later he nods off for a moment and catches himself. */
const NIGHT = 240
const SIPS = [40, 54] as const
const NODS = [120, 136, 141, 143] as const
const WIDE_AWAKE = 150
const isStirring = (t: number): boolean => isIn(t % NIGHT, ...SIPS) || isIn(t % NIGHT, NODS[0], NODS[3])
/** Standing there with his nightcap and his cocoa, as far as they have come, from 0 to 1. He `isWoken` by his clock once there is usage again. */
export const goodnight = (t: number, comes: number, cocoa: number, leaving: number, isWoken = false): void => {
  // He only looks up for one that is on its way.
  const cap = dressed.hasNightcap === true ? 1 : comes
  const p = t % NIGHT
  const has = ease(cocoa, 0, 1)
  const sip = during(p, ...SIPS, 5) * (1 - leaving)
  const nod = (ease(p, NODS[0], NODS[1]) - ease(p, NODS[2], NODS[3])) * (1 - leaving)
  const isSettling = leaving === 0 && cocoa > 0 && cocoa < 0.5
  const squash = (isSettling ? 1 : 0) + 2.4 * nod
  const isAwake = isWoken || cap < 1 || cocoa < 0.5 || leaving > 0 || isIn(p, NODS[3] - 1, WIDE_AWAKE)
  const isShut = sip > 0.7 || nod > 0.6
  // Whatever he had in his other hand, the end of the cap hangs down there. It is time for bed.
  lettingGo(has, BESIDE_HIM, () => him({ squash, right: sip - has, look: isShut ? 'shut' : isAwake ? 'open' : 'none', ey: cap < 1 ? -2 * (1 - ease(cap, 0, 1)) : 0 }))
  const y = 28 + Math.round(squash)
  // Heavy eyes: only the lower half of them.
  if (!isShut && !isAwake && clicked.him?.(16, y + 4, 14) !== true) {
    dressed.face?.(16, y + 4, 14)
    ;[16, 30].forEach(x => (paint.isBlinking ? r(x - 1, y + 6, 4, 1, INK) : r(x, y + 6, 2, 2, INK)))
  }
  nightcap(y, cap)
  if (has <= 0) return
  const [a, b] = [38 - sip * 14, 48 - has * 13 - sip + nod]
  mug(a, b, t)
  hand(a + 5, b + 1)
}

/** Whether he is in the middle of a movement there that is worth drawing between one tenth of a second and the next. */
export const isGesturing = (scene: string, t: number): boolean => (scene === 'stuck' ? isPeering(t) || isAsking(t) : scene === 'shielded' ? isShieldMoving(t) : scene === 'spent' && isStirring(t))

// ---- A helper's work comes to nothing ----

/** How long it takes over it before it ducks, in tenths of a second. */
export const GIVES_OUT = 21.5
/** When he glances across at it, from and to. */
export const NOTICED = [5, 20] as const
/**
 * A helper whose work failed or was stopped, `u` tenths of a second ago: its little screen gives out, it taps the side
 * twice, shrugs and shuts the lid. Only one that failed gets the cross and the smoke, since nothing went wrong otherwise.
 */
export const gaveOut = (u: number, hasFailed: boolean, hat: string, isBlinking: boolean, worn?: Worn): void => {
  const nudge = isIn(u, 5.5, 7) || isIn(u, 8.5, 10) ? 1 : 0
  const shrug = during(u, 11.5, 18, 2)
  const isReaching = isIn(u, 4, 11)
  const top = 37 + Math.round(u < 1.5 ? -1 : -shrug)
  const lid = Math.round(13 - 12 * ease(u, 17.5, 21))
  if (paint.isCoarse) {
    // The frame is as red as the cross, or there would be nothing left of it where that is.
    r(17 + nudge, 45 - lid, 16, lid + 3, lid === 13 && hasFailed ? RED : GRAY)
    if (lid > 3) r(19 + nudge, 47 - lid, 12, lid - 3, BLACK)
    if (lid === 13 && hasFailed && !paint.isCoarsest) [[22, 36], [26, 36], [24, 38], [22, 40], [26, 40]].forEach(([x = 0, y = 0]) => r(x + 1 + nudge, y, 2, 2, RED))
  } else {
    r(17 + nudge, 45 - lid, 16, lid, GRAY)
    if (lid > 2) r(18 + nudge, 46 - lid, 14, lid - 2, BLACK)
    if (lid === 13 && hasFailed) sign(22 + nudge, 36, CROSS, RED)
    r(14 + nudge, 45, 20, 2, PALE)
    r(14 + nudge, 47, 20, 1, GRAY)
  }
  // A wisp of smoke off the top.
  if (hasFailed) [1, 4].forEach((from, i) => {
    const v = (u - from) / 9
    const size = v > 0.6 ? 1 : 2
    if (v > 0 && v < 1) r(27 + i * 2 + Math.sin(v * 5) * 1.5, 30 - v * 9, size, size, LINE)
  })
  miniLegs(nudge)
  ;[
    [0, top + 4 - 3 * shrug],
    [12, top + 4 - (isReaching ? 3 : 3 * shrug)],
  ].forEach(([x = 0, y = 0]) => {
    r(x + nudge, y, 2, 2, armOf(x > 0))
    worn?.arm((x > 0 ? 13 : 0) + nudge, Math.round(y), x > 0)
    worn?.side((x > 0 ? 13 : 0) + nudge, Math.round(y) + 2, top + 5, x > 0)
  })
  if (art === undefined) r(1 + nudge, top, 12, 46 - top, CLAY)
  else skin(Math.round(1 + nudge), Math.round(top), 12, Math.round(46 - top), 0.5, worn === undefined)
  if (worn === undefined) ownHat(1 + nudge, top, hat)
  worn?.body(1 + nudge, top, 46)
  if (u < 11) {
    const [x, y] = isReaching ? [14, 38] : [13, 41]
    r(x + nudge, y, 2, 2, HAND)
    worn?.arm(x + nudge, y, true)
  }
  // At its laptop, and then at him.
  const ex = u < 11 ? 1 : 0
  worn?.face(3 + ex + nudge, top + 2)
  faced(7 + nudge, 0.5, () => miniEyes().map(q => (paint.isCoarse ? q - ex : q - 1)).forEach(q => (shrug > 0.5 || isBlinking ? r(q + ex - (ex > 0 ? 1 : 0) + nudge, top + 3, 2, 1, INK) : r(q + ex + nudge, top + 2, 1, 2, INK))))
}
/** In a narrow window it is only a picture on his screen, and there the call drops. */
export const callDrops = (x: number, y: number, w: number, h: number, hasFailed: boolean): void => {
  r(x, y, w, h, BLACK)
  if (hasFailed) sign(x + Math.floor(w / 2) - 3, y + Math.floor(h / 2) - 3, CROSS, RED)
}

// ---- What still runs beside him ----

/** How long it shows how that went before it sinks away, in tenths of a second. */
export const showsEnd = (how: Shell): number => (how === 'stopped' ? 6 : 11)
/**
 * What he left on beside him, a little terminal for a command or a monitor for a watch: how long it has been there, how far
 * down it is, and how long ago the last of what it stands for ended, and how. `news` is how long ago a watch had something new.
 */
export type LeftOn = { what: JobKind; t: number; drop: number; over?: number | undefined; how: Shell; news?: number | undefined }
export const leftOn = (one: LeftOn): void => {
  const { drop: his } = paint
  // In a terminal the monitor comes and goes by whole rows: halfway between two there would be three colors in a character.
  paint.drop = one.what === 'watch' && paint.isCoarse ? Math.round(one.drop / DOWN) * DOWN : one.drop
  if (one.what === 'watch') (paint.isCoarse ? coarseMonitor : monitor)(one)
  else littleTerminal(one)
  paint.drop = his
}
/** How it went: a tick, drawn from left to right, or a cross. What was only stopped leaves the screen dark. */
const outcome = (x: number, y: number, over: number, how: Shell): void => {
  if (how === 'completed') sign(x, y, TICK.map(row => row.slice(0, Math.ceil(over * 4))), TERM_GREEN)
  else if (how === 'failed') sign(x + 1, y, CROSS, RED)
}
const littleTerminal = ({ t, over, how }: LeftOn): void => {
  const { isCoarse } = paint
  r(63, 23, 21, 17, GRAY)
  r(64, 24, 19, isCoarse ? 14 : 15, BLACK)
  r(71, 40, 5, 5, GRAY)
  r(67, 45, 13, 3, PALE)
  if (over === undefined && isCoarse) {
    // Lines twice as thick, so there are fewer of them.
    r(66, 26, 2, 2, TERM_GREEN)
    r(70, 26, 8, 2, PAPER)
    const last = Math.floor(t / 13)
    times(2, j => {
      const long = pick([12, 7, 10, 14, 6, 11, 8], last + j)
      r(66, 30 + j * 4, j === 1 ? Math.min(long, (t % 13) * 1.6) : long, 2, (last + j) % 4 === 0 ? GOLD : TERM_GRAY)
    })
  } else if (over === undefined) {
    r(66, 26, 1, 1, TERM_GREEN)
    r(67, 27, 1, 1, TERM_GREEN)
    r(66, 28, 1, 1, TERM_GREEN)
    r(69, 27, 4, 1, PAPER)
    r(74, 27, 6, 1, PAPER)
    const last = Math.floor(t / 13)
    times(3, j => {
      const long = pick([12, 7, 10, 14, 6, 11, 8], last + j)
      const typed = j === 2 ? Math.min(long, (t % 13) * 1.6) : long
      r(66, 30 + j * 3, typed, 1, (last + j) % 4 === 0 ? GOLD : TERM_GRAY)
      if (j === 2) r(67 + typed, 29 + j * 3, 1, 2, TERM_GREEN)
    })
  } else outcome(69, 29, over, how)
}

/** The one in the monitor is as coarse as in an old game: his dots are one and a half of his own pixels. */
const DOT = 1.5
const [SCREEN_BLUE, LAPTOP_BLUE] = ['#1d2a33', '#22333a']
/** A rectangle of his dots, so many to the right of his left side and with its top so many over the floor. */
const dots = (x: number, up: number, w: number, h: number, color: string): void => put(55.5 + x * DOT, 38.5 - up * DOT, w * DOT, h * DOT, color)

/**
 * A watch may go on for hours. So he types one line, from when to when is in tenths of a second, and then has a long rest until
 * the next. After the first ten of them his rests are longer still.
 */
const TYPES = [8, 32] as const
const [NEXT, NEXT_LATER] = [240, 900]
const lineAt = (t: number): { line: number; p: number } =>
  t < 10 * NEXT ? { line: Math.floor(t / NEXT), p: t % NEXT } : { line: 10 + Math.floor((t - 10 * NEXT) / NEXT_LATER), p: (t - 10 * NEXT) % NEXT_LATER }
/** He blinks once he has stopped, and once more in his rest. */
const isShutAt = (p: number): boolean => isIn(p, TYPES[1] + 3, TYPES[1] + 5) || isIn(p, 130, 132)
/** How long he hops over news, in tenths of a second, and how many of his dots he is up. */
export const HOPS = 5.5
const hopAt = (u: number): number => (isIn(u, 0.6, 1.4) || isIn(u, 3.2, 4.2) ? 1 : isIn(u, 1.4, 3.2) ? 2 : 0)

/** A monitor with a small, coarse him in it, who types on a laptop of his own. Once it is over, how it went is there instead of that. */
const monitor = ({ t, over, how, news }: LeftOn): void => {
  put(54, 20, 30, 21, GRAY)
  put(55, 21, 28, 19, SCREEN_BLUE)
  put(66, 41, 6, 4, GRAY)
  put(64, 45, 10, 3, PALE)
  if (over !== undefined && how === 'stopped') return
  // It is on.
  put(81, 40, 1, 1, RED)
  const { line, p } = lineAt(t)
  const isTyping = over === undefined && news === undefined && isIn(p, ...TYPES)
  const isGlad = news !== undefined || (over !== undefined && how === 'completed')
  const isSad = over !== undefined && !isGlad
  // Glad he hops and has his arms up, and sad he sinks down with his eyes shut.
  const up = isSad ? -1 : hopAt(news ?? (isGlad ? (over ?? 0) - 1 : 0))
  ;[1, 3, 6, 8].forEach((x, i) => (art === undefined || i % 3 === 0) && dots(x, Math.max(1, 2 + up), 1, isSad ? 1 : 2, art?.hand ?? CLAY))
  if (art === undefined) dots(1, 7 + up, 8, 5, CLAY)
  else skin(55.5 + DOT, 38.5 - (7 + up) * DOT, 8 * DOT, 5 * DOT, DOT / 3)
  dots(0, (isGlad ? 6 : 5) + up, 1, 1, armOf(false))
  dots(9, isGlad ? 6 + up : isTyping && Math.floor(p / 2) % 2 === 0 ? 5 : 4 + up, 1, 1, isGlad ? armOf(true) : HAND)
  const isShut = isSad || (!isGlad && isShutAt(p))
  faced(55.5 + 5 * DOT, DOT / 3, () => (isGlad ? [2, 6] : [3, 7]).forEach(x => dots(x, (isShut ? 5 : 6) + up, 1, isShut ? 1 : 2, INK)))
  if (over !== undefined) return outcome(72, 28, over, how)
  dots(11, 1, 7, 1, PALE)
  dots(12, 6, 6, 5, GRAY)
  dots(13, 5, 4, 3, LAPTOP_BLUE)
  times(2, j => {
    const long = pick([3, 2, 4, 2, 3, 4, 1], line + j)
    dots(13, 5 - j * 2, j === 0 ? long : Math.max(0, Math.min(long, Math.floor((p - TYPES[0]) / 5))), 1, (line + j) % 3 === 0 ? GOLD : TERM_GREEN)
  })
}
/** How it went, in the only dots there are in every terminal: twice as high as they are wide. */
const [SMALL_TICK, SMALL_CROSS] = [['..#', '#.#', '.#.'], ['#.#', '.#.', '#.#']] as const
/**
 * The same in a terminal, with as few of those as still say it: a screen, and in it someone with two eyes at a laptop. No
 * character has more than two colors in it. He is glad with his arms alone, as there is no room to hop.
 */
const coarseMonitor = ({ t, over, how, news }: LeftOn): void => {
  r(52, 16, 32, 28, GRAY)
  r(54, 20, 28, 20, BLACK)
  r(62, 44, 12, 4, PALE)
  if (over !== undefined && how === 'stopped') return
  const { p } = lineAt(t)
  const isGlad = news !== undefined || (over !== undefined && how === 'completed')
  const isTyping = over === undefined && isIn(p, ...TYPES) && Math.floor(p / 3) % 2 === 0
  if (art === undefined) r(58, 24, 12, 12, CLAY)
  else skin(58, 24, 12, 12, 0.5, true)
  ;[60, 66].forEach(x => r(x, 28, 2, 4, BLACK))
  ;[58, 62, 64, 68].forEach((x, i) => (art === undefined || i % 3 === 0) && r(x, 36, 2, 4, art?.hand ?? CLAY))
  r(56, isGlad ? 28 : 32, 2, 4, armOf(false))
  r(70, isGlad || isTyping ? 28 : 32, 2, 4, armOf(true))
  if (over === undefined) {
    r(76, 28, 4, 8, GRAY)
    return r(74, 36, 6, 4, PALE)
  }
  ;(isGlad ? SMALL_TICK : SMALL_CROSS).forEach((row, j) => [...row].forEach((dot, i) => dot === '#' && r(74 + i * 2, 24 + j * 4, 2, 4, isGlad ? TERM_GREEN : RED)))
}

// ---- The conversation is being compacted ----

const mix = (a: number, b: number, p: number): number => a + (b - a) * p
/** A small bump, up and back down, between two moments. */
const bump = (t: number, from: number, to: number): number => (t <= from || t >= to ? 0 : Math.sin(((t - from) / (to - from)) * Math.PI))
/** A rectangle whose edges go to the nearest half pixel, so that those that touch still do as they move. */
const soft = (x: number, y: number, w: number, h: number, color: string): void => put(half(x), half(y), half(x + w) - half(x), half(y + h) - half(y), color)
/** Where `v` ends up when the points `from` are moved to `to`. */
const through = (v: number, from: readonly number[], to: readonly number[]): number => {
  const i = Math.max(1, from.findIndex((at, j) => j === from.length - 1 || (j > 0 && v <= at)))
  const [a = 0, b = 1, c = 0, d = 1] = [from[i - 1], from[i], to[i - 1], to[i]]

  return mix(c, d, (v - a) / (b - a))
}
/** Moves every edge of what is drawn. Whatever is wide is cut at `cuts`, so that it bends, and a single word moves whole. */
const bend = (draw: () => void, cuts: readonly number[], toX: (x: number) => number, toY: (y: number, x: number) => number): void =>
  drawnBy(draw).forEach(([x, y, w, h, color]) => {
    const edges = [x, ...(w > 7 ? cuts.filter(at => at > x + 0.01 && at < x + w - 0.01) : []), x + w]
    let last: [number, number, number, number] | undefined
    const lay = (): void => {
      if (last !== undefined) put(last[0], last[1], last[2] - last[0], last[3] - last[1], color)
    }
    edges.slice(1).forEach((to, i) => {
      const from = edges[i] ?? to
      const middle = (from + to) / 2
      const left = half(toX(from))
      const right = Math.max(left + 0.5, half(toX(to)))
      const top = half(toY(y, middle))
      const bottom = Math.max(top + 0.5, half(toY(y + h, middle)))
      if (last !== undefined && last[1] === top && last[3] === bottom) last[2] = right
      else {
        lay()
        last = [left, top, right, bottom]
      }
    })
    lay()
  })

/** The laptop he sits on, as it is while he only sits there, and its screen. */
const LID = { left: 4, top: 0, wide: 40, tall: 19 } as const
const SCREEN = { left: 6, top: 2, wide: 36, tall: 15 } as const
/** How far down hides it, how deep he sits in it, and how high: at 0 it has sprung back, and at 1 it is flat. */
const LAPTOP_HEIGHT = 26
const HOLLOW = 1.5
const seatOn = (flat: number): number => mix(24, 37, flat)
/** As soft as a sponge, pressed down by `flat`, with a hollow `dent` deep where he sits, and `drop` of it still out of sight. */
const softLaptop = (flat: number, dent: number, drop: number, page: () => void): void => {
  const most = Math.max(0, Math.min(1, flat))
  const seat = seatOn(flat) + drop
  const wide = mix(20, 26, flat)
  const base = mix(23, 28, flat)
  const low = 48 - mix(5, 4, most) + drop
  soft(24 - base, low, base * 2, 3, PALE)
  soft(24 - base, 48 + drop - mix(2, 1.5, most), base * 2, 4, GRAY)
  times(11, i => soft(24 + ((i - 5) * (base - 3)) / 5 - 1, low + 1, 2, 1, GRAY))
  const was = [4, 6, 42, 44]
  const is = [24 - wide, 26 - wide, 22 + wide, 24 + wide]
  const toX = (x: number): number => through(x, was, is)
  // Its ends stay up around him.
  const cuts = [wide - 1, 17, 15, 13, -13, -15, -17, 1 - wide].map(a => through(24 - a, is, was))
  const riseAt = (x: number): number => {
    const a = Math.abs(toX(x) - 24)
    return a < 13 ? 0 : a < 15 ? 0.3 : a < 17 ? 0.7 : 1
  }
  const edge = mix(2, 1.5, most)
  const toY = (y: number, top: number): number => through(y, [0, 2, 17, 19], [top, top + edge, low - edge, low])
  bend(() => {
    r(LID.left, LID.top, LID.wide, LID.tall, GRAY)
    r(SCREEN.left, SCREEN.top, SCREEN.wide, SCREEN.tall, BLACK)
  }, cuts, toX, (y, x) => toY(y, seat - dent * riseAt(x) + (Math.abs(toX(x) - 24) > wide - 1 ? 1 : 0)))
  // What is on it lies straight while he only sits there, so it can slide along, and bends as he comes down.
  const give = dent * ease(flat, 0.05, 0.6)
  bend(page, cuts, toX, (y, x) => toY(y, Math.max(seat, seatOn(0) + drop) - give * riseAt(x)))
}
/** Him on something whose top is at `top`: `sit` from 0, on his feet, to 3, sat down with his toes over the edge. */
const perched = (top: number, sit: number, air: number, look: Look, ex: number, ey: number, arms: number, give: number): void => {
  const { drop } = paint
  paint.drop = drop + top - 48 - air
  if (sit < 1) him({ look, ex, ey, left: arms, right: arms, squash: give })
  else {
    const down = Math.round(sit) + give
    stub(8, 36 + down - arms)
    stub(35, 36 + down - arms, true)
    body(12, 28 + down, 20 - down)
    r(14, 47, 5, 2, HAND)
    r(29, 47, 5, 2, HAND)
    eyes(16 + ex, 32 + down + ey, look, 14)
  }
  paint.drop = drop
}

/** One round, in tenths of a second. The moments in it: he lands, it springs back, and its line goes and the next batch comes. */
export const ROUND = 45
const LANDS = 10
const SPRINGS = [15, 21] as const
const SLIDES = [23, 35] as const
const RESTS = 36
/** Whether he only sits there, between one press and the next. */
export const sitsStill = (p: number): boolean => p >= RESTS
/** Whether he can look up at whoever clicked him: he sits, whatever is on the screen, and the next press is a good second away. */
export const canLookUp = (p: number): boolean => p >= SLIDES[0] + 1 && p <= RESTS - 1
/** Whether he can get off now without a snap: he isn't in the air, on his way down or on his way up. */
export const canGetOff = (p: number): boolean => p < 1.5 || (p >= LANDS && p <= SPRINGS[0]) || p >= SPRINGS[1]
/** A press can still become the last one until its line begins to go, and that is as far as the last one gets. */
export const LAST_PRESS = SLIDES[0]
/**
 * How far he is with it: which batch is on, how far into the round he is, and how far it has come up under him and he has
 * sat down, both from 0 to 1. `isLast` leaves the line where it is, `isGlad` makes him smile at it, and `isLeaving` is
 * while he gets off.
 */
export type Press = { n: number; p: number; up: number; sat: number; isLast?: boolean; isGlad?: boolean; isLeaving?: boolean }
/** Draws one line of a batch at the very top. */
type BatchLine = (n: number, line: number, x: number, room: number) => void

/** Everything `draw` draws, moved along by `dx` and cut off at the edges of the screen, as on a belt behind its frame. */
const belt = (draw: () => void, dx: number): void =>
  drawnBy(draw).forEach(([x, y, w, h, color]) => {
    const left = Math.max(SCREEN.left, x + half(dx))
    const right = Math.min(SCREEN.left + SCREEN.wide, x + half(dx) + w)
    if (right > left) put(left, y, right - left, h, color)
  })
/** What is on its screen: a batch of lines, pressed into one, which goes off to the left while the next batch comes in. */
const batches = ({ n, p, isLast }: Press, line: BatchLine): void => {
  const [from, room] = [SCREEN.left + 2, SCREEN.wide - 4]
  const middle = SCREEN.top + SCREEN.tall / 2
  const across = SCREEN.wide + 4
  const batch = (which: number, pressed: number) => (): void =>
    times(4, j => drawnBy(() => line(which, j, from, room)).forEach(([x, y, w, h, color]) => put(x, mix(SCREEN.top + 1 + j * 3.5 + y, middle, 0.92 * pressed), w, h, color)))
  if (p < LANDS) return belt(batch(n, ease(p, 8.5, 10.5)), 0)
  const gone = isLast === true ? 0 : ease(p, ...SLIDES)
  const settled = ease(p, ...SPRINGS)
  const [long, thick] = [mix(room, 14, settled), mix(6, 2, settled)]
  belt(() => put(half(from + (room - long) / 2), middle - thick / 2, half(long), thick, CLAY), -across * gone)
  if (gone > 0) belt(batch(n + 1, 0), across * (1 - gone))
}
/**
 * He sits on a soft little laptop and presses batch after batch into one line: a low hop, down flat, a moment held, and
 * up it springs. Then he gets his breath back. `isCalled` turns his eyes to his helpers.
 */
export const compacting = (press: Press, line: BatchLine, isCalled: boolean): void => {
  const { p, up, sat, isLast = false, isGlad = false, isLeaving = false } = press
  const isOn = up >= 1 && !isLeaving
  const u = (p - 1.5) / 7
  const arc = isOn && u > 0 && u < 1 ? 22 * u * (1 - u) : 0
  const air = Math.max(0, arc - 3)
  const free = Math.min(1, air / 2)
  // It gives a little under him as it comes up, and again as he sits down.
  const settling = isLeaving ? 0 : 0.12 * bump(up, 0.6, 1) + 0.1 * bump(sat, 0, 1)
  const [upFrom, upTo] = SPRINGS
  const flat = settling + (ease(p, 7.5, 10.5) + 0.06 * bump(p, 10, 13)) * (1 - ease(p, upFrom, upTo)) - 0.06 * bump(p, upTo - 1.5, upTo + 4) - 0.04 * free
  const drop = LAPTOP_HEIGHT * (1 - ease(up, 0, 1))
  if (up > 0) softLaptop(flat, mix(HOLLOW, 4, Math.max(0, Math.min(1, flat))) * (1 - free), drop, () => batches(press, line))
  const isBreath = isOn && !isLast && (isIn(p, 24, 27.5) || isIn(p, 31, 34.5))
  const isSmiling = isGlad && isLast && p > upFrom + 1
  // Down at the line, after it to the left, and then at what has come in.
  const [ex, ey] = isCalled ? [-3, 0] : !isLeaving && !isOn ? [0, 3] : isLeaving || isLast ? [0, 0] : [isIn(p, 25, 30.5) ? -3 : 0, isIn(p, 18, RESTS) ? 2 : 0]
  const arms = arc > 2 || (!isLeaving && isIn(up, 0.3, 1)) ? 2 : 0
  const give = isBreath || (isOn && sat >= 1 && p < 1.5 && p > 0) ? 1 : 0
  perched(Math.min(48, seatOn(flat) + drop), 3 * ease(sat, 0, 1) - Math.min(3, arc), air, isSmiling ? 'happy' : isOn && isIn(p, 7.5, upFrom + 1) ? 'shut' : 'open', ex, ey, arms, give)
}
