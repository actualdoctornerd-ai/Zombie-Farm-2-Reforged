// Line ceilings for the largest source files, client (src/) and Worker (server/src/), so
// they stop growing.
//
// main.ts and hud.ts once took 37% and 31% of all commits between them and were the
// first thing contributors hit a merge conflict in. They, Field.ts, BattleSim.ts,
// RaidScene.ts, the battle launcher and the Worker's index.ts and command engine were split
// in December 2026 (docs/ARCHITECTURE.md). A ceiling on each file is what keeps a split
// from undoing itself one feature at a time. The ceilings sit a little above each file's
// size at the split, so a bug fix fits, but a new feature does not.
//
// If this fails: move the new code into its own module (docs/ARCHITECTURE.md, "Where new
// code goes"). Lowering a ceiling after a split is welcome. Raising one is not the fix.
import { describe, expect, it } from "vitest";
// The app has no @types/node; the node test environment provides these at runtime.
// @ts-ignore
import { readdirSync, readFileSync, statSync } from "node:fs";

/** Files held near their size: the ones still over the general limit, and the thin
 *  dispatchers a split left behind, which must not grow back. Client paths are relative
 *  to src/; Worker paths start with server/src/. */
const CEILINGS: Record<string, number> = {
  // The composition root: it builds the game's objects in order and hands each src/game/
  // module its slice of them. 4,157 lines until December 2026; new behaviour belongs in a
  // src/game/ module (or a new one), with main() only calling it.
  "main.ts": 1_650,
  "raid/replay.ts": 1_700,
  "net/economy.ts": 1_600,
  // Split into raid/sim/ in December 2026; its forwarder block sits right at the limit.
  "raid/BattleSim.ts": 1_550,
  // Each launch mode (story raid, Endless, PvP, Epic Boss) lives in game/battle/; this
  // file keeps only what they share. A new mode gets its own module there.
  "game/battleLaunch.ts": 250,
  // The Worker's command engine is now the batch loop and a dispatch switch; each
  // command's rule is a handler in server/src/v3/commands/, never a case body here.
  "server/src/v3/engine.ts": 350,
  // The Worker entry was 2,173 lines until December 2026. It is now the request pipeline
  // alone (middleware in order, then registerX(app) per routes/ module); a route belongs in
  // server/src/routes/, never here.
  "server/src/index.ts": 450,
};

/** Every other non-test source file. */
const GENERAL_LIMIT = 1_500;

/** Each source tree, and the prefix its paths carry in CEILINGS and in failure messages. */
const ROOTS = [
  { prefix: "", url: new URL("./", import.meta.url) },
  { prefix: "server/src/", url: new URL("../server/src/", import.meta.url) },
];

function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (root: URL, prefix: string, dir: string) => {
    for (const name of readdirSync(new URL(dir, root)) as string[]) {
      const rel = dir + name;
      if (statSync(new URL(rel, root)).isDirectory()) walk(root, prefix, rel + "/");
      else if (name.endsWith(".ts") && !name.endsWith(".test.ts") && !name.endsWith(".d.ts")) out.push(prefix + rel);
    }
  };
  for (const { prefix, url } of ROOTS) walk(url, prefix, "");
  return out;
}

function fileUrl(rel: string): URL {
  const root = ROOTS.find((r) => r.prefix && rel.startsWith(r.prefix)) ?? ROOTS[0];
  return new URL(rel.slice(root.prefix.length), root.url);
}

const lineCount = (rel: string): number =>
  (readFileSync(fileUrl(rel), "utf8") as string).split("\n").length;

describe("source file size budget", () => {
  it("keeps the large files under their ceilings", () => {
    const over = Object.entries(CEILINGS)
      .map(([rel, max]) => ({ rel, lines: lineCount(rel), max }))
      .filter((f) => f.lines > f.max)
      .map((f) => `${f.rel}: ${f.lines} lines (ceiling ${f.max})`);
    expect(over, "move code out instead of raising the ceiling (docs/ARCHITECTURE.md)").toEqual([]);
  });

  it("keeps every other source file under the general limit", () => {
    const over = sourceFiles()
      .filter((rel) => !(rel in CEILINGS))
      .map((rel) => ({ rel, lines: lineCount(rel) }))
      .filter((f) => f.lines > GENERAL_LIMIT)
      .map((f) => `${f.rel}: ${f.lines} lines`);
    expect(over, `split files over ${GENERAL_LIMIT} lines (docs/ARCHITECTURE.md)`).toEqual([]);
  });

  it("lists only files that still exist", () => {
    // A renamed or deleted file would otherwise sit in CEILINGS excusing nothing.
    const all = new Set(sourceFiles());
    expect(Object.keys(CEILINGS).filter((rel) => !all.has(rel))).toEqual([]);
  });
});
