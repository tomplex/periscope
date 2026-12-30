import type { Doing } from '../types'
import type { Page, Scene, Shown } from './scenes'
import { isAtNote, seatOf } from './motion'
import type { Live } from './motion'
import { isOnLeft } from './mouse'
import { ease } from './pixels'
import { computerAt, isScreenAct, printedAt, roundAt } from './scenes'
import { isFull, isLockMoving, isTrying, nods, OPENS, PAGE, SLIPS, STAYS_OPEN, STILL_LOCK, STILL_PLAN, WINCES, winces } from './trials'
import type { Pile, Trial, Trying } from './trials'

/**
 * When each of the things that are being tried out comes and goes, a frame at a time. `trials.ts` has what they look like. With none
 * of them ticked there is nothing in here, and nothing is done.
 */

/** Tenths of a second in a frame. */
const FRAME = 1 / 3
/** What he takes notice of for a moment, whatever he is doing, by the trial it belongs to. He finishes with one before the next. */
type Notice = 'mishap' | 'page'
export type Trials = {
  /**
   * The pile: how high it is, and was told to be, in his pixels; how many frames it has been coming up and going down, and whether it only
   * goes to come up lower; how far a page is on its way down, and how many frames are left until the next; and as he presses it,
   * how high it was and how wide it is.
   */
  pile: { high: number; told: number; risen: number; ducked: number; isLess: boolean; falls?: number; rests: number; from?: number; give: number }
  /** How many there were so far of each, those he has yet to notice, for how many frames by now, and the one he is at: how far into it, and how high the pile is that a page goes onto. */
  seen: Readonly<Record<Notice, number>>
  due: { [what in Notice]?: number }
  minds?: { what: Notice; t: number; onto?: number }
  /** For how many frames a command that failed has yet to be marked on his terminal, and how many it is since he last winced. */
  failed?: number
  calm: number
  /** How far the plan has got that he had in front of him last. He goes on with it whenever he comes back to it. */
  plan: number
}
const isOn = (live: Live, id: Trial): boolean => isTrying(id, live.chosen)

// ---- The pile ----

/** Frames it takes to come up as a whole and to go, a page to fall, and until the next one does. */
const [RISES, SINKS, FALLS, RESTS] = [13, 10, 14, 9] as const
/** Between which moments of a press he comes down on it, for how long after that it still gives, and how flat it can get. */
const [LANDS, GIVES, FLAT] = [[7.5, 10.5], [9, 14], 2.5] as const
/** Goes down to more than half each time, and never quite away. */
const pressed = (high: number): number => Math.min(high, Math.max(FLAT, high * 0.55))
/** How high it is to be by now. */
const wants = (live: Live): number => (isOn(live, 'pile') ? (live.doing.pile ?? 0) * PAGE : 0)
/** The idles that walk through its place. They wait while it is there. */
export const THROUGH_IT: readonly string[] = ['stroll', 'moonwalk', 'trip']
export const isInWay = (live: Live, { id }: { id: string }): boolean => THROUGH_IT.includes(id) && (live.trials.pile.high > 0 || wants(live) > 0)
const isSitting = ({ scene, swap, press }: Live): boolean => scene === 'compact' && swap === undefined && press !== undefined && press.up === 1 && press.isLeaving !== true
/**
 * Whether something else has its place: one of the two beside him at the bar, his clock where that is on his left as he sleeps, a message
 * from the phone, or his mouse, which he has on his left at the laptop.
 */
const isPlaceTaken = ({ scene, computer, mouse, phone }: Live): boolean =>
  scene === 'bar' || (scene === 'nap' && computerAt(computer).bed(false).clock < 0) || (phone !== undefined && phone.t > 0) || (mouse !== undefined && seatOf(scene, 0) !== -1 && isOnLeft(mouse, computer))
const movePile = (live: Live, isStill: boolean, walksThrough: boolean): void => {
  const { pile } = live.trials
  const high = wants(live)
  if (pile.high === 0 && high === 0) return
  if (high < pile.told) pile.isLess = true
  pile.told = high
  const isAway = isPlaceTaken(live)
  if (isStill) return void Object.assign(pile, { high, risen: isAway ? 0 : RISES, ducked: 0, isLess: false, falls: undefined, rests: 0, from: undefined, give: 0 })
  pile.give = 0
  // Your page lies down on it first.
  if (live.trials.minds?.what === 'page') return
  // He comes down on his laptop, and with that on the pile. What is left of it goes once he is off.
  if (isSitting(live) && pile.risen === RISES) {
    const p = live.press?.p ?? 0
    if (p < LANDS[0]) pile.from = pile.high
    else if (pile.from !== undefined) pile.high = pile.from + (pressed(pile.from) - pile.from) * ease(p, ...LANDS)
    if (p > GIVES[0] && p < GIVES[1]) pile.give = Math.sin(((p - GIVES[0]) / (GIVES[1] - GIVES[0])) * Math.PI)
    return
  }
  delete pile.from
  if (pile.isLess || isAway) {
    if (pile.risen > 0) pile.ducked += 1
    if (pile.ducked < SINKS && pile.risen > 0) return
    // Out of sight it is as high as it should be, and comes up again if that is anything.
    Object.assign(pile, { high, risen: 0, ducked: 0, isLess: false })
    delete pile.falls
  } else if (pile.risen < RISES) pile.risen += 1
  else if (pile.falls !== undefined) {
    pile.falls += 1 / FALLS
    if (pile.falls < 1) return
    pile.high = Math.min(high, pile.high + PAGE)
    pile.rests = RESTS
    delete pile.falls
  } else if (pile.rests > 0) pile.rests -= 1
  else if (pile.high < high && !walksThrough && live.arriving === undefined && live.scene !== 'compact') pile.falls = 0
}
const pileOf = ({ trials: { pile } }: Live): Pile | undefined => {
  const { high, risen, ducked, give, falls } = pile
  if ((high === 0 && falls === undefined) || risen === 0) return undefined
  const [up, down] = [risen / RISES - 1, ducked / SINKS]

  // It comes up a touch too far, and goes as he ducks himself.
  return { high: high - give, drop: (high + 2) * (ducked > 0 ? down * down : -(2.4 * up ** 3 + 1.4 * up ** 2)), give: give / 2, falls }
}

// ---- What he takes notice of ----

/** How many frames late he may be with it: after that nobody would know what it is about. And for how long it is there with less motion. */
const [LATE, STILL] = [90, 60] as const
/** When your page only stands there. */
const STANDS = 6
const LASTS: Readonly<Record<Notice, number>> = { mishap: WINCES, page: SLIPS }
/** He winces once a minute at most, in frames, however many commands fail. The red line is there for each. */
const MINUTE = 1800
const countsOf = ({ written = 0, mishaps = 0 }: Doing): Trials['seen'] => ({ mishap: mishaps, page: written })
/** Takes in what he was just told: whatever there is one more of is due. */
export const hearTrials = (live: Live): void => {
  const { trials, doing } = live
  const counts = countsOf(doing)
  for (const what of Object.keys(counts) as Notice[]) {
    if (counts[what] <= trials.seen[what] || !isOn(live, what)) continue
    if (what === 'mishap') trials.failed = 0
    if (what !== 'mishap' || trials.calm >= MINUTE) trials.due[what] ??= 0
  }
  trials.seen = counts
  // The next one begins with an empty sheet.
  if (doing.isPlanning !== true) trials.plan = 0
}
/** Frames for the red line to go across. */
const REDDENS = 6
/** What there is on his terminal with less motion: the last line it printed is the red one. */
export const STILL_RED = { rounds: [0], by: 1 }
/** Marks a command that failed on his terminal, once that is what he has in front of him. The line goes on up with all the others. */
const redden = (live: Live, isStill: boolean): void => {
  const { trials, shown, scene } = live
  const red = shown?.red
  if (red !== undefined && red.by < 1 && shown !== undefined && shown.t >= printedAt(red.rounds.at(-1) ?? 0)) red.by = Math.min(1, red.by + 1 / REDDENS)
  // Held still there is only the last one, until the next command.
  if (isStill && scene === 'command') delete shown?.red
  if (trials.failed === undefined) return
  trials.failed += 1
  if (trials.failed > LATE) return void delete trials.failed
  if (shown?.act !== 'command' || (isStill && scene === 'command')) return
  const round = roundAt(shown.t, scene !== 'command' || live.finishing !== undefined || live.isResting === true)
  // The one before it may still be in sight.
  shown.red = { rounds: [...(red?.rounds ?? []).filter(one => one !== round).slice(-1), round], by: 0 }
  delete trials.failed
}
/** Whether he can see it: the red line is on its way, or he has a plan in front of him and won't get one. */
const hasSeen = ({ trials, shown }: Live): boolean => shown?.act === 'plan' || (trials.failed === undefined && (shown?.red === undefined || shown.red.by > 0))
/** Whether he only sits at his work or thinks, and has his eyes and hands to himself. */
const isFree = (live: Live): boolean => {
  const { scene, swap, arriving, show, stop, isLookingUp, isChanging, phone } = live

  return (scene === 'ponder' || scene === 'think' || isScreenAct(scene)) && swap === undefined && arriving === undefined && show === undefined && stop === undefined && isLookingUp !== true && isChanging !== true && phone === undefined && !isAtNote(live)
}
const notice = (live: Live, isStill: boolean): void => {
  const { trials } = live
  const { due, minds, pile } = trials
  if (minds !== undefined) {
    minds.t += FRAME
    if (minds.t < (isStill ? STILL * FRAME : LASTS[minds.what])) return
    if (minds.onto !== undefined && !isFull(minds.onto)) pile.high += PAGE
    return void delete trials.minds
  }
  // While he is at his note they wait for him.
  for (const what of isAtNote(live) ? [] : (Object.keys(due) as Notice[])) {
    due[what] = (due[what] ?? 0) + 1
    if ((due[what] ?? 0) > LATE || !isOn(live, what) || (isStill && what === 'mishap')) delete due[what]
  }
  // A command that failed comes before a page, once he can see that it did.
  const what = due.mishap !== undefined ? 'mishap' : due.page !== undefined ? 'page' : undefined
  if (what === undefined || !isFree(live) || (what === 'mishap' && !hasSeen(live))) return
  // The pile may have made room for something, and is on its way up again.
  if (what === 'page' && pile.high > 0 && pile.risen < RISES && !isPlaceTaken(live)) return
  // Whatever silly thing he is at he puts away first.
  if (live.silly !== undefined) return void (live.silly.away ??= 0)
  const isOnto = what === 'page' && pile.high > 0 && pile.risen === RISES
  trials.minds = { what, t: 0, ...(isOnto && { onto: pile.high }) }
  if (what === 'mishap') trials.calm = 0
  delete due[what]
}
/** Whether he has to stay where he is until he is done with it. */
export const isNoticing = ({ trials }: Live): boolean => trials.minds !== undefined
/** The same, or he is busy with the padlock: trying it, or seeing it open. */
export const isTaken = (live: Live): boolean => isNoticing(live) || (isAtLock(live) && isLockMoving(live.shown?.t ?? 0))

// ---- What is on his screen instead ----

type Shows = (live: Live, shown: Shown) => void
/** The moment to draw a page at when nothing may move, for all that he does and for these. */
export const stillPage = (act: Page): number => (act === 'lock' ? STILL_LOCK : act === 'plan' ? STILL_PLAN : 18)
/** The padlock comes down over his screen. If it is there already, he only tries it once more. */
export const locks = (live: Live, show: Shows): void => {
  if (live.shown?.act !== 'lock' || live.shown.t >= OPENS) show(live, { act: 'lock', t: 0 })
  else live.shown.t = Math.min(live.shown.t, AGAIN)
}
const AGAIN = 8
/** Whether he sits in front of it. Once he has got up it is gone. */
const isAtLock = ({ scene, shown }: Live): boolean => shown?.act === 'lock' && (scene === 'lost' || scene === 'think' || scene === 'pause')
/** Whether it stays there while he thinks: until he is let in, and for a moment after that. */
export const keepsLock = (live: Live): boolean => isAtLock(live) && (live.doing.isLocked === true || (live.shown?.t ?? 0) < OPENS + STAYS_OPEN)
/** Whether it has just sprung open, and he has yet to see that. */
export const isOpening = (live: Live): boolean => isAtLock(live) && live.shown !== undefined && live.shown.t >= OPENS && isLockMoving(live.shown.t)
/**
 * What he has the plan in front of him for: he reads up on it, thinks it over and writes it down. For anything else he has his screen as
 * always, and so he does for as long as he has the mouse or the pointer in his hand, or he would be pointing at the plan.
 */
const PLANS: readonly Scene[] = ['read', 'code', 'think', 'pause']
export const isPlanning = (live: Live): boolean => live.doing.isPlanning === true && isOn(live, 'plan') && PLANS.includes(live.scene) && live.mouse === undefined
/** The page that goes with what he does. Thinking over his work has none of its own. */
export const pageFor = (live: Live): Shown | undefined => (isPlanning(live) ? { act: 'plan', t: live.trials.plan } : isScreenAct(live.scene) ? { act: live.scene, t: 0 } : undefined)
/** The plan goes on while he thinks as well, where his screen would wait for him. */
const movePlan = ({ doing, trials, shown, scene, swap, finishing, stop }: Live): void => {
  if (shown?.act !== 'plan' || doing.isPlanning !== true) return
  if (scene === 'think' && swap === undefined && finishing === undefined && stop === undefined) shown.t += FRAME
  trials.plan = shown.t
}
const moveLock = (live: Live, isStill: boolean): void => {
  const { doing, shown, swap } = live
  if (shown?.act !== 'lock' || swap !== undefined) return
  if (!isAtLock(live)) return void delete live.shown
  if (doing.isLocked !== true && shown.t < OPENS) shown.t = isStill ? OPENS + STAYS_OPEN : OPENS
  else if (isLockMoving(shown.t)) shown.t += FRAME
}

// ---- All of them ----

/** Before there is anything of it. */
export const untried = (): Trials => ({ pile: { high: 0, told: 0, risen: RISES, ducked: 0, isLess: false, rests: 0, give: 0 }, seen: { mishap: 0, page: 0 }, due: {}, calm: MINUTE, plan: 0 })
/** Takes in whatever is there already as he is first drawn. If he is only just turning up, the pile comes a page at a time. */
export const beginTrials = (live: Live): void => {
  const { trials, doing, arriving } = live
  const high = arriving === undefined ? wants(live) : 0
  Object.assign(trials.pile, { high, told: high, risen: isPlaceTaken(live) ? 0 : RISES })
  trials.seen = countsOf(doing)
}
/** One frame of all that. `walksThrough` is while he passes the time where the pile would be. */
export const tryOn = (live: Live, isStill: boolean, walksThrough: boolean): void => {
  live.trials.calm += 1
  redden(live, isStill)
  moveLock(live, isStill)
  movePlan(live)
  notice(live, isStill)
  movePile(live, isStill, walksThrough)
}
/** Whether any of it moves, and so there is something new to draw every frame. */
export const isTryingOn = ({ trials: { pile, minds }, shown }: Live): boolean => minds !== undefined || (shown?.act === 'lock' && isLockMoving(shown.t)) || (shown?.red !== undefined && shown.red.by > 0 && shown.red.by < 1) || pile.falls !== undefined || pile.ducked > 0 || (pile.risen > 0 && pile.risen < RISES) || pile.from !== undefined
/** What there is of it to draw. With less motion a page is simply there for a while, and he doesn't nod. */
export const tryingOf = (live: Live, isStill = false): Trying | undefined => {
  const pile = pileOf(live)
  const { minds } = live.trials
  if (minds === undefined || (isStill && minds.what === 'mishap')) return pile && { pile }
  if (minds.what === 'mishap') return { pile, minds: winces(minds.t) }
  const page = { t: isStill ? STANDS : minds.t, onto: minds.onto }

  return { pile, page, minds: isStill ? undefined : nods(minds.t) }
}
