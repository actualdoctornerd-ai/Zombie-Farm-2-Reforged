# Architecture: where code lives and where new code goes

This is the map for contributors. It describes the code as it is now, and the two patterns
the large files were split with, so a new feature lands in its own module instead of growing
the old ones back.

## The shape of the client

```
index.html ─► src/main.ts            boot: build the world, wire every system together
                 ├─ src/game/*        feature modules split out of main() (createX(deps))
                 ├─ src/hud.ts        the HUD shell: fields, hooks, menus
                 │    ├─ src/ui/hud/*      top bar, toolbar, quest tracker, input wiring
                 │    └─ src/ui/panels/*   every dialog and panel (openX(hud, …))
                 ├─ src/Field.ts      the farm grid's state (src/field/* holds its parts)
                 ├─ src/raid/*        battle simulation, live scene, deterministic replay
                 ├─ src/net/*         online layer: API client, economy client, protocol
                 └─ everything else   self-contained systems (Field, GameState, JobSystem, …)
server/          Cloudflare Worker + D1. It imports the battle sim and shared rules from
                 src/ (see "Code the server shares" below).
```

### `src/main.ts`: the wiring, and only the wiring

`main()` builds the app, world, state, HUD and managers, then hands each feature module the
slice of them it needs, and starts the ticker. Read it top to bottom as the boot order: each
`createX({ … })` call sits where that code used to run. The systems share a lot of live state
(the current raid scene, the gesture in progress, the online economy client), and those
variables still live in `main()`. It went from 4,157 lines to about 1,600 in December 2026;
what is left is the boot sequence, the farm load, and the getter blocks.

The features are modules under `src/game/`:

| Module | What it owns |
|---|---|
| `catalogs.ts` | Crop, zombie, object and boost catalogs by key; the quest subject aliases a unit counts as |
| `levelUps.ts` | The level-up popup, held back while a raid or dialog is up |
| `farmScenery.ts` | Road, springs, paths, skyline, the foliage ring and the far-scenery strip |
| `farmerActors.ts` | The farmer's look and speed, the following pet, the Pet Pen pets |
| `nightLighting.ts` | The night mask, the farmer's lantern, the day/night mode |
| `camera.ts` | Zoom, fitting the backdrop to the farm, clamping, keyboard panning, wheel zoom |
| `floatingPopups.ts` | Pooled "+31g" texts, purchase XP, harvest icons, boss token pops |
| `questWiring.ts` | Story and periodic quests, the quest-complete queue, zombie rewards |
| `boosts.ts` | Buying and using boosts, insta-grow, gift limits |
| `diagnosticsReport.ts` | Storage-error toasts and the online state in the diagnostics report |
| `farmerWardrobe.ts` | Buying and equipping farmer heads, bodies and pets |
| `onlineEconomy.ts` | Starting the server economy client and adopting server truth (Online Farm only) |
| `touchStrokes.ts` | Gesture state and drag-paint strokes (harvest, plant, plow, insta-grow, cancel), pinch, tile lookup |
| `marketHooks.ts` | Market purchases, the shed's look, building upgrades, Farm Size, climates |
| `zombieRosterHooks.ts` / `zombiePotHooks.ts` | The Zombies menu, both Almanacs, Zombie Teams / the Zombie Pot |
| `invasionHooks.ts` | The RaidManager, raid cards and status, Epic Boss events |
| `profileHooks.ts` / `socialHooks.ts` / `settingsHooks.ts` | Save profiles and export / friends, gifts, Black Market, account / live Settings options |
| `edgeScroll.ts` | Edge Scrolling: the mouse resting near a screen edge pans the farm camera (off by default) |
| `battleLaunch.ts` + `battle/` | Launching and settling live battles. `battleLaunch.ts` keeps what every mode shares (the launch gate, the load timeout, the live PvP session, abandoning a battle); `battle/raidLaunch` (story invasions and Halloween nights), `battle/endlessLaunch`, `battle/pvpLaunch`, `battle/pvpReplay`, `battle/epicBossLaunch` |
| `farmObjects.ts` + `farm/` | Placed objects: carry/move/rotate, placement, taps on objects; `farm/objectSales`, `farm/receivedItems`, `farm/layoutHooks` (saved farm layouts) |
| `pointerInput.ts` | The stage's pointer handlers and the lost-pointer-up recovery paths |
| `toolWheel.ts` | The right-click tool wheel |
| `gameLoop.ts` | The per-frame ticker and the hidden-tab catch-up |
| `devHandle.ts` | `window.ZF` in dev builds only |

**The pattern.** Each module exports `createX(deps: XDeps)`. `XDeps` is an interface listing
exactly the `main()` variables the module reads, and the ones it assigns, which are not marked
`readonly`. `main()` calls the factory at the point where that code used to sit, passing an
object of getters (and setters for the writable ones):

```ts
const { buildFoliage } = createFarmScenery({
  get field() { return field; },
  get growFarScenery() { return growFarScenery; }, set growFarScenery(v) { growFarScenery = v; },
  // …
});
```

Getters mean the module always sees the current value, exactly as the inline closure did, and
statements still run in their original order. The `Deps` interface is the useful part when you
are reading or reviewing: it is the complete list of what that feature touches.

State that only one module uses lives inside that module. State shared between modules (the
gesture variables that both `touchStrokes` and `pointerInput` read, `raidScene`, `economy`)
stays declared in `main()` and is passed in.

A module that grew too big is split again the same way, one level down: `battle/raidLaunch.ts`
exports `createRaidLaunch(deps: BattleLaunchDeps, shared: RaidLaunchShared)`. It gets its
parent's `deps` unchanged, plus getters for the few things the parent itself declares
(`launchGate`, `abandonBattle`). The panels in `src/ui/panels/` use the same shape for their
big tabs (`blackMarketOrders.ts`, `friendsList.ts`, `invasionsDefense.ts`, `marketEntries.ts`
and so on take `(hud, shared)`).

### `src/hud.ts` and `src/ui/`

`Hud` is the DOM shell: top bar, toolbar, menus, the quest column, and about 80 `on*`/`get*`
hooks that `main.ts` fills in. Every panel and dialog lives in `src/ui/panels/`, written as a
function that takes the `Hud`:

```ts
export function openMarket(hud: Hud, initialTab?: string) { … }
```

The HUD's own chrome is split the way the battle classes are (below): `src/ui/hud/` holds
`topBar`, `toolbar`, `quests` (the quest tracker), `socialBadges`, `cropHover` and
`inputWiring` (hotkeys, toggles, right-click cancel), each a set of functions taking the `Hud`.

`Hud` keeps a one-line forwarder (`openMarket(tab) { return marketPanel.openMarket(this, tab); }`)
only where something outside the panel calls it. Fields that panels read are public on `Hud`.
Treat them as internal to the HUD layer, not as an API for game code. Small helpers that more
than one panel uses (price formatting, the magnifier and Concentrate buttons, hold-to-repeat)
are in `src/ui/hudHelpers.ts`. Panels never import values from `hud.ts`, only `import type { Hud }`.
Styles are in `src/ui/hud.css`, and `src/ui/Modal.ts` builds the standard panel frame.

### The battle: `src/raid/BattleSim.ts` + `sim/`, `src/raid/RaidScene.ts` + `scene/`

The two battle classes were split the same way as the HUD. Each class keeps its fields, its
constructor and its main loop; the rest of its methods are functions in a folder next to it,
written to take the instance as their first argument:

```ts
// src/raid/sim/hazards.ts
export function tapCrab(sim: BattleSim, id: string): boolean { … }
```

| Folder | What is in it |
|---|---|
| `src/raid/sim/` | `constants` (field geometry, cadences, tuning numbers), `units` (SimUnit and the other data shapes, `toSim`), `snapshot`, `abilities`, `targeting`, `combat`, `deploy` (focus bar and promotion), `formation`, `boss`, `hazards`, `dualMechanics`, `bigTop`, `endless` |
| `src/raid/scene/` | `constants` (scene params, token record, art tables), `build`, `controls` (bubble, ability strip, sign panels, retreat), `tokens`, `layout` (the per-frame pass: stage, then each unit's placement, life and effects), `unitRigs` (how each kind of unit animates, and its bars), `hudOverlay` (team bars, fight clock, bubbles, rulings, ability column), `hazardViews`, `effects` |

`BattleSim.ts` still owns `step()`, the per-tick order everything runs in, so it is the place
to start reading. On the drawing side, `scene/layout.ts`'s `layout()` is the per-frame order:
it builds one `LayoutFrame` (the stage rectangle, the frame's clock and the interpolation
helpers) and hands it to a short pass per unit and per overlay. Inside the sim, code calls the functions directly (`dealDamage(sim, …)`).
The class keeps a block of one-line forwarders at its end
(`tapCrab(id) { return tapCrab(this, id); }`) only for what is called from outside the
folder: RaidScene, replay, the server verifier and tests. Four of those forwarders are
there because tests replace them on the instance to spy on a fight (`tryAttack`,
`dealEnemyDamage`, `stepProjectiles`, `assignFormation`). Calls inside the sim go through the
instance method for those four only, so the tests can see them. Members the folder reads are
public on the class. Treat them as internal to `src/raid/`.

### The farm grid: `src/Field.ts` + `src/field/`

`Field` was split the same way in December 2026 (2,614 lines to about 1,200). The class keeps
its state, the constructor, `update()`, object placement and the occupancy queries; its parts
are in `src/field/`: `model` (the data shapes, constants and small pure helpers such as
`objectFootprint`), `crops` (tilling, planting, growth, harvest), `pathing` (walking costs,
paths and wormholes), `objectSprites` (fitting sprites, animations, Memorial rigs, lights),
`cursors` (plot cursor, till selection, placement ghost), `persistence` (save and restore,
plot reconcile) and `sakuraPetals`. `Field.ts` re-exports the names other files import from
it, so `import { … } from "./Field"` keeps working.

The split moved code without changing it. It was checked by replaying 648 fights (every
raid, three dual-invasion tiers, three pilot skill levels, hazards on and off) before and
after, and comparing a hash of each fight's final sim state: every one was identical. If you
reorganise the sim again, check it the same way. Moving code must not change a single fight,
and no ruleset bump is needed when it doesn't.

## Where new code goes

- **A new panel or dialog** → a new file in `src/ui/panels/`, `openX(hud, …)`. Add a forwarder
  on `Hud` only if `main.ts` or another module needs to open it.
- **A new game feature** (rules, numbers, state) → its own module, for example `src/raid/`,
  `src/zombie/` or `src/quest/`, written as plain functions or classes with tests next to them
  (`*.test.ts`). Keep it free of Pixi and the DOM when you can: that is what makes it testable,
  and what lets the server share it.
- **Wiring that feature into the game** → a few lines in `main.ts` that connect hooks. If the
  wiring itself grows past a screenful, make it a `src/game/` module with a `Deps` interface
  rather than writing it inline.
- **A new battle mechanic** → a function in the matching `src/raid/sim/` module, or a new
  module there, called from `BattleSim.step()` (and drawn from a `src/raid/scene/` module).
- **A new Worker route** → the matching `server/src/routes/` module, inside its
  `registerX(app)`, or a new module registered from `server/src/index.ts`. Its rate limit
  and auth gate go in `index.ts`'s pipeline with the others (see "The Worker" below).
- **Before writing a small helper**, look for the shared one: `src/formatTime.ts` (every
  countdown and wait the HUD prints), `src/zombie/walkCycle.ts` (head rock and foot steps for
  every paper-doll rig), `src/ui/hudHelpers.ts` (`armyLayout`, `markArmyCards` and `dropRowsIn`
  for the army screens), `src/ui/Modal.ts` (`openModal` for any dialog), `clamp` in
  `src/raid/sim/constants.ts`, `DAY_MS` in `src/quest/periodic/periods.ts` (`server/src/logic.ts`
  on the Worker).
- **A new gameplay command on the Worker** → a handler in the matching
  `server/src/v3/commands/` module, and one `case` line in `engine.ts`'s `applyOne` that calls
  it (see "The Worker" below).
- **Do not grow `main.ts`, `hud.ts`, `Field.ts`, `BattleSim.ts`, `RaidScene.ts`, or the
  Worker's `index.ts` and `v3/engine.ts`.**
  `src/fileSizeBudget.test.ts` holds each of the largest files, in `src/` and `server/src/`
  alike, to a line ceiling, and every other source file to 1,500 lines, and fails when one
  grows past it. If you hit the ceiling, move code out. Don't raise the number.

## The Worker: `server/src/index.ts` + `http/` + `routes/`

`index.ts` is the request pipeline and nothing else, in the order Hono runs it: CORS, the
public probes (`/`, `/announcements`), the body ceiling, sign-in, the per-prefix auth gates,
the `/dev/*` gate, the whole rate-limit table, the writer fence and the social-write halt.
Then each route module registers its routes at the point they must sit in that order:

```ts
// server/src/routes/blackMarket.ts
export function registerBlackMarketRoutes(app: App): void {
  app.get("/black-market/orders", async (c) => { … });
}
```

| Folder | What is in it |
|---|---|
| `server/src/http/` | `context` (the `App` type, `slog`, `metric`, `rateLimit`, `mutationsHalted`, feature switches), `middleware` (`requireAuth`, the writer fence's credential and scope, the social-write halt), `requestValidation` (every gameplay command and the legacy presentation blob) |
| `server/src/routes/` | `auth`, `devFixtures`, `writer`, `gameplay` (bootstrap, commands, presentation, farm layouts), `blackMarket`, `invasions` (raids, Endless, Epic Boss), `pvp`, `account`, `social` (friends, leaderboards, gifts) |

Order matters in Hono: a middleware only runs for a route registered after it. That is why
the gates and limits stay in `index.ts`, above every `registerX(app)` call, rather than
inside the route modules. The handlers themselves stay thin; the rules live in `v3/`.

Two traps. `index.ts` is the Worker ENTRY, and workerd refuses to boot if it has a named export
that is not a function (`workerEntryExports.test.ts`), so put constants and helpers in a module
it imports. And a few tests pin rules about the route code's text (`devRoutes.test.ts`,
`presentationBounds.test.ts`); they read the whole HTTP layer through
`server/test/workerSource.ts`, so moving a route between modules does not blind them.

The split moved code without changing it: the old and new app were checked to register the
same 210 middleware and route handlers, in the same order, with the same handler bodies.

### The command engine: `server/src/v3/engine.ts` + `engineRules.ts` + `commands/`

`engine.ts` applies a batch of gameplay commands: it clones the state, runs each command
through `applyOne`, then applies quest events and checks the result. `applyOne` is a switch
whose cases are one line each, calling a handler:

```ts
// server/src/v3/commands/farm.ts
export function applyFarmPlant(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "farm.plant" }>,
  cx: CommandContext,
): CommandResult { … }
```

`commands/` holds `farm`, `powers` (boosts), `objects` (buy, refund, upgrade, Memorial,
trees), `roster` (sell, store, deploy, combine), `shop` (Farm Size, climates, farmer heads,
pets), `storage` (shed and Received) and `progress` (periodic quests, Epic Boss tokens, the
tutorial reward). `cx` (`commands/context.ts`) carries what `applyOne` works out once: the
sequence number, the level before the command, the options, and the event and created-id
lists. The checks every command shares (catalog lookups, capacity, ownership, harvest
rewards, quest events, `reject`) are in `engineRules.ts`; `engine.ts` re-exports the ones
other files import from it.

## Code the server shares

The Worker imports modules from `src/` directly (`server/src/**` → `../../../src/...`). The most
important is the battle simulation: the server replays every raid with the same `BattleSim`
(`src/raid/BattleSim.ts` and `src/raid/sim/`) to verify the result. Two consequences:

1. **A change to how a fight plays out needs a ruleset bump.** Anything under `src/raid/` that
   changes the outcome of a simulated fight (damage, timing, targeting, waves, abilities,
   hazards) must increment `RAID_RULESET_VERSION` in `src/raid/replay.ts` in the same change.
   The server rejects a client whose ruleset it does not serve (`426 stale_ruleset`). So the
   Worker is deployed before the client whenever the ruleset changes (see the README's
   deployment section). Purely visual changes (RaidScene art, effects, sounds) don't need a bump.
2. **Shared modules must stay runnable in a Worker.** No DOM, no Pixi, no `window` in anything
   the server imports. Nothing checks this automatically yet (the server's tsconfig includes
   the DOM types), so look at what a shared module imports before adding to it, and run the
   server's integration tests (`cd server && npm run test:integration`), which load the real
   Worker bundle.

If you are not sure whether your change affects the simulation, say so in the pull request
and a reviewer will check.

## Tests

- `npm test`: the client suite (pure logic, Node environment, no DOM). This is what CI runs.
- `server/`: `npm test` (unit) and `npm run test:integration` (boots a real local Worker). Both run in CI.
- The other `test:*` scripts in `package.json` and their configs in `tools/harness/`
  are **balance research harnesses** (difficulty, strength, cohorts and so on). They simulate
  thousands of fights and write tables. They are not correctness tests, CI does not run them,
  and you don't need them unless you are tuning combat numbers. A sharded report is ONE file
  (`src/raid/harness/report/<name>.report.ts`) that `tools/harness/sharded.ts` runs as six
  parallel vitest projects, one per core, each reading its slice from `HARNESS_SHARD`.

The HUD panels, the `src/game/` modules and `src/raid/scene/` have no unit tests: they are DOM
and Pixi code. When
you change one, run the game (`npm run dev`) and open what you changed. `window.ZF` in a dev
build exposes the HUD and managers for poking at it (see CONTRIBUTING).
