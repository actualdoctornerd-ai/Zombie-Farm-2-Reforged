# Contributing

Thanks for taking an interest. This is a non-commercial fan reimplementation of
**Zombie Farm 2**, maintained mostly by one person, so this guide is aimed at making
your change easy to review rather than at enforcing process for its own sake.

Read [PROVENANCE.md](PROVENANCE.md) first if you haven't — it explains what this
project is derived from, and the asset rules below follow from it.

## Before you start

**Open an issue first for anything non-trivial.** A bug fix or a doc correction can go
straight to a pull request. So can moving code out of a large file along the patterns in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), as long as behaviour is unchanged and it is the
only thing the pull request does. But gameplay changes, new systems, other refactors, and
anything touching the server, the save schema, or the security posture should start as an
issue so we can agree on the approach before you spend real time on it. Large unsolicited
pull requests are the most likely thing to sit unmerged.

**Check the Current Gaps section in the [README](README.md#current-gaps).** It lists
what's deliberately missing, partially implemented, or disabled. Items there are fair
game and already scoped.

## Setup

Requires [Node.js](https://nodejs.org) 20+ (CI runs the client on 20 and the server on 22,
which Wrangler 4 needs). Python 3 is only needed if you regenerate assets.

```bash
npm install
npm run dev          # http://localhost:5173
```

With no online config, the game runs fully client-side against `localStorage` — no
account, no server. **This is the right mode for most contributions.** Only set up the
Worker if you're actually changing the online layer; see
[server/README.md](server/README.md) for that path.

## Before you open a pull request

Run what CI runs. All of it passes on `main`, so anything red is yours:

```bash
npm test && npm run build

cd server
npm run migrations:check && npm run catalogs:check && npm run typecheck && npm test && npm run test:integration
```

If you only touched client code you can skip the server block, and vice versa — CI
runs both regardless.

## Where your code goes

Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) before adding a feature. The short version:

- A new panel or dialog is a new file in `src/ui/panels/` (`openX(hud, …)`), not a method on `Hud`.
- A new game rule or system is its own module with tests next to it, free of Pixi and the
  DOM where possible.
- `src/main.ts` gets only the few lines that wire it in. If the wiring is big, it becomes a
  `src/game/` module with a `Deps` interface.
- A new Worker route goes in its `server/src/routes/` module; `server/src/index.ts` only
  wires the middleware and calls each module's `registerX(app)`. A new gameplay command is a
  handler in `server/src/v3/commands/`, with one `case` line in `engine.ts`.
- `main.ts`, `hud.ts`, the Worker's `index.ts` and the other largest files have line ceilings,
  and every other source file in `src/` and `server/src/` has a 1,500-line limit
  (`src/fileSizeBudget.test.ts`). If your change hits one, move code out. Don't raise it.

## What makes a change easy to merge

**Keep it focused.** One concern per pull request. A bug fix plus an unrelated refactor
plus a formatting sweep is three reviews wearing a trenchcoat, and it will be slower
than three separate pull requests.

**Match the surrounding code.** There's no linter or formatter configured — TypeScript
strictness via `tsc` is the only automated style gate. Read the file you're editing and
match its naming, comment density, and idiom.

**Explain the "why" in the description, not just the "what".** The diff shows what
changed. The review needs to know what problem it solves and what you considered.

**Update the docs in the same change.** This repo has a documentation rule (see
[README](README.md#documentation-rule)): if you change gameplay behavior, asset
coverage, menus, the save schema, the online layer, or deployment, the README changes
in the same pull request. If your change opens or closes a known gap, edit the Current
Gaps list. Security-relevant server changes also update [SECURITY.md](SECURITY.md) and
[server/README.md](server/README.md). Stale docs are treated as a defect here, not a
follow-up.

**Add a test when the change is testable.** Client tests sit next to their source as
`*.test.ts`; server tests live in `server/test/`. The rendering, HUD, and DOM layers
are hard to test and largely untested — a well-argued "not practically testable" in the
description is accepted for those. Logic, economy, save, and server changes are
expected to come with tests.

## Localization

Read [docs/LOCALIZATION.md](docs/LOCALIZATION.md) when adding player-visible text.
Use the translation helpers at the display boundary, keep identifiers and saved
state in their original form, and include Chinese copy in the same change.
`npm test` checks the Chinese message inventory before running the test suite.
IPA-derived catalogs are kept separate from authored translations and retain
original asset provenance; do not commit the IPA itself.

## Areas with extra rules

**Assets.** Do not commit new art or audio extracted from the original game beyond
what's already here, and do not commit generated output that a `tools/prep_*.py` script
can produce — commit the script change instead. See
[Asset Provenance](README.md#asset-provenance): the assets under `public/assets/` are
not covered by this repo's license and are not redistributable.

**Asset URLs.** Every runtime asset path must go through `import.meta.env.BASE_URL`
(see `src/base.ts`). A hardcoded `/assets/...` works in dev and 404s on the deployed
GitHub Pages subpath, which is a nasty class of bug to catch late.

**Save schema.** Changes must load existing saves. Bump the version and add a migration
path rather than breaking players' farms; the online build additionally has to stay
compatible with server-held state.

**Server catalogs must not drift from their asset.** Several tables under `server/src/`
mirror a `public/assets/*.json` the client reads — the server charges and grants from its
copy, so a divergence means the Market shows one rule and the player gets another, silently.
Prefer **deriving** the table from the asset at module load (`rosterCatalog`,
`zombieCropCatalog`, `questCatalog` do this — drift becomes impossible). If it has to be
hand-typed, it needs a sync test: `catalog`→`farm.test.ts`, and `objectCatalogSync` /
`boostCatalogSync` / `raidCatalogSync` / `shopCatalogSync` for the rest. Copy the nearest
one. This is not hypothetical — the Brain Ticket shipped level-gated on the client and
ungated on the server because its table had no test.

**Server and security.** The server is authoritative for the economy, raids, and
gifting, and that's load-bearing anti-cheat rather than an implementation detail. Read
[SECURITY.md](SECURITY.md) before changing anything under `server/`. Never trust a
client-supplied outcome, quantity, or price. The one deliberate exception is the raid
`clientWin`/`clientLosses` concession, which is merged strictly one-way so it can only worsen
the submitting player's own result — if you touch that merge, preserve that property and say so
in the description. Database changes go in a new numbered file under `server/migrations/` —
never edit an applied migration.

**Battle simulation (`src/raid/`).** The server replays every raid with the same simulation
code to verify the result, so the client and the Worker must agree on every fight. A change
that alters how a fight plays out (damage, timing, targeting, waves, abilities, hazards) must
bump `RAID_RULESET_VERSION` in `src/raid/replay.ts` in the same pull request, and say so in the
description. The Worker then has to be deployed before the client, or every player's raid is
refused (`426 stale_ruleset`). Visual-only changes to the battle scene (art, effects, sound)
don't need a bump. If you can't tell which kind your change is, ask in the pull request.
Anything under `src/` that the server imports must stay free of the DOM and Pixi.

**Original-game fidelity.** Where behavior is recovered from the original binary,
matching it beats improving it, and the recovered numbers in `docs/mechanics/` win over
intuition. If you believe a recovered value is wrong, say so in the issue with your
evidence rather than quietly changing it.

## Reporting bugs

Include what you did, what you expected, what happened, and whether you were in offline
or online mode — that last one narrows things down fast. Browser and device matter for
rendering and touch issues. Console errors are the single most useful thing you can
paste.

In a dev build (`npm run dev`), `window.ZF` exposes debug handles (app, world, field,
farmer, zombies, state, HUD, jobs, audio, save manager, quests, quest bus, periodic
quests, raids, and helpers like `ZF.runRaid`) if you want to poke at live state. It is
compiled out of production bundles, so it won't be there on the deployed site — for a
report from a player, Settings → Diagnostics is the equivalent.

Security-relevant bugs — anything letting a client forge currency, items, raid
outcomes, or another player's state — should not be filed as a public issue. See
[SECURITY.md](SECURITY.md).

## Licensing

Code you contribute is under the [MIT License](LICENSE). Game assets are excluded and
remain the property of their owners.
