# Critter board: implementation plan

**Goal:** the critter shows what the open session does, with every motion of the busy-clawd page and with that page's order.

**Changed in this version:** the plan now takes the busy-clawd engine into periscope (MIT license), in place of own scenes. The prototype proves it: https://claude.ai/artifact/FQebfG7PPocWJHrjt6ah4T

**How:** a new server route gives the session's events. A small module turns them into the engine's own "news". The engine picks the motion and draws it on one canvas, with the critter from Settings.

**Who builds:** I do, in this session, task by task (`superpowers:executing-plans`). Each task starts with its failing tests and ends with green tests, a rebuilt `static/dist` and a commit.

## Your start also approves

- One new ticket in your personal Linear (THI), for the branch name and the PR title.
- A worktree in `.claude/worktrees/critter-board`, from local `main`. The spec commit `468b7114` is only there, so the PR contains it.
- About 11,000 lines of busy-clawd code, in a folder of its own, with its license.
- One PR. I ask you before the push. I do not deploy.

## The order, from the page

The first rule that is true wins. When it is over, the critter looks down the list again.

1. It still turns up. The arrival plays to its end.
2. The conversation is being compacted.
3. You are out of usage. But if subagents still work, it watches them first.
4. Claude's safeguards stopped it, until you write or another model goes on.
5. It cannot get through to Claude.
6. Claude does something itself. What began last wins: a tool, writing or thinking. After it, back to a tool that still runs.
7. Claude only waits for its subagents, also after the response ended.
8. Claude is between two things: it thinks.
9. The response just ended. It celebrates an answer. After an interruption or an error it sits on for 30 seconds. After your "no" it only stands.
10. Nothing at all: small idles, then sleep after five minutes.

Alongside, as on the page:

- Minis come, work and go by themselves. Messages and letters play over the work.
- Idles and silly thinks give way to everything.
- A failed command comes before your message. A reminder note comes before both.
- The critter finishes its movement, then goes to the latest thing. It skips what flashed past. A screen stays 1.5 s or more.

Periscope adds three things that the page does not have:

- **Claude asks you something** comes directly after rule 1, with a question mark. The page hides the critter at that moment, but for periscope this is the most important one.
- **PR merged** (the celebration) and **CI failed** (the failed-command motion) play only under rule 10, with their words in the text line. This replaces today's scenes for them.
- **Context** is the page's pile of paper. It grows as the context fills.

## Which motions periscope can set off

The page has 163 pictures. All of them play in the prototype, with all seven critters.

- 66: periscope knows the trigger now (state, usage, timers).
- 50: the trigger is in the session files. Task 2 sends it.
- 14: not proved yet. Task 3 decides each one:
  - compaction: the files show only its end
  - writing an answer: the text comes only when it is complete
  - computer use, a large workflow, a waiting reminder, the safeguards' stop, plan mode: no example in 14 days of files
- 9: a click on the critter or on a mini.
- 24: no trigger in periscope. I leave these out:
  - costumes and their schedule
  - drawings for a text terminal
  - that mod's own settings
  - a message from your phone, because the files do not say where a message came from

## Task 1: Set up

- [x] Create the ticket (THI-513), the branch and the worktree (`UV_PYTHON=3.14 uv sync`, `npm ci`).
- [x] Run `bin/check`, `uv run pytest -q` and `npm test` once. These results are the baseline: 0 problems, 2935 and 1950 passed.
- [x] Commit this plan to `docs/superpowers/plans/`.
- [x] Correct the spec:
  - "Which act wins" and "Time rules" become the page's rules, as above
  - "Structure" names the engine and one canvas, not SVG scenes with an own player
  - "Left out" loses compaction, writing, the five computers and the swarm
  - idles, arrivals and silly thinks come back, but only where the order permits them
  - Ember and Volt retire, so seven critters stay, all with Clawd's arms

## Task 2: Server, the session's events

- [x] Tests first, in `tests/test_turns.py`, one for each event below, from short made-up files.
- [x] `periscope/turns.py`: `session_work(session_id) -> dict | None`. It reuses `_events_from_end`, `_is_turn_event` and `_cached_session_read`. It gives:
  - the response: when it began, who asked (you, another session, a subagent, a background note), when and how it ended
  - tools: name, start, end, failed or not
  - messages to subagents, letters to and from other sessions
  - subagents: parent, at work, finished, failed or stopped
  - background commands and monitors: running, news, how they ended
  - failed requests, sign-in errors, and what you write meanwhile
- [x] It returns names, ids and times only. It never returns a command, a path or a text.
- [x] `periscope/routes/pane.py`: `GET /api/pane/work?session_id=<UUID>` answers `{"work": {…}}` or `{"work": null}`. A bad id gives 422.
- [x] `periscope/window_view.py`: add `session_id` to each pane's view.
- [x] Check on the dev server with this live session. The fork count on `/api/healthz` must not rise because of the poll.

## Task 3: The 14 triggers that are not proved

- [x] Make one real example of each in a test session, where that is possible: `/compact`, a reminder, plan mode, a workflow, computer use, a long answer.
- [x] Read what the session file and the screen show. Save the screen as a test case in `tests/test_panes.py`.
- [x] If a sign exists, add it to task 2's answer with a test. If not, that motion stays without a trigger, and I tell you which.
- [x] I do not provoke the safeguards. That motion waits for a real example.

## Task 4: The engine

- [x] New folder `static/src/critter/engine/`: the busy-clawd files at commit `aba7a39`, with `LICENSE` and a short `README.md` (source, commit, what we changed).
- [x] Apply the prototype's changes. They are saved as `fork.txt` in the artifact.
- [x] Leave out the costumes, the terminal drawing and the settings.
- [x] `build_critters.py` also writes the engine's `critters.json`, so each critter still has one source.
- [x] Tests, from the prototype:
  - Clawd: a stored checksum of each story's frames, from the original engine
  - the other six: every story, no error, and no Clawd in it
  - the order: random events against the ten rules, written out separately
  - the pace: arrival first, tools that flash past, 30 seconds, five minutes
- [x] Measure the bundle: 172 KB, 71 KB compressed, on top of 170 KB compressed now. With the costumes it was 93 KB.

## Task 5: From events to news

- [x] New `static/src/critter/news.js`, pure: `newsTeller()` takes one look at the pane after the other and gives the engine's news, oldest first.
- [x] The first answer for a session plays nothing old.
- [x] A change of pane starts a new critter with an arrival, as when a session opens.
- [x] New `static/src/critter/paneWork.js`: the one-second poll, only for an open Claude pane on a visible page.
- [x] Codex and Antigravity panes give only the state: works, asks, done, idle.
- [x] Tests: each event, two events in one second, an answer for another session.

## Task 6: The scene

- [x] New `static/src/critter/CritterScene.jsx`: one canvas, 30 frames per second, and no frames when the page is hidden or nothing moves.
- [x] The text line and its words, as in the spec. The button's label has the same words, without the time.
- [x] Reduced motion shows the engine's still pictures.
- [x] Settings and the banners (`tamaSnapshot.js`) use the engine's still picture too, so there is one way to draw a critter.

## Task 7: Switch

- [x] `Tamagotchi.jsx`: new scene, text line, tooltip, click and pet.
- [x] `styles.css`: the box widens to 290 px for minis, the narrow dock says "2 wait", the two small boxes show a dot.
- [x] Look at it on port 17375: all seven critters at real size, a 180 px rail, the narrow dock, both small boxes, reduced motion.

## Task 8: Remove the old

- [x] Client: `TamaPastimes.jsx`, `TamaDishes.jsx`, `TamaDuty.jsx`, schedule, seasons, holidays, moods, props, friend colours, the old limb code, their CSS and their tests.
- [x] Retire Ember and Volt, in a commit of their own, as Jelly and Moss were:
  - they leave `CRITTERS` in `build_critters.py` and `TAMA_CRITTERS` in `routes/prefs.py`, then I rebuild the sprites
  - their SVG files stay, so a return is one line in each list
  - a user who picked one of them gets Clawd, and a test proves it
- [x] Day log: `getClawdDay`, `noteClawdDay`, `clawd_merged`, `clawd_furious`, `first_of_day`. Values in `state.json` stay, unused.
- [x] Server: `wall_spans` in `usage.py`, `store.py` and `routes/state.py`. `walls` stays, for rule 3.
- [x] Search for each removed name. Only release notes and old specs may still have it.
- [x] Update `PRODUCT.md`, `DESIGN.md`, `README.md` and `CLAUDE.md`.

## Task 9: Prove it and open the PR

- [x] Full `bin/check`, `pytest` and `npm test`, compared with the baseline.
- [x] One real session on the dev server, with each group of tools, subagents, messages, a background command and an interruption.
- [ ] The macOS app: look at it after the deploy.
- [x] The memory of the page in the app's web view (WKWebView), against today's version.
- [x] One independent code review, then I fix what is real.
- [ ] I ask you, then push and open the PR.

## Risks

- The engine is other people's code. We own our copy: a later version of busy-clawd does not arrive by itself.
- The macOS app leaks graphics memory when it redraws. Measured: the canvas does not add to that. The time in the text line did, because of its web font; it uses a system font now (`docs/tauri-shell.md`).
- The poll asks once a second, so the critter can be up to one second late.
- Claude Code does not document its session files. If they change, a motion can stop, or a mini can stay for up to one hour.
- The old scenes go away, with most of the 3950 lines in their five test files. Task 8 has its own commits, so `git revert` brings a part back.
- A user who picked Ember or Volt sees Clawd after the update, without a message.
