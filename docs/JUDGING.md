# Blind judge panel: protocol

The owner asked for a thorough blind judge panel that evaluates every step, so the game ends up high
quality and dynamic. This file is what every judge reads. Judges are independent reviewers: they did not
build any of this, they are not told who built what or what anyone else thinks of it, and they do not
see each other's verdicts.

## The owner's brief (verbatim, in order)

1. An original browser 3D game: an FPV interceptor drone pilot who rams incoming enemy drones to defend
   fictional villages and critical infrastructure. Generic, fictional locations only.
2. "go with B [the gritty analog FPV feed look], but improve the buildings/environment that it flies around
   (looks very low render and empty now, should be filled) and have the ui match current drone views."
3. "have at least 7 different missions, each starting from being launched from the ground. invest heavy
   resources into developed graphics, world building/design of environment, controls/realistic and
   rewarding physics/piloting skills, and dynamic challenges"
4. "a thorough blind judge panel that evaluates every step to ensure high quality and dynamic game"

## Rules for judges

- **Judge what you can observe**, not what comments, docs or commit messages claim. Run it, measure it,
  look at it. A claim you could not verify is not evidence. Do not read `docs/JUDGE_LOG.md`, other folders
  under `test-output/judge-*`, or `git log`.
- **Do not edit the game.** You may only write inside your own folder `test-output/judge-<your name>/`
  (scripts, screenshots, notes). Do not run git. Do not install anything.
- Be a demanding but fair reviewer: the bar is a game a stranger would enjoy and be impressed by, not "it runs".
  Score against that bar. Do not inflate. A 7 means genuinely good; 9 and up means you would show it to people.
- Every score needs evidence (a screenshot you looked at, a number you measured, a file and line).
  Every defect needs a way to reproduce it and, where you can tell, the likely cause in the code.
- Other work may still be in progress in this folder. If something is plainly mid-edit (a syntax error in
  a file being rewritten), note it and move on; judge the state you were asked to judge.

## Tools

Windows, Git Bash, Node 26, headless Edge. Page paths have no leading slash. `sleep` chains are blocked in
the shell: wait inside page scripts instead.

- Run the game headless and take screenshots:
  `node tools/shot.cjs "<page>?<query>" <out.png> --w 1280 --h 720 --wait "window.__ready" [--script file.js] [--ms 1500] [--dir folder]`
  The script file is the body of an async function evaluated in the page; what it returns is printed after
  `RESULT:`. Inside it, `await window.__shot('name')` saves a screenshot at that moment into `--dir`
  (so one run can capture a sequence), `window.__game` is the game object, `window.__errors` collects errors.
  Look at screenshots with the Read tool.
- Useful query parameters for `index.html`: `theme=B` (the game's look; A, C, D are alternates),
  `mission=m1`..`m8` or `mission=endless` (start it directly), `bot=1` (the built-in autopilot flies),
  `cam=x,y,z,yaw,pitch[,fov]` (a free camera: yaw 0 looks north which is -Z, positive yaw turns left, pitch
  negative looks down; Y is up, +X east, +Z south), `hud=0` (hide HUD and menus), `conditions=<id>` (weather:
  dawn day clear haze windy rain storm dusk night stormnight).
- Fly it yourself from a script: `game.scriptControls = (controls, dt) => { controls.forward = 1; ... }` is
  called every frame after the input is read, so you can hold keys, steer and measure what the drone does
  through the real flight code. `controls` fields are documented in `docs/ARCHITECTURE.md` and `docs/CAMPAIGN.md`.
  Turn the autopilot off with `game.autopilot.enabled = false`.
- A whole-game bot run with pass/fail checks and performance numbers:
  `node tests/bot.cjs --secs 60 [--mission m3] [--theme B] --out test-output/judge-<name>/bot`
- Unit tests: `node --test tests/unit/`.
- Docs: `docs/DESIGN.md`, `docs/ARCHITECTURE.md`, `docs/CAMPAIGN.md` describe intent and interfaces.
  Places: village (-260, 120), power station (280, -160), relay hill (40, 400), bridge (20, -50),
  river along x about 20 to 430 from north to south-east, lake (215, 795), gorge from (470, -400) to
  (900, -990), forward pads at (-660, -150), (440, -640, on a 72 m hilltop) and (510, 610).

## Report format

End your work with a report in exactly this shape (plain text):

```
JUDGE: <your lens>
SUBJECT: <what you were asked to judge>
SCORES (1-10, one line each): <criterion>: <score> - <one-sentence evidence>
OVERALL: <score> / 10
VERDICT: PASS | PASS WITH FIXES | FAIL
TOP DEFECTS (most severe first, max 12): [S1 blocker | S2 major | S3 minor] <what> | repro: <how> | where: <file:line or area> | fix idea: <short>
WHAT WOULD RAISE THE SCORE MOST (max 5, concrete):
WHAT IS GENUINELY GOOD (max 5): 
NOT VERIFIED: <anything you could not check and why>
```

PASS means you would ship this part as is. PASS WITH FIXES means it is sound but the listed S1/S2 defects
must be fixed. FAIL means the part does not deliver what the owner asked for.
