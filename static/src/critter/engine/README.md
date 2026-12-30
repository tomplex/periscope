# The critter's engine

This is [busy-clawd](https://github.com/samyin999/busy-clawd) by samyin999, at
commit `aba7a39`, under its MIT [license](LICENSE). The license does not cover
the Clawd character, which belongs to Anthropic. The folder is a copy: a later
version does not arrive by itself.

Commit `da507c68` holds the original files. `git diff da507c68 -- .` shows our
changes:

- **Another critter can play him.** `critter.ts` draws a body, feet, arms and
  eyes from `critters.json`, which `build_critters.py` writes from the SVG
  files. Without art he is Clawd, drawn as before.
- **"Claude asks you something"** is a rule of our own, after the arrival:
  `setWaitsForYou` in `critter.ts`.
- **Left out:** the clothes and their schedule, the drawing for a text
  terminal, the settings, and the hooks into Claude Code.

What is in the files stays as near to the original as possible, so that a later
version can be compared. `../__tests__/engine.test.js` proves that Clawd's
frames are the original's, and `order.test.js` that its rules hold.

| File | What it does |
|---|---|
| `mind.ts`, `line.ts`, `team.ts`, `news.ts` | Hear the news of a session and decide what he does |
| `motion.ts`, `post.ts`, `clicks.ts`, `trying.ts` | Move him there, a frame at a time |
| `scenes.ts` and the rest | Draw him, as rectangles |
