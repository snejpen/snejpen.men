# Escape the chat — notes for continuing work

A small top-down 2D boss fight game, shown on the site at `escape-the-chat.html` (Playground menu).
This file is not published (`.assetsignore` skips `*.md`).

## Files

- `escape-the-chat.html` — the site page: navbar, yellow pixel title, and an iframe that loads the game.
  It has `<body data-no-theme>`, so the site themes (skinny / fat) don't change this page.
- `games/escape-the-chat.html` — the whole game in one file (HTML, CSS, JS, no build step).
  Edit this file to change the game.

## How the game is laid out (games/escape-the-chat.html)

Everything tunable is in the `CFG` object at the top of the script:

- `arena` — fixed 960×600 room, 24px walls.
- `player` — speed, collision radius, `maxHp` in half-hearts (6 = 3 hearts).
- `weapons` — the gun rack: `smg` (8 shots/s, 10 dmg) and `pistol` (4 shots/s, 20 dmg). Add a new weapon here and
  in `drawWeapon()` and it appears on the rack menu.
- `door` — door position on the right wall of the first room.
- `gomel` — boss: `hp` 1876 (was 2680, cut 30%), wander speed and time, slam combo timing (`crouch`, `rise`, `hang`, `fall`, `recover`),
  number of slams, `landDamage` (2 = one heart), `landRadius` 100.
- `wave` — the ring each slam sends out: speed, thickness, `gap` (opening width in px), `gaps` (3 openings),
  `drift` (how far the opening near the player is shifted sideways, capped so it's always reachable), `damage` (1 = half a heart).

Main pieces in the script, top to bottom:

- Input: WASD / arrows to move (8 directions), the gun fires on its own in the facing direction.
  `E` opens the wardrobe / gun rack when standing at it, `Space` skips the boss intro, `Esc` pauses (`setPaused()`), `R` goes back to the first room.
- `drawGomel()` / `gomelBody()` — the boss sprite, drawn with canvas paths. Only the `painted` style is used
  (`gomelStyle`); the other styles (comic, pixel, chibi, tide) are still in the code but unused.
- `drawWave()` / `drawIntro()` — the boss intro card (tidal wave, "GOMEL / THE TIDEBREAKER").
- `makeRoom()` / `ROOMS` — pre-rendered floors for the first room (`lobby`) and the boss room (`tide`).
- `player` — movement, shooting, damage (`hurt()`), invulnerability flicker.
- `gomel` — state machine: `wander` → `crouch` → `rise` → `hang` (red landing marker) → `fall` → slam → `land`, ×3, then back to `wander`.
  At 25% health (`CFG.gomel.enrage.at`) he enrages: `curl` (1 s) → `roll` for the rest of the fight. The ball (`drawBall()`)
  bounces off the walls at slightly random angles at a steady 250 px/s, hurts on contact (1 heart), and every wall hit
  calls `gomel.wave(x, y)`, the same ring wave as a slam (at most one per `waveGap` seconds, so a tight corner sends one wave, not two). Bullets still hit him while rolling.
  Bullets don't hit him while airborne.
- `updateWaves()` / `drawWaves()` / `drawSplash()` — shockwave rings, splash droplets and ripples.
- `drawHuman()` — the player: a little human in red shorts; outfit from `outfit` (hat, shirt, pants, weapon).
  `drawTallHat()` is the very tall cowboy hat.
- `PROPS` (wardrobe + gun rack in the first room), `MENUS` / `OPTS` — the HTML menu panel over the game.
  Outfit and weapon choice are saved in localStorage under `etcOutfit`.
- `drawHearts()` — the 3 pixel hearts HUD.
- Scenes: `lobby` → (door) → `intro` → `boss`. `go(fn)` does the fade between them.
- Leaderboards: `BOARD` / `drawBoard()` ("LEADERBOARD", full runs, top 3; `E` opens the top 10) and `BOSSBOARD` /
  `drawBossBoard()` ("BOSS RECORDS", the single fastest kill of each boss). Names come from `CFG.run.names`.
- Boss select console: `CONSOLE` / `drawConsole()` on the right wall in the lower part of the room. `E` → pick a boss → `pickBoss()`
  teleports straight into that fight (no intro) as a `boss` run. Those times only go on the boss records.
- Runs: `enterBossRun(id, mode)` / `killBoss(id)` / `drawTimer()`. Real time; each boss is timed from entering its room
  until it dies (`run.splits`), a full run also has the total. Dying restarts the current fight at full health with the timer still running (`restartFight()`); `R` drops the run; pausing doesn't stop the timer. Back in the lobby the
  `submit` menu asks for a name: a full run uploads the total and every boss time, a boss run only its boss time.
  Server side is `/api/etc/*` in `worker/index.js` (tables `etc_runs` and `etc_times` in `schema.sql`).
- Adding a boss to the run: add its id to `CFG.run.bosses` here **and** to `ETC_BOSSES` in `worker/index.js`
  (with a `minMs` = fastest realistic kill), and call `killBoss('<id>')` when it dies. A new boss list gets a fresh
  leaderboard (times are stored per `route`), since times with more bosses aren't comparable.
  When a balance change makes old times unfair, raise `CFG.run.version` and `ETC_VERSION` together (now 3: raised when Graycen got his attacks).
- Anti-cheat: the Worker hands out a random single-use run token and notes the server time each boss fight starts
  (`/run/start`, `/run/enter`); each kill (`/run/kill`) is rejected if the boss time differs from the Worker's clock by
  more than 4 s or is under that boss's minimum, and the full-run total is checked the same way. Names: 1–20 letters/numbers/space/`._-`. Rate limited per IP.
  A modified game client can still cheat; delete bad rows with `DELETE FROM etc_times WHERE id = …`.

## Decisions so far

- The tall hat option is called "Doug" in the wardrobe menu (renamed from "Tall cowboy hat" at Snej's request).
- Graphics are smooth (not pixelated). `PIX` in the script can be raised (e.g. 3) for a pixelated look.
- Text under the game and the "move with WASD" hint were removed on purpose.

## Bosses and the run (added with Graycen)

- Bosses are registered in `BOSSES` (entity, room, intro, door colours). An entity has `reset / update / draw /
  drawMarker / drawHud / hit / kill`, `cx / cy / r`, `y`, `airborne`, `down`. `B` is the boss in the current room.
- Order of a full run: `CFG.run.bosses` = Tidebreaker → `vibe` (Graycen phase 1, The Vibe Assassin). Keep it in step
  with `ETC_BOSSES` in the worker. Changing the list starts a fresh full-run board; per-boss records are kept.
- When a boss dies `bossDefeated(id)` drops `CFG.drops.hearts` hearts (each heals one heart) and, after 1.2 s, opens a
  left door ("Back to start", the run continues and the lobby door then leads to the next boss) and, mid full run, a
  right door to the next boss. Health carries over between bosses in a full run.
- Graycen (`graycen`, `drawGraycen()`, `CFG.vibe`, room `vibe`, `drawVibeIntro()`): skinny and lanky, medium-brown hair parted in the middle and swept to both sides,
  sharply defined beard and a separate moustache with a small gap at the mouth corners, white suit, shield sunglasses.
  Fight (all numbers in `CFG.vibe`): walks for a moment, then one of four moves, never the same twice in a row:
  pistol (laser sight, then a 3-round burst), knife fan, smoke bomb (vanishes, reappears behind you with a red ring,
  pulls a knife with a glint, then a wide slash: poses `knife` and `slash`) and a tracking sniper laser that freezes, blinks, then fires down the line. Breakpoints are marked on his bar:
  at 66% (`volley`) he leaps out, and snipers on the right wall aim at every horizontal lane but one (not marked: the safe lane is the one with no sniper or laser);
  three rounds, a new safe lane each time (never the one you're in or the last one). At 33% (`backstab`) a full-screen cutscene
  (`drawStabCut`, timings in `STAB`) shows him creeping up behind you, pulling a knife and slashing, for one heart. It never takes the last half heart,
  so it can't end a run on its own. You can't move during that scene and he can't be hit while away or in the dark. Concrete/steel room with red lights and crates; intro is a night rooftop over a city with a
  red laser sight. `drawGraycen(c, x, y, s, t, flash, spin, pose)` poses: `clasp`, `pistol` (used in the fight),
  `pistolAim`, `sniper`, `sniperShoulder` (used in the intro).
- Nispy, The Chef (`nispy`, `drawNispy()`, `CFG.nispy`, room `nispy`, `drawNispyIntro()`): boss 3, still a preview:
  listed in `CFG.preview`, not in `CFG.run.bosses`, so he isn't in a full run, has no timer and nothing goes to the
  leaderboard; the boss select console shows him as "Preview · not timed yet" and plays his intro first
  (`BOSSES.nispy.preview`). He has health (`CFG.nispy.hp`). He starts every fight by the range (top right) and flings hot
  grease (`grease`): blobs arc across the room and leave puddles (`grease[]`, for the whole fight) that hurt half a heart
  while you stand in them. Then he walks around; get close and he does a quick knife spin (`twirl`, half a heart in a
  ring around him), and every few seconds he lines up, dashes at you and slices in front of him (`dash`, half a heart). At 66% (`spin`) he leaps to the middle and, a knife in each hand, throws big chef's knives (shot kind `chefknife`) one after another in a line
  that starts a bit behind you and sweeps a full 360° (no warning: he starts throwing as he lands; one knife is all 3 hearts), so
  you run a lap around him. At 33% (`flurry`) he leaps back to the middle for the blade flurry: rings of knives across
  the room, every other ring shifted half a gap, so you zigzag between them. He can't be hit in the air. Look: lean,
  backwards dark cap, thin moustache into a short chin beard, charcoal chef jacket, black arm sleeves, a black watch, a
  gyuto. Poses: `low` (idle), `cross`, `raise`, `point`, `dualA`/`dualB` (throwing). Intro: a kitchen after close;
  the range flares as he folds his arms. When he's done, add him to `CFG.run.bosses` and `ETC_BOSSES` in the worker
  and drop him from `CFG.preview`.
- Solid floor props: `SOLIDS` lists boxes per room that you can't walk through (Graycen's crates, `CRATES`; Nispy's
  prep counter and range). `pushOut()` keeps the player (and the lobby props, via `propsCollide()`) out of them;
  Graycen's walk targets avoid them (`pathBlocked()`) and he's pushed out after a smoke vanish. Bullets, shots and the
  sniper volleys ignore them.
- Boss drops (`LOOT`): each boss drops its wearable the first time you beat it (Tidebreaker: goggles & snorkel, hat
  slot; Graycen: "Girls underwear", pants slot; Nispy: "Chef's jacket", shirt slot, `drawChefJacket()`). Until it's picked up, its wardrobe slot shows as a locked "???".
  Unlocks are saved in the browser (`localStorage` key `etcUnlocks`), like the outfit.
  Picking one up plays `drawItemShow()`: the player holds it overhead with light rays and an "ITEM UNLOCKED!" banner
  for `ITEM_SHOW` seconds (they can't move meanwhile).
- Boss hitboxes: bullets hit a box from the feet to the top of the head (`hitTest`, sizes in `GOMEL_BOX` /
  `GRAYCEN_BOX`), so legs count. Gomel's rolling ball is still a circle.
- Test key `9`: instantly kills the boss in the room. It marks the run as a TEST RUN, which can't be uploaded.
- `R` in the lobby resets an unfinished run.
