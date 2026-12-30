# Critter board: the critter shows what the open session does

Status: design approved, not built. Prototype with all 17 acts and all nine
critters: https://claude.ai/artifact/FQebfG7PPocWJHrjt6ah4T (private to its
owner). Reference: [busy-clawd](https://github.com/samyin999/busy-clawd) at
commit `aba7a39`, mainly its `#messages` section.

## Goal

Today the critter keeps a daily schedule: it codes, eats, plays and sleeps by
the clock. That tells you nothing about your work. After this change, the
critter shows what the open session does now. Its motion has a start, a middle
and an end, so that you can read it at a glance.

"Open session" means the pane that you selected in the rail.

## Decisions already made

- The scene always shows the open session. It never changes to another pane.
- A text line under the floor replaces the bubble. The left side names the act
  and its time. The right side says what other panes want.
- Activities that are not work go away: schedule, meals, pastimes, seasons,
  holidays.
- All message scenes of the reference are in.
- Every scene uses the critter that you picked in Settings.
- Clawd is the one from busy-clawd, everywhere that Clawd appears.
- The scene stays SVG. A canvas engine, as in the reference, would redraw every
  critter from zero.

## Choices that this spec adds

The approved prototype did not settle these points.

1. **The usage mood goes away.** The grumpy and furious faces show the worst
   usage meter of all accounts, not the open session. The usage pill shows the
   same two warnings.
2. **"CI failed", "PR merged" and "context full" show only at rest.** While the
   session works, the screen belongs to the work.
3. **The two small boxes have no text line and no minis.** They are 51×36 px
   (header, rail hidden) and 40×28 px (lean column). A coloured dot in the
   corner replaces the text line.
4. **A subagent's bar takes a step each time its transcript grows.** That is
   about two steps for each tool call. A count of calls would need a full read
   of the file, and the largest one is 24 MB.
5. **The words are short.** The box has 154 px for text. "Running a command
   12s" and "2 others wait" need 184 px together, so the act says "Running".

## Acts

`act` is the word for one scene. The client picks the act from the pane's row
in `/api/state` (`w`) and from the session's work (see "Data").

| Act | What you see | What sets it off | Text line |
|---|---|---|---|
| Think | Thought bubble, eyes up | `working`, and no tool runs | Thinking |
| Read | A marked line moves down the page | A read tool | Reading |
| Edit | A red line is struck, green text is typed | An edit tool | Editing |
| Run | A command is typed, its output rolls | Any other tool | Running |
| Browse | A page loads and scrolls | A web tool | Browsing |
| Watch subagents | One bar on the screen for each subagent | `Agent` runs, or the pane is at rest while subagents work | 6 subagents |
| Ask you | Turns to you and waves; the screen shows the choice | `needs-input` | Asks: Bash |
| API error | The screen breaks up and shows the code; the critter slumps | `api_error` | API 529 |
| Finish | Last key, green tick, one jump, then rest | `done` | Finished |
| Idle | Sits back; the screen shows the time since the last turn | `idle` | Idle |

The subagents and the messages add these acts:

| Act | What you see | What sets it off |
|---|---|---|
| Subagents start | The box widens and minis come up, each with a hat colour | New ids in `subagents` |
| A subagent finishes | Its bar fills; the mini smiles, hops twice and ducks away; the others close the gap | Its id leaves `subagents` |
| Message, plane | A paper plane flies to the mini; the mini reads and nods | A new `SendMessage` to a visible mini |
| Message, call | The mini's face is on the screen, the critter's face on the laptop | Every second message, and each message to a mini behind "+N" |
| Message to a finished subagent | The plane dives behind the floor; the mini comes up with the page and starts work | A new `SendMessage` to an id that is not in `subagents` |
| Message, nod | Only a nod | The message waited 6 s for a free hand |
| Message to a nested subagent | The plane goes to the mini that carries the tiny one; the tiny one swings its feet | The receiver has a parent |

A report from a subagent needs no act of its own. The mini leaves, and the
critter thinks.

### Which act wins

The first line that is true wins:

1. `needs-input`: Ask you.
2. `api_error`: API error.
3. A message that waits: its act, then back to this list.
4. A tool runs: the act of its group.
5. `working`: Think.
6. Subagents work: Watch subagents.
7. `done`: Finish, once for each `completed_at`.
8. PR merged, context full or CI failed on this pane: today's scene for it, with
   the words "Merged", "Context 92%" or "CI failed".
9. Idle. While the state is still `done`, the words stay "Finished".

The minis are not an act. They stay in the scene as long as their subagents
work, whatever the critter does.

### Tool groups

| Group | Tools |
|---|---|
| Edit | `Edit`, `Write`, `NotebookEdit` |
| Browse | `WebSearch`, `WebFetch`, MCP servers `claude-in-chrome` and `playwright` |
| Watch subagents | `Agent`, `Task` |
| Read | `Read`, `Grep`, `Glob`, `LSP`, `ToolSearch`, `Skill`, and an MCP tool whose name starts with `get`, `list`, `read`, `search`, `fetch`, `find` or `query` |
| Run | `Bash` and each tool that is in no other group |

A tool that Claude adds later lands in Run. That is correct enough: something
runs.

### Time rules

- An act stays for 1.2 s or more, so that fast tools do not flicker. Ask you
  and API error do not wait.
- When you select another pane, the scene changes at once. The screen switches
  off and on, and the old minis are gone.
- The time in the text line comes from the server: the tool's start, the last
  turn (`turn_at`), `needs_since` or `completed_at`. It reads `3s`, `12m` or
  `1h 12m`.
- The first answer for a session only records its messages. Old messages do not
  play again after a reload or a change of pane.

### Panes without this data

- Codex and Antigravity panes get the state acts only. `working` shows Run with
  the word "Working".
- A Claude pane without a transcript gets the same.
- A shell, an unknown state or no selected pane: the critter rests, and the
  left side of the text line is empty.

## Text line

Left: the act and its time. "Asks: Bash" takes the tool from
`pending_permission`; without one it says "Asks you". A long tool name ends in
"…". Without a time stamp from the server, there is no time.

Right: the first item of today's duty list (`dutyItems`) that is about another
pane, in the colour of its state.

| Duty kind | Text |
|---|---|
| bell | 2 others wait |
| api | API errors |
| done | 2 finished |
| merged | 1 merged |
| ctx | 1 nearly full |
| ci | 1 CI failed |
| update | update |

- `dutyItems` keeps its order, its dismissals and its click targets.
- A click on the box opens that pane, as today. With no item, a click pets the
  critter, as today. A double click always pets it.
- The tooltip lists every item in full, after the act.
- In the narrow dock (window ≤ 1100 px), "2 others wait" becomes "2 wait".

## Box size

- The rail box stays 170×120 px (34×24 units at 5×).
- It widens to the left, to 58 units (290 px), only while minis are in the
  scene. That fits the default rail of 320 px.
- Four minis fit. The rest is "+2".
- A rail that is too narrow crops the minis' side, never the critter. The bars
  and "6 subagents" still tell the story.
- The boxes of the header and the lean column keep their size and crop the
  minis. A box of 100 px or less shows the dot and not the text line; the wide
  lean column shows the text line.

## Critters

One component draws every critter at every size: at the desk, as a mini, as a
tiny one, and as a face in a call. It is today's `Critter.jsx`.

- Each critter types, waves and throws with its own limb: arm, tail or
  tentacle. `limbGlyphs` and `cheerGlyphs` already draw them.
- A mini is the same critter at half size with a coloured hat. A tiny one is a
  quarter size. `anchors.hat` and `hatHides` place the hat.
- The thought bubble is smaller for a critter with ears, horns or an antenna.
- Two sprites need a change in `docs/specs/assets/critters/`, then a run of
  `build_critters.py`:
  - Nox: a role on the pupils, so that they can look at the screen.
  - Octocat: an outline of `#6e7781` on the tentacle. Its `#24292f` limb does
    not show on the dark wall. The tentacle style of `limbGlyphs` ignores an
    outline today.

### Clawd

Clawd becomes a sprite file like the other eight. The special cases for Clawd
(`BODY`, `LEGS`, `EYES`, `gridCells`, `ClawdSprite`) go away. The dock, the
Settings preview and the banners then change together.

Measures, in busy-clawd pixels. One pixel is half a scene unit:

| Part | Drawing |
|---|---|
| Body | 24×16, `#d97757` |
| Eyes | 2×4, `#1f1e1d`; gap 14 when it faces you, 12 and 3 to the right at the screen |
| Arms | Stubs 5×4 on both sides; hands 4×4, `#bf5f3e` |
| Legs | Four, 2 wide, at x 2, 6, 16 and 20 |
| Smile | Three 2×2 dots |
| Shut eye | 4×1 |
| Wave | The right stub rises 7 and swings ±2 |

The crossed eyes of the API error are ours. busy-clawd has no such face.

busy-clawd is MIT, copyright 2026 samyin999. Its license text goes into the
repo with the drawing. Its README says that the license does not cover the
Clawd character, which belongs to Anthropic. Periscope already ships a Clawd,
so this does not change.

## Data

### What the page has already

`/api/state` gives `state`, `needs_since`, `completed_at`, `api_error`,
`api_error_code`, `pending_permission`, `context_pct` and the PR fields. It gets
one new field for each pane: `session_id`, which `build_window_view` already
looks up.

### New: `GET /api/pane/work?session_id=<uuid>`

The page asks once a second, for the open Claude pane only, while the page is
visible. `/api/state` cannot carry this: the server sends one state to all
tabs, and it does not know which pane each tab shows.

```json
{
  "turn_at": 1798592073.2,
  "tool": {"id": "toolu_01…", "name": "Bash", "started_at": 1798592070.1},
  "messages": [{"id": "toolu_02…", "to": "a1b2…"}],
  "subagents": [{"id": "a1b2…", "parent": null, "size": 635119}]
}
```

- `tool`: a call of the newest assistant message that has no result yet. If
  several run, the newest one. `null` if none runs.
- `messages`: the `SendMessage` calls of the last 60 s before the newest row,
  whose `to` is a subagent of this session.
- `subagents`: the ones at work now. `size` is the size of the transcript; when
  it grows, the bar takes a step.
- `{"work": null}` when the session has no transcript.

A new function, `turns.session_work`, builds the answer:

- It reads the end of the transcript with `_events_from_end` and
  `_is_turn_event`. Other row types repeat `tool_use` blocks, so only `user`
  and `assistant` rows count.
- It keeps the last answer until the file's size or time changes, as
  `_cached_session_read` does.
- It reads `<session>/subagents/agent-*.meta.json`. A subagent works when
  `finished` is not true **and** its transcript changed in the last hour. It
  checks the time first, so that old files cost no read.
- It starts no process: no `tmux`, no `ps`.
- It returns names and ids only. It never returns a command, a path or a text.

`session_id` must be a UUID, because it becomes part of a file pattern. FastAPI
refuses other values with 422.

### Why one hour

A subagent that crashes never gets `finished`. That happened to 2 of 1050 in
the last 30 days. A shorter limit would hide subagents that still work: 50 of
1050 were silent for more than 10 minutes. After an hour of silence, a mini
leaves; it comes back when its file changes.

## Structure

| File | Role |
|---|---|
| `chrome/critterAct.js` (new) | Pure. From `w`, the work and the clock: the act, its words, its time. Holds the order, the tool groups and the message rules. |
| `chrome/CritterScene.jsx` (new) | Draws one act as a still frame: room, critter, minis, screen. |
| `chrome/critterPlay.js` (new) | Moves the drawn parts with `element.animate`. One act at a time. |
| `chrome/paneWork.js` (new) | The one-second poll and its signal. |
| `chrome/Tamagotchi.jsx` | The button: text line, click, pet, tooltip. |
| `chrome/Critter.jsx`, `critters.js` | Draw a critter. Lose what only pastimes used. |
| `chrome/clawdDuty.js` | Keeps `dutyItems` and the merge watch. Loses the desk and wall helpers. |
| `notify/tamaSnapshot.js` | Maps a banner kind to an act and draws its still frame. |

Each act has a still frame that tells the story without motion. Reduced motion,
the banners and the tests all use that frame. The player only adds the way to
and from it.

**The player ends an act before it starts the next one.** The prototype first
started the new act at once, and the old act then left its bubble or its
crossed eyes in the new scene. A stopped act must also stop each animation that
it waits for.

Motion rules, from the prototype:

- The hand and the screen share one beat: a key press puts one character on the
  screen.
- The eyes lead, then the body follows.
- The body squashes before a jump and after a landing.
- The screen switches off and on between two scenes.
- At rest, only breath, blink and cursor move.

## What goes away

- `TamaPastimes.jsx`, `TamaDishes.jsx`, and the parts of `TamaDuty.jsx` that
  drew the bubble.
- `tamagotchi.js`: schedule, seasons, holidays, headlines and mood.
- In `critters.js` and `Critter.jsx`: worn and held props, stride, friend
  colours, mood layers. Hats stay for the minis.
- The `tama-` rules and keyframes in `styles.css` that no scene uses.
- The day log: `getClawdDay`, `noteClawdDay`, the `clawd_merged` and
  `clawd_furious` prefs, and `first_of_day` in `store.update_ui`. Old values in
  `state.json` stay there and nothing reads them.
- `wall_spans`: only the walled nap used it. It goes from `usage.py`,
  `store.py`, `routes/state.py`, `poll.js` and `store.js`. `walls` stays.

The critter list in Settings does not change.

## Docs to change

- `PRODUCT.md`: "Clawd keeps a daily schedule…" describes the old critter. The
  critters stay core identity.
- `DESIGN.md`: the critter's device, its size and its motion.
- `README.md`: the Clawd line in the feature list.
- `CLAUDE.md`: a row for this spec in the table of reference docs.

## Errors

| Case | Result |
|---|---|
| A poll fails | The last answer stays; the next poll tries again |
| The answer is for another session | Not used; the pane shows "Working" |
| A torn or unknown transcript row | Skipped, as in `_events_from_end` |
| A `meta.json` that is torn or missing | That subagent is skipped in this answer |
| A `SendMessage` to a name that is no subagent | Not in `messages` |

## Tests

Server, in `tests/test_turns.py` and `tests/routes/test_pane.py`:

- a tool that runs; one that ended; two in parallel where the newer one ended
- a repeated `tool_use` in another row type does not count
- `SendMessage` to a subagent, and to an unknown name
- subagents: at work, finished, finished and then woken, nested, silent for
  more than an hour
- no transcript; an id that is not a UUID

Client, with vitest:

- `critterAct`: each row of the tables above, the order, the 1.2 s rule, the
  first answer that plays no message, every second message as a call
- `CritterScene`: each critter in each act draws without an error, and no
  still frame has a leftover part of another act
- `critterPlay`: an act that is stopped ends before the next one starts
- the text line: its words for each duty kind, and no text line in a small box
- `tamaSnapshot`: each banner kind still gives an image

By eye, on the dev server (port 17375): each act at real size with Clawd, Nox
and Octocat; reduced motion; a 180 px rail; the narrow dock; the two small
boxes. Then one real session with subagents and messages.

`bin/check` stays at zero, and `static/dist` is rebuilt and committed.

## Order of work

1. `session_work`, its route and `session_id` in the state.
2. Clawd as a sprite, the Nox and Octocat changes, the license text.
3. `critterAct` and `paneWork`.
4. `CritterScene` and `critterPlay`, act by act.
5. The text line, the box sizes and the banners.
6. Remove the old scenes, their data and their tests. Change the docs.

## Assumptions that remain

- Claude Code keeps writing `finished` and `parentAgentId` in `meta.json`. These
  files are not documented. If the key goes away, a finished mini stays for up
  to an hour.
- `SendMessage` keeps the subagent's id in `to`. In 60 days, 104 of 108 calls
  did.
- `element.animate` works in the macOS app's webview. The browser prototype
  proves it only for Chromium. Step 4 checks this first.

Checked on live sessions: a running command, a subagent that starts, one that
finishes, one that a message wakes, a report, and a transcript that grows at
each call and at each result.

## Left out

- Messages between panes: one `send_to` in 60 days.
- A "writing" act: the reply is not in the transcript until it is complete.
- `/compact`, and the reference's five computers, wardrobe and swarm.
- Tool acts for Codex and Antigravity: their data is not checked.
