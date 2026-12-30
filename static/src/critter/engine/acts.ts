import type { Act } from '../types'

/** The desktop app's own tool for writing to another session. */
export const TO_SESSION = 'mcp__ccd_session_mgmt__send_message'
/**
 * The tools he follows from start to finish: the ones that can take long or leave something running, and that one.
 * Claude Code treats a tool that a mod listens to differently: a web search can't move to the background any more, for
 * one. So he leaves all others alone, and only goes by the name Claude calls them by.
 */
export const FOLLOWED = /^(Bash|PowerShell|Monitor|TaskStop|Agent|Task|Workflow|mcp__ccd_session_mgmt__send_message)$/

/** Those of them that start an agent. */
export const STARTS_AGENTS = /^(Agent|Task)$/

/** Housekeeping that shows nothing worth acting out. */
const QUIET =
  /update_plan|mark_?chapter|AskUserQuestion|wrap_?up|^Todo|^Task(Create|Update|List|Get)$|show_pane|get_layout|dismiss_task|^(Yield|Poll|NoReplyNeeded|EndConversation|WaitForMcpServers|EnterPlanMode|ExitPlanMode)$/i
const BY_KIND: readonly (readonly [RegExp, Act])[] = [
  [/^Web|Claude_Browser|chrome|browser|web_?(search|fetch)/i, 'web'],
  // After those, as a browser has a tool named `computer` as well.
  [/computer[-_]?use|^mcp__remote-devices__computer|^(request_)?computer$/i, 'mouse'],
  [/^(Agent|Task|Workflow)$/, 'team'],
  // Over in a moment, so he is writing a message rather than waiting on anyone.
  [/SendMessage$|^(SendUserFile|PushNotification)$|start_session|send_message/, 'reply'],
  [/^(Bash|PowerShell|Monitor|KillShell|TaskStop)$|terminal/, 'command'],
  [/^(Edit|MultiEdit|Write|NotebookEdit|Artifact)$|show_widget|publish_|edit_version|(write|edit|create)_file/, 'code'],
  [/^(Grep|Glob|LSP|Skill)$/, 'read'],
]

/**
 * For all others the first word of the tool's own name that is one of these. What the connector is called says nothing,
 * and in `add_to_list` something is added: the list is only where to. Those that change something have to be the whole word:
 * there is a `post` in postgres.
 */
const BY_WORD: readonly (readonly [RegExp, Act])[] = [
  [/^(add|append|archive|assign|cancel|clear|close|copy|create|delete|disable|edit|enable|insert|mark|merge|move|new|post|put|remove|rename|replace|reset|save|send|set|share|submit|trash|update|upload|write)$/, 'command'],
  [/^(read|search|list|get|find|query|fetch|view|status)/, 'read'],
  [/^(reply|comment)/, 'reply'],
]
const wordsOf = (tool: string): readonly string[] => tool.replace(/^mcp__.+?__/, '').replace(/([a-z\d])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z]+/)

/** What to act out for a tool, by its name alone; `undefined` to carry on as he was. */
export const actForTool = (tool: string): Act | undefined => {
  if (QUIET.test(tool)) return undefined

  const known = BY_KIND.find(([pattern]) => pattern.test(tool))
  if (known !== undefined) return known[1]
  const words = wordsOf(tool)
  // One that is added to something else is still a comment.
  const act = words.flatMap(word => BY_WORD.find(([pattern]) => pattern.test(word))?.[1] ?? []).at(0) ?? 'command'

  return act === 'command' && words.some(word => /^(reply|comment)/.test(word)) ? 'reply' : act
}
