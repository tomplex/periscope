# Critter board: the critter shows what the open session does

Status: approved. Ticket THI-513. Prototype with all 163 pictures of the
reference, with Nox, who has retired since:
https://claude.ai/artifact/FQebfG7PPocWJHrjt6ah4T (private to its owner).
Reference: [busy-clawd](https://github.com/samyin999/busy-clawd) at commit
`aba7a39` and [its page](https://samyin999.github.io/busy-clawd/).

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
- The daily schedule goes away: meals, pastimes, seasons, holidays.
- Every motion of the reference page that periscope can set off is in.
- The rules of the page's "Which wins" list decide the motion.
- Every scene uses the critter that you picked in Settings.
- Clawd is the one from busy-clawd, everywhere that Clawd appears.
- All critters have Clawd's arms and hands.
- Ember, Volt and Nox retire. Six critters stay: Agy, Clawd, Codex, Faradaysie,
  Octocat and Scope.

## Choices that this spec adds

1. **The engine is busy-clawd's own**, in a folder of its own. It is MIT. Our
   change makes the character a parameter. A redraw of 163 pictures by hand
   would be larger and would look different from the page.
2. **The usage mood goes away.** The grumpy and furious faces show the worst
   usage meter of all accounts, not the open session. The usage pill shows the
   same two warnings.
3. **"PR merged" and "CI failed" show only at rest.** While the session works,
   the screen belongs to the work.
4. **The two small boxes have no text line and no minis.** They are 51×36 px
   (header, rail hidden) and 40×28 px (lean column). A mark in the corner, in
   the colour and the shape of the rail's blip, replaces the text line.
5. **The words are short.** The box has 154 px for text. "Running a command
   12s" and "2 others wait" need 184 px together, so the act says "Running".

## The order

The first rule that is true wins. When it is over, the critter looks down the
list again. Rules 1 to 10 are the page's.

1. The critter still turns up. The arrival plays to its end.
   - **Claude asks you something** comes directly after this rule. It is
     periscope's own: the page hides the critter then.
2. The conversation is being compacted.
3. You are out of usage. If subagents still work, it watches them first.
4. Claude's safeguards stopped it, until you write or another model goes on.
5. It cannot get through to Claude.
6. Claude does something itself. What began last wins: a tool, writing or
   thinking. After it, back to a tool that still runs.
7. Claude only waits for its subagents, also after the response ended.
8. Claude is between two things: it thinks.
9. The response just ended. It celebrates an answer. After an interruption or
   an error it sits on for 30 seconds. After your "no" it only stands.
10. Nothing at all: small idles, then sleep after five minutes. "PR merged" and
    "CI failed" on this pane play only here.

Alongside, as on the page:

- Minis come, work and go by themselves. Messages and letters play over the
  work.
- Idles and silly thinks give way to everything.
- A failed command comes before your message. A reminder comes before both.
- The critter finishes its movement, then goes to the latest thing. It skips
  what flashed past. A screen stays 1.5 s or more.
- The conversation is a pile of paper on the floor. It grows as the context
  fills.

When you select another pane, a new critter arrives, as when a session opens.
Nothing old plays.

### Panes without session files

- Codex and Antigravity panes give only the state. `working` shows the
  terminal with the word "Working".
- A Claude pane without a transcript gets the same.
- A shell, an unknown state or no selected pane: the critter rests, and the
  left side of the text line is empty.

## Text line

Left: the act and its time.

| Act | Text |
|---|---|
| Claude asks you | Asks: Bash |
| Compaction | Compacting |
| Out of usage | Out of usage |
| Safeguards | Stopped |
| Cannot get through | API 529 |
| Read, edit, run, browse, use the computer | Reading, Editing, Running, Browsing, Clicking |
| Write an answer or a message | Writing |
| Think | Thinking |
| Wait for subagents | 6 subagents |
| Response ended | Finished |
| Interrupted | Stopped |
| Nothing | Idle |
| At rest, on this pane | Merged, CI failed |

"Asks: Bash" takes the tool from `pending_permission`; without one it says
"Asks you". A long tool name ends in "…". The time comes from the server and
reads `3s`, `12m` or `1h 12m`. Without a time stamp there is no time.

Right: the first item of today's duty list (`dutyItems`) that is about another
pane, in the colour of its state.

| Duty kind | Text |
|---|---|
| bell | 2 others wait |
| api | API errors |
| done | 2 finished |
| merged | 1 merged |
| ctx | 1 nearly full, or 1 costly when only its cost is the reason |
| ci | 1 CI failed |
| update | update |

- `dutyItems` keeps its order, its dismissals and its click targets.
- A click on the box opens that pane, as today. With no item, a click pets the
  critter, as today. A double click always pets it.
- The tooltip lists every item in full, after the act.
- In the narrow dock (window ≤ 1100 px), "2 others wait" becomes "2 wait".

## Box size

- The rail box stays 170×120 px, in the centre of the rail.
- It widens on both sides, to 290 px, only while minis are in the scene. That
  fits the default rail of 320 px.
- A narrower rail takes the width that it has: two minis fit from a rail of 300 px on.
- The boxes of the header and the lean column keep their size and crop the
  minis. A box of 100 px or less shows the mark and not the text line; the wide
  lean column shows the text line.

## Data

### What the page has already

`/api/state` gives `state`, `needs_since`, `completed_at`, `api_error`,
`api_error_code`, `pending_permission`, `context_pct`, the PR fields and
`walls`. Each pane gets three new fields:

- `session_id`, which `build_window_view` already looks up.
- `writing`: the screen has no spinner line, and its footer still says "esc to
  interrupt". That is how a pane looks while an answer streams. The session
  file gets the text only when it is complete.
- `plan_mode`: the footer says "plan mode on".

A compaction shows only on the screen too: `spinner` is then `Compacting`. One
that Claude Code prepared in advance takes 0.03 s and shows nothing; that was
94 of 151. The others took 41 to 77 s.

### New: `GET /api/pane/work?session_id=<uuid>`

The page asks once a second, for the open Claude pane only, while the page is
visible. `/api/state` cannot carry this: the server sends one state to all
tabs, and it does not know which pane each tab shows.

```json
{
  "work": {
    "events": [
      {"at": 1798592060.0, "is": "asked", "by": "person"},
      {"at": 1798592070.1, "is": "tool", "id": "toolu_01…", "name": "Bash"},
      {"at": 1798592073.2, "is": "tool_over", "id": "toolu_01…", "failed": true}
    ],
    "subagents": [{"id": "a1b2…", "parent": null}],
    "background": [{"id": "b3c4…", "kind": "command"}]  // or watch, reminder, loop
  }
}
```

`events` holds the last response from its first row, in time order:

| `is` | Other fields | Row |
|---|---|---|
| `asked` | `by`: `person`, `session`, `agent`, `note` or `schedule`; `meanwhile` | A prompt, or one that arrived while Claude worked |
| `tool` | `id`, `name` | A `tool_use` block |
| `tool_over` | `id`, `failed`, `denied` | Its `tool_result` |
| `text` | | A text block of an answer |
| `sent` | `to`: a subagent's id, or `null` for another session | A message that arrived |
| `background` | `id`, `kind`: `command`, `watch`, `reminder` or `loop` | A command or a monitor that goes on, a reminder that waits |
| `news` | `id` | A note about a monitor that goes on |
| `over` | `id`, `how`: `completed`, `failed` or `stopped` | A note that something in the background ended |
| `retry` | | A request that failed and that Claude Code repeats |
| `error` | `why`: Claude Code's own word | A request that failed for good |
| `ended` | `how`: `answer` or `aborted` | The end of a response |
| `compacted` | | The end of a compaction |

An `error` does not end the response: Claude mostly goes on by itself within
seconds. If the pane's state then says `idle`, the page ends it.

- `subagents`: the ones at work now.
- One of a workflow's subagents also has its `run`. The run's `journal.jsonl`
  says which of them are done, because their `meta.json` does not.
- `background`: the commands and monitors that still run, and the reminders
  that wait.
- `{"work": null}` when the session has no transcript.

`turns.session_work` builds the answer:

- The first read takes the last 1 MB of the transcript, about 8 ms. Each later
  read goes on from there, so a long response does not hide what started before
  it. What a session left running more than 1 MB before the first read is not
  known. Other row types repeat `tool_use` blocks, so only the rows above count.
- It keeps the last answer until the file's size or time changes, as
  `_cached_session_read` does.
- It reads `<session>/subagents/agent-*.meta.json`. A subagent works when
  `finished` is not true **and** its transcript changed in the last hour. It
  checks the time first, so that old files cost no read.
- `SessionStart:resume` marks a new process. Background work and subagents from
  before it are gone.
- It starts no process: no `tmux`, no `ps`. For that reason it does not give
  the live state, which stays with `/api/state`.
- It returns names, ids and times only. It never returns a command, a path or
  a text.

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
| `critter/engine/` (new) | busy-clawd's engine with our changes, its `LICENSE` and a `README.md`. Decides the motion (`mind.ts`), its timing (`motion.ts`) and its drawing (`scenes.ts`). |
| `critter/news.js` (new) | Pure. Turns the server's events and the pane's row into the engine's news. |
| `critter/paneWork.js` (new) | The one-second poll and its signal. |
| `critter/session.js` (new) | The critter of one open session: hears the news, and plays "asks", "Merged" and "CI failed" beside the engine's acts. |
| `critter/words.js` (new) | Pure. The words of the text line. |
| `critter/draw.js` (new) | Where the picture lies in its box, and the still pictures. |
| `critter/CritterScene.jsx` (new) | One canvas: 30 frames a second, none when the page is hidden or nothing moves. |
| `chrome/Tamagotchi.jsx` | The button: text line, click, pet, tooltip. |
| `chrome/clawdDuty.js` | Keeps `dutyItems` and the merge watch. Loses the desk and wall helpers. |
| `notify/tamaSnapshot.js` | Maps a banner kind to an act and draws its still picture. |

`build_critters.py` writes the engine's `critters.json` from the same SVG files
as today's sprites, so each critter has one source.

The engine has a still picture for each act. Reduced motion, Settings and the
banners all use it, so there is one way to draw a critter.

busy-clawd is MIT, copyright 2026 samyin999. Its README says that the license
does not cover the Clawd character, which belongs to Anthropic. Periscope
already ships a Clawd, so this does not change.

## What goes away

- `TamaPastimes.jsx`, `TamaDishes.jsx` and `TamaDuty.jsx`.
- `tamagotchi.js`: schedule, seasons, holidays, headlines and mood.
- In `critters.js` and `Critter.jsx`: props, stride, friend colours, mood
  layers and the old limb code.
- The `tama-` rules and keyframes in `styles.css` that no scene uses.
- The day log: `getClawdDay`, `noteClawdDay`, the `clawd_merged` and
  `clawd_furious` prefs, and `first_of_day` in `store.update_ui`. Old values in
  `state.json` stay there and nothing reads them.
- `wall_spans`: only the walled nap used it. `walls` stays, for rule 3.
- Ember, Volt and Nox leave `CRITTERS` in `build_critters.py` and `TAMA_CRITTERS` in
  `routes/prefs.py`. Their SVG files stay. A user who picked one gets Clawd.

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
| The server is slow, and its state is older than the session's file | A response ends without an end row only after three newer states |
| The engine throws in a frame | The scene stops on its last picture and logs the error once |

## Tests

Server, in `tests/test_turns.py` and `tests/routes/test_pane.py`: each event of
the table; a repeated `tool_use` in another row type that does not count;
subagents at work, finished, woken, nested and silent for more than an hour; no
transcript; an id that is not a UUID.

Client, with vitest:

- Clawd against the original: a stored checksum of each story's frames.
- The six others: every story, no error, and no Clawd in it.
- The order: random events against the ten rules, written out separately.
- The pace: arrival first, tools that flash past, 30 seconds, five minutes.
- `news.js`: each event, two events in one second, the first answer that plays
  nothing old, an answer for another session.
- The text line: its words for each duty kind, and no text line in a small box.
- `tamaSnapshot`: each banner kind still gives an image.

By eye, on the dev server (port 17375): all six critters at real size;
reduced motion; a 180 px rail; the narrow dock; the two small boxes. Then one
real session with subagents, messages, a background command and an
interruption.

`bin/check` stays at zero, and `static/dist` is rebuilt and committed.

## Assumptions that remain

- Claude Code keeps the format of its session files. They are not documented.
  If it changes, a motion can stop, or a finished mini can stay for up to an
  hour.
- `SendMessage` keeps the subagent's id in `to`. In 30 days, 105 of 109 calls
  did.
- The canvas behaves in the macOS app's webview. The prototype proves it only
  for Chromium.

## Left out

- Costumes and their schedule, the drawings for a text terminal, and
  busy-clawd's own settings.
- A message from your phone: no session file of the last 14 days has one.
- The two pictures for Claude's safeguards: no example of such a stop. The
  engine knows them, but nothing sets them off yet.
- A wait that `/loop` sets with `ScheduleWakeup`: no example either.
- Tool acts for Codex and Antigravity: their data is not checked.
- A later version of busy-clawd does not arrive by itself. The folder is a copy.
