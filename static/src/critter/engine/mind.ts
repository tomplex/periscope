import type { Act, Dials, Doing, Mail, OwnWork } from '../types'
import { addsTheirs, endsOne, forgetsAll, goesByList, NOTHING_ASIDE, startsOne, stateOf } from './aside'
import type { Aside } from './aside'
import type { Waits } from './clock'
import { asks, begins, ends, getsStuck, getsThrough, isFlagged, isLost, isUpToYou, mayGetThrough, OPEN_LINE, stopsAsking, triesAgain } from './line'
import type { Line } from './line'
import { DIALS, setTo, sillyChance, tenthsOf } from './dials'
import { DUCK, FRAME_MS, LINGER } from './motion'
import { MOUSE } from './mouse'
import type { News } from './news'
import { isTicked, pickPlace } from './repertoire'
import type { Chosen } from './repertoire'
import { COMPUTER, computerAt, isScreenAct } from './scenes'
import { hearsEnd, hearsStart, helpersOf, isNewSwarm, joinsSwarm, NOBODY, places, reads, recounts, sends, startsAgents, startsOver, stopsLingering, stopsSending, swarmAgain, swarmOf, tinyOf } from './team'
import type { Team } from './team'
import { SWARM } from './swarm'
import { maybeSilly, sillyFor } from './thoughts'
import { pagesFor } from './trials'

/**
 * What he knows, and what he makes of it. `hear` takes in whatever happens and `doingOf` is what he does then. Everything he
 * knows is plain data, and nothing in here asks for anything: what has to be looked up, the time, what is ticked and chance
 * all come from outside. So the same news always comes to the same thing.
 */
export type Mind = {
  /** What Claude itself is doing or, once it is done, how he sits there after it; `team` only while it waits on its agents with nothing of its own to do. */
  main: Act
  isInTurn: boolean
  /** Whether he has sat down to work yet in this response. Until then he thinks on his feet. */
  isAtDesk: boolean
  /** Claude's tools that are still running, as far as he knows, oldest first, and what it is writing or thinking meanwhile. */
  tools: readonly { id: string; act: Act }[]
  writes?: Act
  /** The compactions of his own conversation now going on, and whether the last one worked. */
  compactions: readonly number[]
  isCompacted?: boolean

  /**
   * How the next response comes about. `isCarryingOn` is one after an agent reported back, rather than one that answers a new
   * message, and `isByLetter` one that answers a letter from another session. `isByItself` is one that nobody has written
   * anything for: a loop or a reminder went off, or something that is being watched has news. He carries on then as well.
   */
  next: { isCarryingOn: boolean; isByItself: boolean; isByLetter: boolean }
  /** The same for this one, and there is nothing to celebrate in it. */
  isUnasked: boolean
  /** The agents and commands he started in such a response, by id. That one of them is done is no more than news either. */
  byTheWay: readonly string[]
  /** When the last response ended, and whether it was cut short. */
  endedAt?: number
  wasCutShort: boolean
  /**
   * Whether this one is over because someone said no to a permission. Claude Code says it ended like any other. He is on his feet at
   * once then, unless anyone is still working for him.
   */
  wasToldNo: boolean
  /**
   * Whether the last one was answered with agents still at work, so that he has yet to celebrate it, once they are done as
   * well. Or there was news before he was up to do so, and he does it after that.
   */
  isOwed: boolean
  /**
   * If he only celebrates answers that took long: how many seconds this one has taken so far, as far as that matters, and what he
   * waits for to know more. It goes on while his agents are at work, and in the next response if one of them reports back there.
   * Without it there is no telling. `isQuick` is whether it was over too soon.
   */
  took?: number
  lasts: Waits
  isQuick: boolean

  /** The last work he did himself, kept from one response to the next. Watching his agents isn't any. */
  task: OwnWork | null
  /** Which computer he has, and the one he had for the last response. */
  computer: number
  before: number
  /** Which way he uses the mouse and the keyboard, or did the last time, and whether he has this response. It is the same for all of it. */
  mouse?: number
  isAtMouse: boolean
  /** What he did last, and which silly thing he is to do in this think, if any and if it lasts. */
  last: Act
  silly?: number
  /** The working word Claude Code shows in a terminal just now, such as `Juggling`. The desktop app has none. */
  word?: string
  /** Short things that happen once and play over whatever he does, each numbered by its kind so that none plays twice. */
  moments: readonly Moment[]
  /** Which copy of him this is. Loaded afresh there is a new one, while the last is still in the middle of what it went round. */
  copy: number
  /** What is being tried out, and only there if it is ticked: how many pages the conversation comes to by now, and whether Claude plans. */
  pile: number
  isPlanning: boolean

  team: Team
  line: Line
  aside: Aside
  /** How many loops and reminders wait: those that go off once, and those that do so again and again. */
  planned: { once: number; often: number }
}
/** Those of which he is only told how many there were so far, and by which name. A reload goes on counting from there. */
const COUNTED = [
  // Something that is being watched has news.
  ['news', 'news'],
  // A loop or a reminder went off, and there was a note about it.
  ['goesOff', 'calls'],
  // The person has written from somewhere else, and there is nothing else going on.
  ['ping', 'pings'],
  // Being tried out: you wrote something while he works, and a command failed.
  ['page', 'written'],
  ['mishap', 'mishaps'],
] as const
type Happening = { is: 'message'; way: Mail['way']; to?: number } | { is: (typeof COUNTED)[number][0] }
export type Moment = { id: number } & Happening
const BY_MESSAGE = { isCarryingOn: false, isByItself: false, isByLetter: false }
export const AT_FIRST: Mind = {
  main: 'idle',
  isInTurn: false,
  isAtDesk: false,
  tools: [],
  compactions: [],
  next: BY_MESSAGE,
  isUnasked: false,
  byTheWay: [],
  wasCutShort: false,
  wasToldNo: false,
  isOwed: false,
  lasts: {},
  isQuick: false,
  task: null,
  computer: 0,
  before: 0,
  isAtMouse: false,
  last: 'idle',
  moments: [],
  copy: 0,
  pile: 0,
  isPlanning: false,
  team: NOBODY,
  line: OPEN_LINE,
  aside: NOTHING_ASIDE,
  planned: { once: 0, often: 0 },
}

// ---- What he does ----

const isAnyoneAtWork = ({ team }: Mind): boolean => team.working.length > 0
/** What comes before anything Claude itself is doing: the first of these that is so. Whatever else is to take his place is one more line. */
const FIRST: readonly (readonly [act: Act, isSo: (mind: Mind) => boolean])[] = [
  ['compact', ({ compactions }) => compactions.length > 0],
  ['spent', mind => mind.line.spent !== undefined && !isAnyoneAtWork(mind)],
  // His agents go on beside him meanwhile.
  ['shielded', ({ line }) => line.shield === 'down'],
  ['stuck', ({ line }) => line.isStuck],
  // Before any agent has started, he is still writing out what they should do.
  ['reply', mind => mind.main === 'team' && !isAnyoneAtWork(mind)],
]
export const actOf = (mind: Mind): Act => FIRST.find(([, isSo]) => isSo(mind))?.[0] ?? mind.main

/** Whether a loop or a reminder waits. */
const isPlanned = ({ planned: { once, often } }: Mind): boolean => once + often > 0
/** One of them goes off. Which one isn't said: one of those that come again if there is any, and those stay. The list at the end of the response puts it right. */
const goesOff = (mind: Mind): Mind => {
  const { once, often } = mind.planned

  return isPlanned(mind) ? { ...happens(mind, { is: 'goesOff' }), planned: { once: often > 0 ? once : once - 1, often } } : mind
}

const thinking = ({ isAtDesk }: Mind): Act => (isAtDesk ? 'think' : 'ponder')
/** What is left for him when something ends: a tool of his own first, then what he is writing, and only then his agents. */
const whatIsLeft = (mind: Mind): Act => {
  const acts = mind.tools.map(({ act }) => act)

  return acts.findLast(act => act !== 'team') ?? mind.writes ?? acts.at(-1) ?? (mind.isInTurn ? thinking(mind) : isAnyoneAtWork(mind) ? 'team' : 'idle')
}

/** What he is told, which is all that his drawing goes by. */
export const doingOf = (mind: Mind): Doing => {
  const { task, computer, isCompacted, moments, silly, copy, team, line, aside } = mind
  const [shell, watch] = [stateOf(aside, 'command'), stateOf(aside, 'watch')]
  const mail = moments.flatMap(one => (one.is === 'message' ? [{ id: one.id, way: one.way, ...(one.to !== undefined && { to: one.to }) }] : []))
  const counts = COUNTED.map(([kind, name]) => [name, moments.findLast(({ is }) => is === kind)?.id] as const).filter(([, many]) => many !== undefined)
  const tiny = tinyOf(team)
  const swarm = swarmOf(team)

  return {
    act: actOf(mind),
    task,
    computer,
    helpers: helpersOf(team),
    born: team.born,
    ...(team.cut.length > 0 && { cut: team.cut }),
    ...(shell !== undefined && { shell }),
    ...(watch !== undefined && { watch }),
    ...(isCompacted !== undefined && { isCompacted }),
    ...(mail.length > 0 && { mail }),
    ...(team.looks.length > 0 && { looks: team.looks }),
    ...Object.fromEntries(counts),
    ...(mind.wasToldNo && !mind.isInTurn && { isToldNo: true as const }),
    ...(silly !== undefined && { silly }),
    ...(mind.isQuick && actOf(mind) === 'done' && { isQuick: true as const }),
    ...(line.spent !== undefined && { spent: line.spent }),
    ...(copy > 0 && { copy }),
    ...(tiny.length > 0 && { tiny }),
    ...(swarm !== undefined && { swarm }),
    ...(isPlanned(mind) && { note: true as const }),
    ...(mind.mouse !== undefined && { mouse: mind.mouse }),
    ...(mind.pile > 0 && { pile: mind.pile }),
    ...(line.isLocked === true && { isLocked: true }),
    ...(mind.isPlanning && { isPlanning: true }),
  }
}
/** All that he waits for meanwhile. */
export const waitsOf = ({ team, line, aside, lasts }: Mind): readonly Waits[] => [line.waits, team.waits, aside.waits, lasts]
/** Whether anything goes on, so that a terminal's classic layout has him, and whether the last of it was cut short. */
export const isBusy = (mind: Mind): boolean => mind.isInTurn || isAnyoneAtWork(mind) || mind.compactions.length > 0
export const wasStopped = ({ wasCutShort, team }: Mind): boolean => wasCutShort || team.ended === 'stopped'

// ---- What he makes of it ----

/** What comes from outside: which of the things he can do are ticked, how he is timed, chance, and whether he is in a terminal, where he is too small for some. */
export type Given = { chosen: Chosen; dials?: Dials; random: () => number; isInTerminal?: boolean }

/** One of those that are ticked, and never the same as the last time if there is another. */
const anotherComputer = (before: number, { chosen, random }: Given): number => pickPlace(COMPUTER, chosen, computerAt(before).id, undefined, random) ?? before
/** He sits down, and from then on he thinks at his desk. If the computer he was to have has been unticked while he was on his feet, he has another. */
const sitsDown = (mind: Mind, given: Given): Mind => {
  if (mind.isAtDesk) return mind
  const isThere = isTicked(COMPUTER, computerAt(mind.computer), given.chosen)

  return { ...mind, isAtDesk: true, main: mind.main === 'ponder' ? 'think' : mind.main, ...(mind.writes === 'ponder' && { writes: 'think' as const }), computer: isThere ? mind.computer : anotherComputer(mind.before, given) }
}
/** Another way to use the mouse and the keyboard than the last time, for all of this response. */
const takesMouse = (mind: Mind, { chosen, random, isInTerminal }: Given): Mind =>
  mind.isAtMouse ? mind : { ...mind, isAtMouse: true, mouse: pickPlace(MOUSE, chosen, MOUSE.turns[mind.mouse ?? -1]?.id, ({ isInApp }) => isInTerminal !== true || isInApp !== true, random) ?? 0 }
/** What comes of what he does now, whatever the news was. */
const settles = (mind: Mind, given: Given): Mind => {
  const act = actOf(mind)
  const isWork = isScreenAct(act)
  let now = isWork || act === 'lost' || act === 'shielded' ? sitsDown(mind, given) : mind
  // Out of usage he falls asleep wherever he was, and the next message finds him somewhere else.
  if (act === 'spent' && now.isAtDesk) now = { ...now, isAtDesk: false, line: { ...now.line, ...(now.line.spent && { spent: { ...now.line.spent, isAtDesk: true } }) } }
  if (isWork && act !== 'team' && act !== 'stuck' && act !== now.task) now = { ...now, task: act }
  if (act === 'mouse') now = takesMouse(now, given)
  // Now and then a think is a silly one. In a terminal its working word says which, if it goes with one, and otherwise it is any of them.
  if (act !== now.last) now = { ...now, last: act, silly: act === 'think' || act === 'ponder' ? maybeSilly(sillyChance(given.dials ?? {}), act, now.word, given.chosen, given.random) : undefined }

  return now
}

/** How many messages are kept. Of those that are only counted the last one says it all. */
const KEPT = 8
const happens = (mind: Mind, moment: Happening): Mind => {
  const alike = mind.moments.filter(({ is }) => is === moment.is)
  const others = mind.moments.filter(({ is }) => is !== moment.is)

  return { ...mind, moments: [...others, ...[...alike, { ...moment, id: (alike.at(-1)?.id ?? 0) + 1 }].slice(moment.is === 'message' ? -KEPT : -1)] }
}
/** A message has gone out or come in. He sits down to it. */
const posts = (mind: Mind, given: Given, way: Mail['way'], to?: number): Mind => (mind.isInTurn ? sitsDown(happens(mind, { is: 'message', way, ...(to !== undefined && { to }) }), given) : mind)
/** With his hands full he takes in no letter: out of usage, or with the conversation being compacted. */
const isFree = ({ line, compactions }: Mind): boolean => line.spent === undefined && compactions.length === 0

const withLine = (mind: Mind, line: Line): Mind => (line === mind.line ? mind : { ...mind, line })
const withAside = (mind: Mind, aside: Aside): Mind => (aside === mind.aside ? mind : { ...mind, aside })

/** The lengths there are to pick from, in seconds. */
const LENGTHS = DIALS.cheer.steps.flatMap(([is]) => (typeof is === 'number' ? is : []))
const UNCOUNTED: Pick<Mind, 'took' | 'lasts'> = { took: undefined, lasts: AT_FIRST.lasts }
/** Counts on from so many seconds, until the next of those is reached. */
const countsFrom = (took: number): Pick<Mind, 'took' | 'lasts'> => {
  const next = LENGTHS.find(length => length > took)

  return { took, lasts: next === undefined ? {} : { 'it takes long': { ms: (next - took) * 1000, then: { is: 'takesLong', seconds: next } } } }
}
/** Whether an answer that is over now was too quick to celebrate. */
const isTooQuick = ({ took }: Mind, { dials = {} }: Given): boolean => took !== undefined && took < Number(setTo('cheer', dials))

/** Something has changed about his agents. */
const withTeam = (mind: Mind, team: Team, given: Given): Mind => {
  if (team === mind.team) return mind
  const were = new Set(mind.team.working.map(({ id }) => id))
  const now = { ...mind, team }
  if (team.working.some(({ id }) => !were.has(id))) {
    // With anyone working for him he is at his desk, whatever he was doing when they started.
    const there = sitsDown(now, given)

    return !there.isInTurn || (there.tools.length > 0 && whatIsLeft(there) === 'team') ? { ...there, main: 'team' } : there
  }
  if (were.size === 0 || isAnyoneAtWork(now) || mind.main !== 'team') return now
  // The last of them is done.
  if (mind.isInTurn) return { ...now, main: thinking(mind) }
  const isAllWell = mind.isOwed && team.ended === 'done' && mind.compactions.length === 0

  return { ...now, isOwed: false, isQuick: isTooQuick(mind, given), main: isAllWell ? 'done' : mind.isUnasked || (team.ended === 'stopped' && mind.wasCutShort) ? 'pause' : 'idle' }
}

/** How long after the end of a response he is up to celebrate it, in milliseconds. */
const GETS_UP = LINGER * 100 + DUCK * FRAME_MS
/** A new response this soon after the last one was already waiting to cut in, in milliseconds: nobody types that fast. */
const CUTS_IN = 2500
/**
 * Whether he sits down at once in the next response, with nothing to think about on his feet: he stays at his desk while anyone
 * is working for him, new message or not, and there is none if it begins by itself, unless he is out of usage and asleep.
 */
const sitsAtOnce = (mind: Mind): boolean => isAnyoneAtWork(mind) || (mind.next.isByItself && mind.line.spent === undefined)
const mayCelebrateYet = ({ next, main }: Mind): boolean => next.isByItself && main === 'done'
const maySitOn = (mind: Mind): boolean => mind.isAtDesk && !mind.next.isCarryingOn && !sitsAtOnce(mind)
/** Whether it matters how soon after the last one the next response begins. */
export const isTimeAsked = (mind: Mind): boolean => mayCelebrateYet(mind) || maySitOn(mind)
const beginsResponse = (mind: Mind, at: number | undefined, given: Given): Mind => {
  const { next, computer } = mind
  const isWithin = (ms: number): boolean => at !== undefined && mind.endedAt !== undefined && at - mind.endedAt < ms
  // A new message interrupts what he was doing, or follows an interruption he is still sitting at his desk after, as he does for as long as it takes with a shield there.
  const isInterrupting = maySitOn(mind) && (mind.line.shield === 'down' || isWithin(mind.wasCutShort ? tenthsOf('pause', given.dials ?? {}) * 100 : CUTS_IN))
  const now: Mind = {
    ...mind,
    isInTurn: true,
    tools: [],
    writes: undefined,
    compactions: [],
    next: BY_MESSAGE,
    isUnasked: next.isByItself,
    isOwed: next.isByItself && (mind.isOwed || (mayCelebrateYet(mind) && isWithin(GETS_UP))),
    wasToldNo: false,
    team: { ...mind.team, ended: undefined },
    line: begins(mind.line, !next.isCarryingOn),
  }
  // An agent that reports back is still the same job, and so is what he has yet to celebrate.
  const isSameJob = now.isOwed || (next.isCarryingOn && !next.isByItself)
  const counts = isSameJob ? {} : given.dials?.cheer === undefined ? UNCOUNTED : countsFrom(0)
  // One computer for the whole response, and never the one he had last. But he stays at his desk when an agent reports back,
  // and when he is interrupted there: it is still the same job.
  const there = sitsAtOnce(mind) ? sitsDown(now, given) : next.isCarryingOn || isInterrupting ? now : { ...now, isAtDesk: false, isAtMouse: false, before: computer, computer: anotherComputer(computer, given) }
  const thinks = { ...there, ...counts, main: thinking(there) }

  // A letter he reads at that computer, rather than think about it on his feet.
  return next.isByLetter ? posts(thinks, given, 'in') : thinks
}
const endsResponse = (mind: Mind, how: 'answer' | 'refusal' | 'error' | 'aborted', given: Given): Mind => {
  const wasCutShort = how !== 'answer' || mind.wasToldNo
  const isAllWell = !wasCutShort && (!mind.isUnasked || mind.isOwed)
  // Whoever said no has nothing to wait for him to do. With agents still at work he stays to keep an eye on them all the same.
  const wasToldNo = mind.wasToldNo && !isAnyoneAtWork(mind)
  // After mere news he sits on for a while, as there may be more.
  const main = isAnyoneAtWork(mind) ? 'team' : wasToldNo ? 'idle' : isAllWell ? 'done' : how === 'error' && isLost(mind.line) ? 'lost' : mind.isAtDesk ? 'pause' : 'idle'

  return { ...mind, main, isInTurn: false, tools: [], writes: undefined, compactions: [], wasCutShort, wasToldNo, isAtDesk: mind.isAtDesk && !wasToldNo, isOwed: isAllWell && isAnyoneAtWork(mind), isQuick: isTooQuick(mind, given), line: ends(mind.line, wasCutShort, how === 'refusal') }
}

const takesIn = (mind: Mind, news: News, given: Given): Mind => {
  switch (news.is) {
    // ---- A response ----
    case 'asked': {
      const { by, over } = news
      const was = by === 'schedule' ? goesOff(mind) : by === 'phone' && !news.isMeanwhile ? happens(mind, { is: 'ping' }) : mind
      const now = { ...was, byTheWay: mind.byTheWay.filter(id => !over.includes(id)) }
      // A session that begins with something scheduled was only opened for it, so there it is as good as a message.
      const isByItself = by === 'schedule' ? mind.endedAt !== undefined : by === 'note' && (news.isOngoing || (over.length > 0 && over.every(id => mind.byTheWay.includes(id))))
      // Somebody has written in the middle of it, or something has ended, and Claude answers that as well. It may only just be coming up.
      if (news.isMeanwhile) return isByItself ? now : { ...now, isUnasked: false, next: { ...now.next, isByItself: false } }

      // A note from an agent of his own is still the same job, however it was handed in.
      const isNews = by === 'note' && news.isOngoing && stateOf(mind.aside, 'watch') === 'running'

      return { ...(isNews ? happens(now, { is: 'news' }) : now), next: { isCarryingOn: isByItself || by === 'note' || by === 'agent', isByItself, isByLetter: by === 'session' && isFree(mind) } }
    }
    // He is busy from now on, however long it takes to hear what time it is.
    case 'comesUp':
      return { ...mind, isInTurn: true }
    case 'begins':
      return beginsResponse(mind, news.at, given)
    case 'ends':
      return endsResponse(mind, news.how, given)
    case 'endedAt':
      return { ...mind, endedAt: news.at }
    case 'flagged':
      return mind.isInTurn ? withLine(mind, isFlagged(mind.line)) : mind
    case 'waitsForYou':
      return withLine(mind, isUpToYou(mind.line))
    case 'takesLong':
      return { ...mind, ...countsFrom(news.seconds) }
    case 'toldNo':
      return { ...mind, wasToldNo: true }
    // Nothing of the last conversation goes on, but for what runs beside him, and agents that are on the list of this one as well.
    case 'startsOver': {
      const { computer, before, mouse, task, last, silly, word, moments, isCompacted, endedAt, copy, team, line, aside, planned } = mind

      return { ...AT_FIRST, computer, before, mouse, task, last, silly, word, moments, isCompacted, endedAt, copy, team: startsOver(team), line: { ...OPEN_LINE, spent: line.spent }, aside, planned }
    }
    // He picks up where he was, but counts his agents afresh.
    case 'reloaded': {
      const { task, computer, mouse, born, mail = [], spent, copy = 0, pile = 0, isPlanning = false, isLocked } = news.last
      const moments: Moment[] = [...mail.map(one => ({ is: 'message' as const, ...one })), ...COUNTED.map(([is, name]) => ({ is, id: news.last[name] ?? 0 })).filter(({ id }) => id > 0)]

      // What an older version left there may still be the bars, which are no work of his.
      // How many wait he only hears at the end of the next response, but that something does is known.
      return { ...mind, computer, before: computer, mouse, moments, copy: copy + 1, pile, isPlanning, planned: { once: 0, often: news.last.note === true ? 1 : 0 }, task: mind.task ?? ((task as Act | null) === 'team' ? null : task), team: { ...mind.team, born: Math.max(mind.team.born, born), ...(mind.team.swarm === undefined && swarmAgain(news.last.swarm)) }, line: { ...mind.line, spent: mind.line.spent ?? spent, ...(isLocked === true && { isLocked }), ...(news.last.act === 'shielded' && { shield: 'down' }) } }
    }

    // ---- His own work ----
    case 'asks': {
      // Every tool Claude called has answered by now, or it couldn't go on. And it is known already that a response is under way, unless he was reloaded partway through.
      // Nor is it over, if someone said no to something and Claude goes on all the same.
      const now = { ...mind, isInTurn: true, wasToldNo: false, tools: [], writes: undefined, line: asks(mind.line) }

      return { ...now, main: whatIsLeft(now) }
    }
    case 'answered': {
      const now = { ...mind, writes: undefined, line: stopsAsking(mind.line) }

      // A tool can start before he has finished writing, and then it is all that is left.
      return now.tools.length > 0 ? { ...now, main: whatIsLeft(now) } : now
    }
    case 'thinks':
    case 'writes': {
      if (!mind.isInTurn) return mind
      // Calling an agent starts with writing out what it should do, whoever else is at work already.
      const act = news.is === 'thinks' ? thinking(mind) : news.act === 'team' ? 'reply' : news.act
      const now = mind.writes === act && mind.main === act ? mind : { ...mind, writes: act, main: act }

      // One he doesn't follow counts as running until Claude goes on, in case it takes longer than the others.
      return news.is === 'writes' && news.id !== undefined ? { ...now, tools: [...now.tools, { id: news.id, act: news.act }] } : now
    }
    case 'tool': {
      const now = { ...mind, tools: [...mind.tools, { id: news.id, act: news.act }] }

      // Waiting on an agent never comes before something he is doing himself.
      return { ...now, main: news.act === 'team' ? whatIsLeft(now) : news.act }
    }
    case 'toolOver': {
      const now = { ...mind, tools: mind.tools.filter(({ id }) => id !== news.id) }

      // One that only ends after its response was stopped changes nothing any more.
      return now.tools.length < mind.tools.length ? { ...now, main: whatIsLeft(now) } : mind
    }
    case 'started':
      return mind.isUnasked ? { ...mind, byTheWay: [...mind.byTheWay, ...news.ids] } : mind
    case 'compacts':
      // Whatever the last response left him with is over by now, so that he doesn't celebrate it again afterwards.
      return { ...mind, main: mind.isInTurn || mind.main === 'team' ? mind.main : 'idle', compactions: [...mind.compactions, news.id], isCompacted: false, line: { ...mind.line, shield: undefined } }
    case 'compacted':
      return { ...mind, compactions: mind.compactions.filter(id => id !== news.id), isCompacted: news.isDone ?? mind.isCompacted, pile: news.isDone === true ? 0 : mind.pile }
    // Each response has a word of its own, which may only be known once he has begun to think. He does nothing silly for a
    // while then, so there is time to change it.
    case 'word':
      return news.word === mind.word ? mind : { ...mind, word: news.word, silly: mind.silly === undefined ? undefined : sillyFor(mind.last, news.word, given.chosen, given.random) }

    // ---- Getting through ----
    case 'triesAgain':
      return withLine(mind, triesAgain(mind.line))
    case 'stuck':
      return withLine(mind, getsStuck(mind.line))
    case 'maybeThrough':
      return mind.isInTurn ? withLine(mind, mayGetThrough(mind.line)) : mind
    case 'through':
      return mind.isInTurn ? withLine(mind, getsThrough(mind.line)) : mind
    case 'failed':
      return { ...mind, line: { ...mind.line, failure: news.why } }
    case 'usage':
      // Whatever the last response left him with is long over once he is up again.
      return { ...mind, main: mind.isInTurn || isAnyoneAtWork(mind) ? mind.main : 'idle', line: { ...mind.line, spent: news.spent } }

    // ---- His agents ----
    case 'agentBegan':
      return withTeam(mind, hearsStart(mind.team, news.id), given)
    case 'agentEnded':
      return withTeam(mind, hearsEnd(mind.team, news.id, news.how), given)
    case 'inSwarm': {
      const { swarm } = mind.team
      const way = isNewSwarm(mind.team, news.run) ? (pickPlace(SWARM, given.chosen, SWARM.turns[swarm?.way ?? -1]?.id, undefined, given.random) ?? 0) : 0

      return { ...mind, team: joinsSwarm(mind.team, news.id, news.run, way) }
    }
    case 'startsAgents':
      return { ...mind, team: startsAgents(mind.team) }
    case 'placed':
      return { ...mind, team: places(mind.team, news.id, news.all) }
    case 'counted':
      return withTeam(mind, recounts(mind.team, news.all, news.asOf), given)
    case 'left':
      return { ...mind, team: stopsLingering(mind.team, news.number) }

    // ---- Messages ----
    case 'sends':
      return { ...mind, team: sends(mind.team) }
    // It went to one of his own agents or, if none goes by that id or name, to another session.
    case 'sent': {
      const team = stopsSending(mind.team)
      if (news.to === undefined) return { ...mind, team }
      const [now, number] = reads(team, news.to, news.all)

      return posts({ ...mind, team: now }, given, 'out', number)
    }
    case 'letter':
      return news.way === 'out' || isFree(mind) ? posts(mind, given, news.way) : mind

    // ---- What is left running beside him ----
    case 'leftRunning':
      return withAside(mind, startsOne(mind.aside, news.one, news.lasts))
    case 'theirs':
      return withAside(mind, addsTheirs(mind.aside, news.id))
    case 'listed':
      return withAside(mind, goesByList(mind.aside, news.all))
    case 'over':
      return withAside(mind, endsOne(mind.aside, news.id, news.how))
    case 'forgotten':
      return withAside(mind, forgetsAll(mind.aside, news.kind))

    // ---- What waits for its time ----
    case 'planned': {
      const { once, often } = news

      return once === mind.planned.once && often === mind.planned.often ? mind : { ...mind, planned: { once, often } }
    }

    // ---- What is being tried out ----
    case 'fills': {
      const pile = pagesFor(news.full)

      // While it is being compacted there is no telling.
      return pile === mind.pile || mind.compactions.length > 0 ? mind : { ...mind, pile }
    }
    case 'page':
    case 'mishap':
      return mind.isInTurn ? happens(mind, { is: news.is }) : mind
    case 'planMode':
      return news.isPlanning === mind.isPlanning ? mind : { ...mind, isPlanning: news.isPlanning }
  }
}
/** Takes in what has happened. If the very same mind comes back, nothing has changed. Another one may still know just the same. */
export const hear = (mind: Mind, news: News, given: Given): Mind => {
  const now = takesIn(mind, news, given)

  return now === mind ? mind : settles(now, given)
}
