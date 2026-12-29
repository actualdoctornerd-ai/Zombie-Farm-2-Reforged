import { describe, expect, it } from "vitest";
import { surviveDisconnect } from "../src/http/middleware";

// A request whose player lost signal is cancelled by Cloudflare unless waitUntil holds it.
// The account's operation marker is cleared in a `finally`, so a cancelled one locked the
// player out of every invasion for two minutes.
describe("surviveDisconnect", () => {
  it("hands the Worker the whole operation, cleanup included", async () => {
    const steps: string[] = [];
    let held: Promise<unknown> | undefined;
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    const response = surviveDisconnect({ executionCtx: { waitUntil: (p) => { held = p; } } }, async () => {
      try { await gate; steps.push("work"); return "ok"; } finally { steps.push("released"); }
    });
    expect(held, "registered before the work finishes").toBeDefined();
    finish();
    await held;
    expect(steps).toEqual(["work", "released"]);
    expect(await response).toBe("ok");
  });

  it("still reports a failure to the caller, and never through waitUntil", async () => {
    let held: Promise<unknown> | undefined;
    const response = surviveDisconnect({ executionCtx: { waitUntil: (p) => { held = p; } } },
      async () => { throw new Error("boom"); });
    await expect(response).rejects.toThrow("boom");
    await expect(held).resolves.toBeUndefined();
  });

  it("runs where there is no execution context", async () => {
    const c = { get executionCtx(): never { throw new Error("no context"); } };
    await expect(surviveDisconnect(c, async () => 7)).resolves.toBe(7);
  });
});
