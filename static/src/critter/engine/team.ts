import type { Cut, Doing } from '../types'
import { without } from './clock'
import type { Waits } from './clock'
import { LOOKS, nextLook } from './motion'
import { MOST_HELPERS } from './pixels'

/** The agents that work for him: who is there, where each of them sits and what it looks like, and how each of them ends. */

/**
 * An agent of this conversation, at work or not. It keeps its number if it is woken again. `parent` is the one that started
 * it, or `null` if that was Claude himself, and isn't there as long as nobody has looked that up. `heardAt` is when it was last
 * heard to begin or to end, as `heard` counts.
 */
type Agent = { id: string; number?: number; parent?: string | null; heardAt?: number }
/**
 * One at work. It has a mini of its own unless it sits `with` another's: a tiny one on the laptop of that mini. `isUnplaced` is
 * one that only just began, for as long as it takes to look who started it. `isWoken` is one that began while a message was on
 * its way out: that may bring back a mini that only comes with it.
 */
type AtWork = { id: string; number: number; with?: string; isUnplaced?: true; isWoken?: true }
export type Team = {
  agents: readonly Agent[]
  /** Those at work, the oldest first. */
  working: readonly AtWork[]
  born: number
  /** How many beginnings and ends were heard, and how many that was when this conversation took the last one's place. */
  heard: number
  since: number
  /** Whether one of them is known to start agents itself. Until then nobody has to look up who started whom. */
  isDeep: boolean
  /** Which of the five looks each of the latest goes by, by its number, the latest last, and those whose mini may still be there though they have no work. */
  looks: NonNullable<Doing['looks']>
  lingering: readonly number[]
  /** The latest of them that didn't finish, by number, and how each ended. The older ones are long out of sight. */
  cut: NonNullable<Doing['cut']>
  /** How the last one that ended did. */
  ended?: 'done' | Cut
  /** The workflow that is running, or the last one. */
  swarm?: Swarm
  /** How many messages are on their way out. */
  sending: number
  waits: Waits
}
/**
 * The agents of a workflow. They come and go by the dozen, so only how many began and how many are done is kept, and who of them is
 * `at` work. `runs` has the workflows that run at the same time and count as one, and isn't there after a reload: whichever comes
 * next goes on with it. `number` is the how-manieth it is, and `way` how it looks.
 */
type Swarm = { number: number; way: number; runs?: readonly string[]; at: readonly string[]; begun: number; done: number; isStopped?: boolean }
export const NOBODY: Team = { agents: [], working: [], born: 0, heard: 0, since: 0, isDeep: false, looks: [], lingering: [], cut: [], sending: 0, waits: {} }
/** An agent as it is listed: at work, one that has yet to begin, or how it ended. */
export type Listed = { id: string; name?: string; parent?: string; is: 'working' | 'notYet' | 'done' | Cut }

const REMEMBERED = 24
/** About how long a mini takes to leave: one that is done, one whose work came to nothing, and one that only came for a message. In milliseconds. */
const LEAVES = 1700
const GIVES_OUT = 3200
const VISITS = 6000

const agentOf = ({ agents }: Team, id: string): Agent | undefined => agents.find(one => one.id === id)
const workOf = ({ working }: Team, id: string): AtWork | undefined => working.find(one => one.id === id)
export const isUnplaced = (team: Team, id: string): boolean => workOf(team, id)?.isUnplaced === true
const hasMini = (one: AtWork | undefined): one is AtWork => one !== undefined && one.with === undefined && one.isUnplaced === undefined
/** What the drawing is told of them. */
export const helpersOf = ({ working }: Team): number[] => working.filter(one => hasMini(one) && one.isWoken === undefined).map(({ number }) => number)
export const tinyOf = (team: Team): NonNullable<Doing['tiny']> =>
  team.working.flatMap(({ number, with: host }) => {
    // Whoever it sits with is at work as long as it does.
    const mini = host === undefined ? undefined : workOf(team, host)

    return mini === undefined ? [] : [{ id: number, of: mini.number }]
  })

/** The same with something else known of one of them. */
const known = (team: Team, id: string, more: Partial<Agent>): Team => ({
  ...team,
  agents: agentOf(team, id) === undefined ? [...team.agents, { id, ...more }] : team.agents.map(one => (one.id === id ? { ...one, ...more } : one)),
})
/** The same once everyone listed is known to come from whoever started it. */
const withParents = (team: Team, all: readonly Listed[]): Team => {
  const parents = new Map(all.map(({ id, parent }) => [id, parent ?? null]))
  const agents = team.agents.map(one => ({ ...one, ...(parents.has(one.id) && { parent: parents.get(one.id) ?? null }) }))
  team.agents.forEach(({ id }) => parents.delete(id))

  return { ...team, agents: [...agents, ...[...parents].map(([id, parent]) => ({ id, parent }))] }
}
const numbered = (team: Team, id: string): [team: Team, number: number] => {
  const number = agentOf(team, id)?.number

  return number === undefined ? [{ ...known(team, id, { number: team.born }), born: team.born + 1 }, team.born] : [team, number]
}

// ---- Looks ----

/** The mini of one without work has left by now, or has work again. */
export const stopsLingering = (team: Team, number: number): Team => ({ ...team, lingering: team.lingering.filter(other => other !== number), waits: without(team.waits, `${number} leaves`) })
/** It is still there for a while, and so its look is taken. Only the last few can matter. */
const linger = (team: Team, number: number, ms: number): Team => {
  const left = stopsLingering(team, number)
  const now: Team = { ...left, lingering: [...left.lingering, number], waits: { ...left.waits, [`${number} leaves`]: { ms, then: { is: 'left', number } } } }

  return now.lingering.length > LOOKS ? stopsLingering(now, now.lingering[0] ?? number) : now
}
/** Gives an agent the look it had, or else the first that nobody there has. It keeps it for as long as it is there. */
const withLook = (team: Team, number: number): Team => {
  const { looks, lingering } = team
  const atWork = team.working.filter(hasMini).map(one => one.number)
  const lookOf = (id: number): number | undefined => looks.find(one => one.id === id)?.look
  const had = lookOf(number)
  if (had !== undefined && (atWork.includes(number) || lingering.includes(number))) return team
  const looksOf = (all: readonly number[]): number[] => all.map(other => lookOf(other) ?? 0)
  const look = nextLook(looksOf(atWork), looksOf(lingering.filter(other => !atWork.includes(other))), had)
  // The latest last, and those that are long gone are forgotten.
  const others = looks.filter(({ id }) => id !== number)
  const gone = others.filter(({ id }) => !lingering.includes(id) && !atWork.includes(id))
  const forgotten = gone.slice(0, Math.max(0, gone.length - REMEMBERED))

  return { ...team, looks: [...others.filter(one => !forgotten.includes(one)), { id: number, look }] }
}

// ---- Seats ----

/** The nearest of those it comes from that has a mini, if any is still at work. */
const hostOf = (team: Team, id: string): string | undefined => {
  const been = [id]
  for (let from = agentOf(team, id)?.parent; typeof from === 'string' && !been.includes(from); from = agentOf(team, from)?.parent) {
    if (hasMini(workOf(team, from))) return from
    been.push(from)
  }
  return undefined
}
/** Gives one at work its place: with the mini of the one that started it, or else a mini of its own. */
const seat = (team: Team, { isUnplaced: _, with: __, ...one }: AtWork): Team => {
  const host = hostOf(team, one.id)
  // A look goes by who else is there, so it isn't one of them yet.
  const now = host === undefined ? withLook(team, one.number) : team
  const placed = host === undefined ? one : { ...one, with: host }

  return { ...now, working: workOf(now, one.id) === undefined ? [...now.working, placed] : now.working.map(other => (other.id === one.id ? placed : other)) }
}

// ---- What happens to them ----

/** One was heard to begin or to end, which is newer than any list that was asked for before. */
const hears = (team: Team, id: string): Team => ({ ...known(team, id, { heardAt: team.heard + 1 }), heard: team.heard + 1 })
const joins = (team: Team, id: string): Team => {
  // Until one of them starts agents itself, nobody has to look: it is taken to be Claude's own.
  const isAssumed = !team.isDeep && agentOf(team, id)?.parent === undefined
  const [there, number] = numbered(isAssumed ? known(team, id, { parent: null }) : team, id)
  const now = { ...there, cut: there.cut.filter(one => one.id !== number) }
  if (workOf(now, id) !== undefined) return stopsLingering(now, number)
  const one: AtWork = { id, number, ...(now.sending > 0 && { isWoken: true }) }

  return stopsLingering(agentOf(now, id)?.parent === undefined ? { ...now, working: [...now.working, { ...one, isUnplaced: true }] } : seat(now, one), number)
}
const leaves = (team: Team, id: string, how?: Cut): Team => {
  const one = workOf(team, id)
  if (one === undefined) return team
  const left: Team = { ...team, working: team.working.filter(other => other !== one), ended: how ?? 'done', ...(how !== undefined && { cut: [...team.cut.filter(other => other.id !== one.number), { id: one.number, how }].slice(-REMEMBERED) }) }

  // Those that sat with it and are still at work find another place.
  return left.working.filter(other => other.with === id).reduce(seat, hasMini(one) ? linger(left, one.number, how === undefined ? LEAVES : GIVES_OUT) : left)
}
export const hearsStart = (team: Team, id: string): Team => joins(hears(team, id), id)
export const hearsEnd = (team: Team, id: string, how?: Cut): Team => leavesSwarm(leaves(hears(team, id), id, how), id, how)

// ---- Workflows ----

const leavesSwarm = (team: Team, id: string, how?: Cut): Team => {
  const { swarm } = team
  if (swarm?.at.includes(id) !== true) return team

  return { ...team, swarm: { ...swarm, at: swarm.at.filter(other => other !== id), done: swarm.done + (how === undefined ? 1 : 0), isStopped: how === 'stopped' } }
}
/** Whether an agent of this run begins another swarm: nobody of the last one is at work, and it isn't another part of the same. */
export const isNewSwarm = ({ swarm }: Team, run: string): boolean => swarm === undefined || (swarm.at.length === 0 && swarm.runs?.includes(run) === false)
/** One of them is part of a workflow. That may only be heard once it is at work, or even done. */
export const joinsSwarm = (team: Team, id: string, run: string, way: number): Team => {
  const last = team.swarm
  const swarm: Swarm = last === undefined || isNewSwarm(team, run) ? { number: (last?.number ?? 0) + 1, way, at: [], begun: 0, done: 0 } : last
  if (swarm.at.includes(id)) return team
  const { runs = [] } = swarm
  const now: Team = { ...team, swarm: { ...swarm, runs: runs.includes(run) ? runs : [...runs, run], at: [...swarm.at, id], begun: swarm.begun + 1, isStopped: false } }
  const number = agentOf(team, id)?.number
  const isOver = number !== undefined && workOf(team, id) === undefined

  return isOver ? leavesSwarm(now, id, team.cut.find(one => one.id === number)?.how) : now
}
/** What the drawing is told of it, once there are more than fit beside him. */
export const swarmOf = ({ swarm }: Team): Doing['swarm'] =>
  swarm === undefined || swarm.begun <= MOST_HELPERS
    ? undefined
    : { run: swarm.number, done: swarm.done, way: swarm.way, ...(swarm.at.length === 0 && { over: swarm.isStopped === true ? 'stopped' : 'done' }) }
/** After a reload nobody knows any more who was part of it, but how far it was. */
export const swarmAgain = (last: Doing['swarm']): Pick<Team, 'swarm'> =>
  last === undefined ? {} : { swarm: { number: last.run, way: last.way, at: [], begun: MOST_HELPERS + 1 + last.done, done: last.done, isStopped: true, ...(last.over !== undefined && { runs: [] }) } }
/** One of them starts agents, so from now on it matters who starts one. */
export const startsAgents = (team: Team): Team => (team.isDeep ? team : { ...team, isDeep: true })
/** It was looked up who started this one, so that it gets its place. One that isn't listed is taken to be Claude's own. */
export const places = (team: Team, id: string, all: readonly Listed[]): Team => {
  const now = withParents(team, all)
  const sure = agentOf(now, id)?.parent === undefined ? known(now, id, { parent: null }) : now
  const one = workOf(sure, id)

  return one?.isUnplaced ? seat(sure, one) : sure
}
/** They were counted, for one that ended without a word or was already at work. `asOf` is how much was heard when the list was asked for. */
export const recounts = (team: Team, all: readonly Listed[], asOf: number): Team => {
  if (asOf < team.since) return team
  const heard = new Map(team.agents.map(({ id, heardAt }) => [id, heardAt]))

  return all.reduce((now, { id, is }) => {
    const heardAt = heard.get(id)
    // What was heard of it since is newer than the list, and an end that was heard is an end, whatever is listed.
    if (is === 'notYet' || (heardAt ?? 0) > asOf || (is === 'working' && heardAt !== undefined)) return now

    // It may be in the middle of starting one.
    return is === 'working' ? joins(startsAgents(now), id) : leaves(now, id, is === 'done' ? undefined : is)
  }, withParents(team, all))
}

/** A message goes out, to one of them or to somebody else. */
export const sends = (team: Team): Team => ({ ...team, sending: team.sending + 1 })
/** It is there, or came to nothing. */
export const stopsSending = (team: Team): Team => (team.sending > 1 ? { ...team, sending: team.sending - 1 } : { ...team, sending: 0, working: team.working.map(({ isWoken: _, ...one }) => one) })
/** Which of them it went to, by its number, if any goes by that id or name. For an agent of an agent it goes to the mini that one sits with. */
export const reads = (team: Team, to: string, all: readonly Listed[]): [team: Team, number?: number] => {
  const now = withParents(team, all)
  const whom = all.find(({ id }) => id === to) ?? all.findLast(({ name }) => name === to)
  if (whom === undefined) return [now]
  const host = hasMini(workOf(now, whom.id)) ? undefined : (workOf(now, whom.id)?.with ?? hostOf(now, whom.id))
  const mine = all.find(({ id }) => id === host)?.id ?? whom.id
  const [there, number] = numbered(now, mine)

  // One that has no work comes back for a moment, to read it.
  return [workOf(there, mine) === undefined ? linger(withLook(there, number), number, VISITS) : there, number]
}

/** Another conversation has taken this one's place, with agents of its own. They may be on its list as well, and keep their numbers. */
export const startsOver = (team: Team): Team => ({
  ...team,
  agents: team.agents.flatMap(({ id, number }) => (number === undefined ? [] : [{ id, number }])),
  working: [],
  // Any list that was asked for before is of the last one.
  heard: team.heard + 1,
  since: team.heard + 1,
  isDeep: false,
  lingering: [],
  cut: [],
  waits: {},
  // The next is another, whatever it is part of.
  ...(team.swarm && { swarm: { ...team.swarm, runs: [], at: [], isStopped: true } }),
})
