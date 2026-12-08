// Line ceilings for the largest source files, client (src/) and Worker (server/src/), so
// they stop growing.
//
// main.ts and hud.ts once took 37% and 31% of all commits between them and were the
// first thing contributors hit a merge conflict in. They, BattleSim.ts, RaidScene.ts and the
// Worker's index.ts were split in December 2026 (docs/ARCHITECTURE.md). A ceiling on each
// file is what keeps a split from undoing itself one feature at a time. The ceilings sit a
// little above each file's size at the split, so a bug fix fits, but a new feature does not.
//
// If this fails: move the new code into its own module (docs/ARCHITECTURE.md, "Where new
// code goes"). Lowering a ceiling after a split is welcome. Raising one is not the fix.
import { describe, expect, it } from "vitest";
// The app has no @types/node; the node test environment provides these at runtime.
// @ts-ignore
import { readdirSync, readFileSync, statSync } from "node:fs";

/** The files that were already over the general limit, each held near its current size.
 *  Client paths are relative to src/; Worker paths start with server/src/. */
const CEILINGS: Record<string, number> = {
  "main.ts": 4_300,
  "Field.ts": 2_700,
  "hud.ts": 2_250,
  "game/battleLaunch.ts": 1_900,
  "raid/replay.ts": 1_700,
  "net/economy.ts": 1_600,
  // Split into raid/sim/ in December 2026; its forwarder block sits right at the limit.
  "raid/BattleSim.ts": 1_550,
  // The Worker's command engine: one switch over every gameplay command.
  "server/src/v3/engine.ts": 1_850,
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
