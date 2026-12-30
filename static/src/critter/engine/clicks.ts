import type { ClientPointerEvent } from 'claude-code'

import { IDLES } from './idles'
import { FRAMES_PER_TICK, hasMoment, isAtNote, isAway, isNapping, timeOf, wake } from './motion'
import type { Live } from './motion'
import { LIES } from './nap'
import { CLAY, clicked, dressed, eyes, HAND, HEIGHT, INK, LEFT, LINE, miniEyes, paint, put } from './pixels'
import { frame, HELPER_WIDTH, isScreenAct, MOST_HELPERS, PER_COLUMN, PER_ROW } from './scenes'
import type { Idle, Part, Scene } from './scenes'
import { isNoticing } from './trying'

/**
 * How he and his helpers answer a click. It is all laid over what they were doing: whoever is clicked first finishes the
 * movement they are in, then looks up, and afterwards goes on from where they stopped. What Claude is doing never waits
 * for it.
 */

/** All in frames. The longest anyone takes to finish a movement before they look up. */
const LONGEST_WAIT = 15
/** How long their eyes take to come round, and to go back. */
const TURN = 3
const SMILE = 30
/** How long he opens one eye if he was asleep, and how long that takes. */
const PEEK = 36
const LID = 3
const WAVE = 48
/** How long the arm takes to go up or down, and each swing of it. */
const RAISE = 9
const SWING = 15
/** How long he looks about with his eyes just open, before he waves. */
const WAKING = 12
/** How fast it all goes when there is something else to do: well inside the time he takes to duck down. */
const LET_GO = 3

/** Someone's answer to a click. */
type Hello = {
  /** Frames since the click, and since they looked up, which is below zero while he wakes and unset until they are at rest. */
  age: number
  frames?: number
  lasts: number
  isWaving: boolean
  /** Fast asleep out of usage, he only opens one eye for a moment. */
  isPeeking?: boolean
  /** The moment of their own movement at which they are at rest. At a computer he says so himself, and a helper stops there. */
  at: number
  isStopping?: boolean
  /** What he was doing when he was clicked. */
  scene?: Scene
  computer?: number
  idle?: Idle
  /** If he was asleep, what was still floating over him, the highest first. */
  zs?: readonly Part[]
  /** Something else has begun: how high the arm was and how far the eyes had come, and the frames since. Only the arm, or everything. */
  letGo?: { arm: number; turn: number; since: number; isAll: boolean }
}
/** `rested` is how far behind clicks have put a helper's typing, in tenths of a second. His own hands really stop, in `motion.ts`. */
type Someone = { hello?: Hello; rested: number }
type Clicks = { him: Someone; minis: Map<number, Someone> }

/** Kept beside his progress, which knows nothing of clicks. */
const all = new WeakMap<Live, Clicks>()
const of = (live: Live): Clicks => {
  const clicks = all.get(live) ?? { him: { rested: 0 }, minis: new Map() }
  all.set(live, clicks)

  return clicks
}

// ---- When someone is at rest ----

/** How he is drawn at some moment of an idle, or standing: his own pieces, and where his eyes are, if they show. */
const poseAt = (idle?: Idle): { pieces: Part[]; eyes?: string } => {
  const pose: { pieces: Part[]; eyes?: string } = { pieces: [] }
  clicked.him = (left, y) => {
    if (y + 4 + paint.drop <= HEIGHT) pose.eyes = `${left} ${y}`
    return false
  }
  pose.pieces = frame('idle', 0, 0, undefined, { helpers: [], room: MOST_HELPERS }, 0, idle).filter(([, , , , color]) => color === CLAY || color === HAND)
  delete clicked.him

  return pose
}
/** The first moment from now that will do, if one comes before the longest wait is up. */
const soon = (now: number, isIt: (t: number) => boolean): number | undefined =>
  Array.from({ length: LONGEST_WAIT + 1 }, (_, i) => now + i / FRAMES_PER_TICK).find(isIt)

/** When one of his idles next has him standing straight. If that is too long, his eyes come round from where they are. */
const restInIdle = ({ which, free = 0 }: Idle, now: number): number => {
  const pose = (t: number): ReturnType<typeof poseAt> => poseAt({ which, t, free })
  // With his back turned, or down out of sight or about to be, there is no face to smile with, so it waits until there is.
  let from = now
  while (pose(from).eyes === undefined || pose(from + LONGEST_WAIT / FRAMES_PER_TICK).eyes === undefined) {
    from += 1
    if (from >= (IDLES[which]?.lasts ?? 0)) return Number.POSITIVE_INFINITY
  }
  const standing = JSON.stringify(poseAt())

  return soon(from, t => JSON.stringify(pose(t)) === standing) ?? from
}
/** When a helper next has its key up: its highest, over the next few moments. */
const restOfMini = (id: number, now: number): number => {
  const top = (age: number): number => frame('idle', 0, 0, undefined, { helpers: [{ id, age, place: 0 }], room: 1 }).find(isMiniBody)?.[1] ?? 0
  const highest = Math.min(...Array.from({ length: LONGEST_WAIT }, (_, i) => top(now + i / FRAMES_PER_TICK)))

  return soon(now, age => top(age) === highest) ?? now
}

// ---- What a click does ----

const greetHim = (live: Live, parts: readonly Part[], his: number): void => {
  const { him } = of(live)
  // Nor once there is something else for him to do: he is finishing off already.
  if (him.hello !== undefined || live.arriving !== undefined || live.swap !== undefined || live.finishing !== undefined || live.rung !== undefined || live.scene === 'done' || isAtNote(live) || isNoticing(live)) return
  const isAsleep = live.scene === 'sleep'
  // Work that has just come in gets him up by itself.
  if (isAsleep && live.wanted !== 'sleep') return
  if (isAsleep) wake(live)
  const { scene, computer, idle } = live
  const now = timeOf(live)
  if (isNapping(live)) {
    if (live.since >= LIES) him.hello = { age: 0, frames: 0, lasts: PEEK, isWaving: false, isPeeking: true, at: now, scene, computer }
    return
  }
  const isStanding = (scene === 'idle' || scene === 'ponder' || isAsleep) && idle === undefined
  // Off the keys, or without his cocoa until he has waved.
  if (isScreenAct(scene) || isAsleep) live.isLookingUp = true
  // Whatever silly thing he is at he puts away first, and none comes while he smiles.
  if (live.silly !== undefined) live.silly.away ??= 0
  live.untilSilly = Math.max(live.untilSilly, WAVE)
  const at = idle === undefined ? now : restInIdle(idle, idle.t + live.part)
  him.hello = { age: 0, lasts: isStanding ? WAVE : SMILE, isWaving: isStanding, at, scene, computer, idle }
  // They are all to the right of him. Nearer by, that color is the thin edge of his hat.
  if (isAsleep) him.hello.zs = parts.filter(([x, , , , color]) => x >= his + LEFT + 42 && color === LINE).sort(([, a], [, b]) => a - b)
}
const greetMini = (live: Live, helper: Live['helpers'][number]): void => {
  const { minis } = of(live)
  const mini = minis.get(helper.id) ?? { rested: 0 }
  // Not one that is off, still on its way up, changing or reading a message.
  if (mini.hello !== undefined || helper.leaving !== undefined || helper.reads !== undefined || (helper.drop ?? 0) !== 0) return
  const at = restOfMini(helper.id, helper.age - mini.rested)
  minis.set(helper.id, { ...mini, hello: { age: 0, lasts: WAVE, isWaving: true, at, isStopping: true } })
}

/**
 * Takes a press to whoever is under it in the picture `draw` answers. Only what is painted counts. The right button on him
 * asks for his wardrobe, whatever he is doing, and leaves him to it.
 */
export const press = (live: Live, room: number, event: ClientPointerEvent, draw: () => readonly Part[], open: () => void = () => undefined): void => {
  if (event.type !== 'down' || (event.button !== 'left' && event.button !== 'right')) return
  const parts = draw()
  const x = (event.fine?.x ?? event.x + 0.5) * PER_COLUMN
  const y = (event.fine?.y ?? event.y + 0.5) * PER_ROW
  if (!parts.some(([left, top, w, h]) => x >= left && x < left + w && y >= top && y < top + h)) return
  // Wherever he has wandered off to, no mini is there.
  const his = isAway(live) ? 0 : room * HELPER_WIDTH
  if (event.button === 'right') return x >= his ? open() : undefined
  if (x >= his) return greetHim(live, parts, his)
  // The nearest to him comes first, wherever each has walked to.
  const helper = live.helpers.find(({ place, isHidden }) => isHidden !== true && x >= his - (place + 1) * HELPER_WIDTH)
  if (helper !== undefined) greetMini(live, helper)
}

// ---- How it goes ----

const ease = (p: number): number => (1 - Math.cos(Math.max(0, Math.min(1, p)) * Math.PI)) / 2
/** How much is left of an arm or a look that was let go. */
const fading = (since: number): number => Math.max(0, 1 - since / LET_GO)
/** How high the arm is, in his pixels: up, a few swings and down again, like the wave he does by himself. */
const armOf = ({ frames = -1, lasts, isWaving, letGo }: Hello): number => {
  if (letGo !== undefined) return letGo.arm * fading(letGo.since)
  if (!isWaving || frames < 0) return 0
  const swing = frames < RAISE ? 0 : Math.sin(((frames - RAISE) / SWING) * Math.PI * 2)

  return ease(frames / RAISE) * ease((lasts - frames) / RAISE) * (7 + 2 * swing)
}
/** How far the eyes have come round to whoever clicked, from 0 to 1. They leave just after the rest of him has stopped, and are back just before it goes on. */
const turnOf = ({ frames = -1, lasts, letGo }: Hello): number => {
  if (letGo?.isAll === true) return letGo.turn * fading(letGo.since)

  return Math.max(0, Math.min(1, frames / TURN, (lasts - 1 - frames) / TURN))
}
const isPaused = ({ isStopping, frames, letGo }: Hello): boolean => isStopping === true && frames !== undefined && letGo?.isAll !== true

/** One frame of someone's answer. `now` is their own time, which goes on while they are paused. */
const advance = (one: Someone, now: number, isReady: boolean, mustGo: boolean, isStill: boolean): void => {
  const { hello } = one
  if (hello === undefined) return
  hello.age += 1
  if (hello.letGo !== undefined) hello.letGo.since += 1
  const isOver = hello.letGo?.isAll === true ? hello.letGo.since >= LET_GO : (hello.frames ?? 0) + 1 >= (isStill ? SMILE : hello.lasts)

  if (isOver || (mustGo && hello.letGo?.isAll !== true)) {
    // They go on from where they stopped.
    if (isPaused(hello)) one.rested = now - hello.at
    if (isOver || hello.frames === undefined) delete one.hello
    else hello.letGo = { arm: armOf(hello), turn: turnOf(hello), since: 1, isAll: true }
  } else if (hello.frames !== undefined) hello.frames += 1
  else if (isReady || isStill) hello.frames = hello.zs === undefined ? 0 : -WAKING
}

/** One frame for everyone who was clicked, once the frame's own moving about is done. */
export const step = (live: Live, isStill: boolean): void => {
  const { him, minis } = of(live)
  const { hello } = him

  if (hello !== undefined) {
    const { scene, computer, idle, at, age } = hello
    if (live.idle !== undefined && live.idle !== idle) {
      // One of his idles is due. It isn't put off, so the arm comes down and he only smiles.
      const { frames = 0 } = hello
      Object.assign(hello, { idle: live.idle, at: 0, isWaving: false, lasts: Math.max(SMILE, frames + TURN), letGo: { arm: armOf(hello), turn: 1, since: 0, isAll: false } })
    }
    const own = idle === undefined ? timeOf(live) : live.idle === undefined ? Number.POSITIVE_INFINITY : live.idle.t + live.part
    const isReady = own >= at && live.silly === undefined && live.stop === undefined && (!isScreenAct(scene ?? 'idle') || live.isResting === true) && (scene !== 'compact' || hasMoment(live)) && (live.lids.shut === 0 || age >= LONGEST_WAIT)
    const isOff = live.finishing !== undefined || live.swap !== undefined || (hello.isPeeking === true && live.rung !== undefined) || live.scene !== scene || live.computer !== computer
    advance(him, timeOf(live), isReady, isOff, isStill)
    // His hands go on from where they stopped, once he has looked back.
    if (him.hello === undefined || isOff) delete live.isLookingUp
  }

  minis.forEach((mini, id) => {
    const helper = live.helpers.find(one => one.id === id)
    if (helper === undefined) return void minis.delete(id)
    const isCalm = helper.isBlinking !== true && (helper.stride ?? 0) === 0
    const isReady = helper.age - mini.rested >= (mini.hello?.at ?? 0) && (isCalm || (mini.hello?.age ?? 0) >= LONGEST_WAIT)
    advance(mini, helper.age, isReady, helper.leaving !== undefined || helper.reads !== undefined || helper.changing !== undefined || helper.ducked > 0, isStill)
  })
}

/** Whether he is looking up at whoever clicked him just now. */
export const isLookingUp = (live: Live): boolean => of(live).him.hello?.frames !== undefined
/** Whether anyone is answering a click, and so has something new to draw every frame. */
export const isGreeting = (live: Live): boolean => {
  const { him, minis } = of(live)

  return him.hello !== undefined || [...minis.values()].some(({ hello }) => hello !== undefined)
}
/** His helpers, each as far into its typing as it has really got. */
export const typing = (live: Live): Live['helpers'] =>
  live.helpers.map(helper => {
    const { hello, rested } = of(live).minis.get(helper.id) ?? { rested: 0 }

    return { ...helper, age: hello !== undefined && isPaused(hello) ? hello.at : helper.age - rested }
  })

// ---- How it looks ----

const half = (n: number): number => Math.round(n * 2) / 2
const isMiniBody = ([, , w, , color]: Part): boolean => w === 12 && color === CLAY
/** Lifts the last piece drawn of this size and color: the right arm, whoever's it is, and with it what he has on it, which comes next. */
const lift = (w: number, h: number, color: string, by: number): void => {
  const at = paint.parts.findLastIndex(part => part[2] === w && part[3] === h && part[4] === color)
  if (at === -1) return
  const has = 1 + (w === 5 ? (dressed.sleeve ?? 0) : 0)
  paint.parts.slice(at, at + has).forEach(([x, y, ...rest], i) => (paint.parts[at + i] = [x, y - by, ...rest]))
}

/** Draws his eyes on the way round to whoever clicked, or smiling at them, and his arm if he waves. */
const drawHim = (hello: Hello, isStill: boolean, left: number, y: number, gap: number): boolean => {
  const { frames = -1, letGo, zs = [], age } = hello
  if (hello.isPeeking === true) {
    // Once there is something else for him, both of them open.
    if (letGo !== undefined) return false
    eyes(left, y, isStill || (frames >= LID && frames < PEEK - LID) ? 'peek' : 'stir', gap)

    return true
  }
  if (isStill) {
    if (frames >= 0) eyes(left, y, 'happy', gap)

    return frames >= 0
  }
  lift(5, 4, CLAY, Math.round(armOf(hello)))
  // What floated over him goes a row at a time from the top, rather than all at once.
  paint.parts.push(...zs.slice(age))
  const body = paint.parts.findLast(([, , w, , color]) => w === 24 && color === CLAY)
  const turn = turnOf(hello)
  if (body === undefined || turn === 0) return false
  // Straight ahead is the same place on him wherever he is, and however he leans.
  const to = { left: body[0] - paint.origin + 4, y: Math.round(body[1] - paint.drop) + 4, gap: 14 }
  const isThere = turn === 1 || (left === to.left && y === to.y)
  const mix = (from: number, end: number): number => from + (end - from) * turn
  eyes(mix(left, to.left), mix(y, to.y), isThere && letGo?.isAll !== true ? 'happy' : 'open', mix(gap, to.gap))

  return true
}
/** The same for a helper, half his size, with the arm it types with. */
const drawMini = (hello: Hello, isStill: boolean): boolean => {
  const { frames = -1, letGo } = hello
  const top = (paint.parts.findLast(isMiniBody)?.[1] ?? 0) - paint.drop
  const turn = isStill ? 0 : turnOf(hello)
  const smile = (by: number): void =>
    miniEyes().forEach(eye => {
      // That small, a smile would only be a smudge.
      if (paint.isCoarse) return put(eye, top + 2, 1, 2, INK)
      const q = eye - by
      put(q - 1, top + 3, 1, 1, INK)
      put(q, top + 2, 1, 1, INK)
      put(q + 1, top + 3, 1, 1, INK)
    })
  if (isStill && frames >= 0) {
    clicked.face?.(4, top + 2)
    smile(0)
  }
  if (isStill) return frames >= 0
  const by = half(armOf(hello) / 2)
  clicked.arm?.forEach(at => {
    const piece = paint.parts[at]
    if (piece !== undefined) paint.parts[at] = [piece[0], piece[1] - by, piece[2], piece[3], piece[4]]
  })
  clicked.sew?.(by)
  // One that has just finished has its own smile.
  if (turn === 0 || letGo?.isAll === true) return false
  clicked.face?.(half(4 - turn), top + 2)
  if (turn === 1) smile(1)
  else miniEyes().forEach(q => put(half(q - turn), top + 2, 1, 2, INK))

  return true
}

/** Has everyone who was clicked drawn that way in the next frame. */
export const greet = (live: Live, isStill: boolean): void => {
  const { him, minis } = of(live)
  delete clicked.him
  delete clicked.mini
  if (!isGreeting(live)) return
  const { hello } = him
  const his = (left: number, y: number, gap: number): boolean => {
    if (hello === undefined) return false
    // His smile is drawn with his own eyes, which would come straight back here.
    delete clicked.him
    const isDrawn = drawHim(hello, isStill, left, y, gap)
    clicked.him = his

    return isDrawn
  }
  clicked.him = his
  clicked.mini = id => {
    const mini = minis.get(id)?.hello

    return mini !== undefined && drawMini(mini, isStill)
  }
}
