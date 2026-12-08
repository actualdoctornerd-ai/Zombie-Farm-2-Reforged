// The writer lease: which of a player's open tabs may write. See v3/writer.ts.

import * as writer from "../v3/writer";
import { writerCredential } from "../http/middleware";
import type { App } from "../http/context";

/** Acquire, release and read the writer lease. */
export function registerWriterRoutes(app: App): void {
  app.post("/writer/acquire", async (c) => {
    const body: Record<string, unknown> = await c.req.json<Record<string, unknown>>().catch(() => ({}));
    if (typeof body.clientId !== "string" || body.clientId.length < 8 || body.clientId.length > 128 ||
        typeof body.token !== "string" || body.token.length < 32 || body.token.length > 256 ||
        !Number.isSafeInteger(body.observedGeneration) || typeof body.takeover !== "boolean") {
      return c.json({ error: "bad_writer_request" }, 400);
    }
    const result = await writer.acquire(c.env.DB, c.get("accountId"), c.get("sessionId"), {
      clientId: body.clientId,
      token: body.token,
      observedGeneration: Number(body.observedGeneration),
      takeover: body.takeover,
    }, Date.now());
    if (result.status !== 200) return c.json({ error: result.error, writerGeneration: result.generation }, result.status);
    return c.json({ ok: true, writerGeneration: result.generation, accountVersion: result.accountVersion });
  });
  app.post("/writer/release", async (c) => {
    const released = await writer.release(
      c.env.DB, c.get("accountId"), c.get("sessionId"), writerCredential(c), Date.now()
    );
    return c.json({ ok: true, released });
  });
  app.get("/writer/status", async (c) => c.json(await writer.projection(
    c.env.DB, c.get("accountId"), c.get("sessionId"), writerCredential(c), Date.now()
  )));
}
