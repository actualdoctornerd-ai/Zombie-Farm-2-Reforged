import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The source text of the Worker's HTTP layer: the entry (index.ts) plus every module
 *  under http/ and routes/ that it wires in. For tests that pin a rule about the code
 *  itself ("no route re-hardcodes this bound"), which must keep holding wherever a
 *  route is moved to. */
export function workerHttpSource(): string {
  const src = (rel: string) => fileURLToPath(new URL(`../src/${rel}`, import.meta.url));
  const files = ["index.ts"];
  for (const dir of ["http", "routes"]) {
    for (const name of readdirSync(src(dir)).sort()) if (name.endsWith(".ts")) files.push(`${dir}/${name}`);
  }
  return files.map((f) => readFileSync(src(f), "utf8")).join("\n");
}
