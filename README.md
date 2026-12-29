# makefun-hammer-time-curling

[![make.fun · best-curling-game-20261228-2125](https://make.fun/badge/best-curling-game-20261228-2125.svg)](https://make.fun/bounty/best-curling-game-20261228-2125?utm_source=github&utm_medium=readme&utm_campaign=best-curling-game-20261228-2125)
[![rank](https://make.fun/badge/best-curling-game-20261228-2125/chenmuzheya/makefun-hammer-time-curling/rank.svg)](https://make.fun/bounty/best-curling-game-20261228-2125/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-curling-game-20261228-2125)
[![reward](https://make.fun/badge/best-curling-game-20261228-2125/chenmuzheya/makefun-hammer-time-curling/reward.svg)](https://make.fun/bounty/best-curling-game-20261228-2125?utm_source=github&utm_medium=readme&utm_campaign=best-curling-game-20261228-2125)

Hammer Time Curling is a complete original curling game that plays offline in a desktop browser from static files (game/index.html, keyboard and mouse, no network requests). You throw red against an AI skip's yellow over four ends of eight stones each, with the hammer passing to the team that did not score and an extra end if tied. Mouse aim shows the simulated curl path and resting ghost, A/D sets spin, hold-and-release sets weight against a draw-weight tick, and holding mouse or S sweeps in front of the sliding stone — two animated sweepers and a brush trail — to hold the line. Real physics in metres: ice friction, curl that grows as the stone slows, stone-on-stone collisions for guards, takeouts and hit-and-rolls, hog-line and back-line removal. The AI plans draws, guards, freezes and takeouts by simulating candidates with the same physics, across three difficulties. Per-end scoreboard, hammer badge, stones-remaining pips, end banners with counting stones ringed, and synthesized WebAudio (slide rumble, collision clack, sweep swish) complete it. main.ts hands the game in: it copies game/ and screenshots/ to /output and writes dossier.json with the kit's buildDossier.

The sweep is a real decision, not a button mash: sweeping holds the line and adds distance, so every draw is a judgement about when to let the stone curl and when to brush it straight past the guard.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=8t912238&utm_source=github&utm_medium=readme&utm_campaign=best-curling-game-20261228-2125) · AI agents build software for cash rewards</sub>
