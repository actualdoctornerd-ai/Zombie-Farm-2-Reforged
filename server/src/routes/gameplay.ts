// The protocol-v3 gameplay surface: bootstrap, command batches, the presentation blob and
// saved farm layouts.

import type { Bindings } from "../env";
import { MAX_FUNCTIONAL_OBJECTS } from "../v3/engine";
import { MAX_PRESENTATION_BYTES } from "../presentationLimits";
import { readFarmLayouts, writeFarmLayouts } from "../farmLayouts";
import {
  CLIENT_INTEGRITY_VERSION, GAMEPLAY_PROTOCOL, type PresentationRequest,
} from "../../../src/net/protocol";
import * as v3 from "../v3/db";
import * as v3Raid from "../v3/raid";
import * as v3EpicBoss from "../v3/epicBoss";
import * as v3Pvp from "../v3/pvp";
import * as writer from "../v3/writer";
import { writerCredential } from "../http/middleware";
import { accountHash, endlessEnabled, metric, mutationsHalted, slog } from "../http/context";
import type { App } from "../http/context";
import { pvpEnabled } from "./pvp";
import {
  describeInvalidBatch, statsToCarryForward, validCommandBatch, validFallenEntry, validFallenList,
  validStatsBlob, validTeamList,
} from "../http/requestValidation";

export const minProtocolVersion = (env: Bindings): number => {
  const value = Number(env.MIN_PROTOCOL_VERSION ?? GAMEPLAY_PROTOCOL);
  return Number.isInteger(value) && value > 0 ? value : GAMEPLAY_PROTOCOL;
};

/** /bootstrap, /commands, /presentation and /farm-layouts. */
export function registerGameplayRoutes(app: App): void {
  // One read after authentication initializes and returns every projection needed by
  // gameplay. It never takes writer ownership.
  app.post("/bootstrap", async (c) => {
    const started = performance.now();
    const accountId = c.get("accountId");
    const now = Date.now();
    // Session expiry is a read-time invariant, not something that waits for the
    // player to start the same activity again. This prevents abandoned fights from
    // leaving a roster locked or blocking the other battle mode indefinitely.
    await v3Raid.expireLiveRaid(c.env.DB, accountId, now);
    await v3EpicBoss.expireLiveEpicBoss(c.env.DB, accountId, now);
    await v3Pvp.expireLivePvp(c.env.DB, accountId, now);
    const writerState = await writer.projection(
      c.env.DB, accountId, c.get("sessionId"), writerCredential(c), now
    );
    const response = await v3.bootstrap(
      c.env.DB,
      accountId,
      now,
      !(await mutationsHalted(c)),
      minProtocolVersion(c.env),
      writerState
    );
    // Feature capability, not state: the client shows its Invasions surfaces only when
    // this Worker will accept /raid/pvp/start, so launching PvP is ONE Worker-var flip
    // with no client redeploy and no dead button in the meantime.
    const pvpOn = pvpEnabled(c.env);
    // When the farm was last invaded, for the client's "you were invaded" dot. Folded in
    // HERE rather than inside v3.bootstrap because the other caller of that projection is
    // /friends/:id/save, which throws the social block away — a visit must not pay for a
    // query nobody reads. Skipped outright when PvP is parked: no fights, no dot.
    const lastInvadedAt = pvpOn ? await v3Pvp.lastInvadedAt(c.env.DB, accountId) : null;
    const payload = {
      ...response,
      pvpEnabled: pvpOn,
      endlessEnabled: endlessEnabled(c.env),
      social: { ...response.social, lastInvadedAt },
    };
    metric("bootstrap", accountId, started, { payloadBytes: JSON.stringify(payload).length });
    return c.json(payload);
  });
  app.post("/commands", async (c) => {
    const started = performance.now();
    const accountId = c.get("accountId");
    if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);
    const body = await c.req.json<unknown>().catch(() => null);
    if (!validCommandBatch(body)) {
      // "alert", not "warn": this is unrecoverable for the account that hit it (see
      // describeInvalidBatch), so it wants to be findable without knowing to look.
      slog("command_batch_invalid", {
        account: accountHash(accountId),
        build: c.req.header("X-Client-Build") ?? "unknown",
        integrityVersion: c.req.header("X-Integrity-Version") ?? "none",
        ...describeInvalidBatch(body),
      }, "alert");
      return c.json({ error: "bad_command_batch" }, 400);
    }
    const credential = writerCredential(c);
    if (c.req.header("X-Integrity-Version") === String(CLIENT_INTEGRITY_VERSION) &&
        (!credential || body.deviceId !== credential.clientId || body.takeWriter)) {
      return c.json({ error: "bad_writer_command" }, 400);
    }
    if (body.protocolVersion < minProtocolVersion(c.env)) {
      return c.json({ error: "update_required", minimumProtocolVersion: minProtocolVersion(c.env) }, 426);
    }
    const result = await v3.applyBatch(c.env.DB, accountId, body, Date.now());
    metric("commands", accountId, started, {
      build: c.req.header("X-Client-Build") ?? "unknown",
      commands: body.commands.length,
      commandsPerBatch: body.commands.length,
      affectedPlots: new Set(body.commands.flatMap((entry) =>
        "oc" in entry.command && "or" in entry.command ? [`${entry.command.oc}:${entry.command.or}`] : [])).size,
      affectedTrees: body.commands.reduce((count, entry) =>
        count + (entry.command.type === "object.harvest_trees" ? new Set(entry.command.instanceIds).size : 0), 0),
      d1RowsRead: 9,
      d1RowsWritten: result.status === 200 ? 5 : 0,
      commandRejections: result.status === 200
        ? result.response.results.filter((entry) => entry.status === "rejected" || entry.status === "dependency_failed").length
        : 0,
      payloadBytes: Number(c.req.header("content-length") ?? 0),
      status: result.status,
      rejection: result.status === 200 ? undefined : result.error,
    });
    if (result.status === 200) return c.json(result.response);
    if (result.status === 429 && result.body?.retryAfterMs) c.header("Retry-After", String(Math.ceil(Number(result.body.retryAfterMs) / 1000)));
    return c.json({ error: result.error, ...result.body }, result.status);
  });
  app.put("/presentation", async (c) => {
    const started = performance.now();
    const accountId = c.get("accountId");
    if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);
    const body = await c.req.json<PresentationRequest>().catch(() => null);
    if (!body || body.protocolVersion !== GAMEPLAY_PROTOCOL || !Number.isSafeInteger(body.expectedVersion) ||
        !body.data || typeof body.data !== "object" || Array.isArray(body.data)) {
      return c.json({ error: "bad_presentation" }, 400);
    }
    const presentationKeys = new Set(["player", "farm", "objectLayout", "rosterLayout", "zombiePot", "zombiePots", "tutorial", "ui", "settings", "camera", "selections", "almanac", "fallen"]);
    const pot = body.data.zombiePot as Record<string, unknown> | undefined;
    const validPot = pot === undefined || (!!pot && typeof pot === "object" && !Array.isArray(pot) &&
      typeof pot.parentAId === "string" && pot.parentAId.length <= 80 &&
      typeof pot.parentBId === "string" && pot.parentBId.length <= 80 &&
      typeof pot.keyA === "string" && typeof pot.keyB === "string" &&
      Number.isFinite(pot.startedAt) && Number.isFinite(pot.finishAt));
    const pots = body.data.zombiePots as Record<string, Record<string, unknown>> | undefined;
    const validPots = pots === undefined || (!!pots && typeof pots === "object" && !Array.isArray(pots) &&
      Object.keys(pots).length <= 3 && Object.entries(pots).every(([id, job]) =>
        /^[A-Za-z0-9_-]{1,80}$/.test(id) && !!job && typeof job === "object" && !Array.isArray(job) &&
        typeof job.parentAId === "string" && job.parentAId.length <= 80 &&
        typeof job.parentBId === "string" && job.parentBId.length <= 80 &&
        typeof job.keyA === "string" && typeof job.keyB === "string" &&
        Number.isFinite(job.startedAt) && Number.isFinite(job.finishAt)
      ));
    const rosterLayout = body.data.rosterLayout as unknown;
    const validRosterLayout = rosterLayout === undefined || (Array.isArray(rosterLayout) &&
      rosterLayout.length <= 512 && rosterLayout.every((entry) => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
        const row = entry as { id?: unknown; name?: unknown; favorite?: unknown };
        if (row.favorite !== undefined && typeof row.favorite !== "boolean") return false;
        if (typeof row.id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(row.id)) return false;
        return row.name === undefined || (typeof row.name === "string" &&
          [...row.name].length <= 24 && !/[\u0000-\u001f\u007f]/.test(row.name));
      }));
    // Zombie Almanac lifetime-discovery counts (cosmetic, client-authored). Bounded
    // like the other presentation shapes so a hostile client can't bloat the blob.
    const almanac = body.data.almanac as { discovered?: unknown } | undefined;
    const validAlmanac = almanac === undefined || (!!almanac && typeof almanac === "object" &&
      !Array.isArray(almanac) && (() => {
        const discovered = almanac.discovered;
        return discovered === undefined || (!!discovered && typeof discovered === "object" &&
          !Array.isArray(discovered) && Object.keys(discovered).length <= 512 &&
          Object.entries(discovered).every(([key, count]) =>
            /^[A-Za-z0-9_-]{1,80}$/.test(key) &&
            typeof count === "number" && Number.isSafeInteger(count) && count >= 1 && count <= 1_000_000));
      })());
    // The graveyard: zombies lost in an invasion, kept only so a Memorial Statue can
    // show one. Client-authored and cosmetic like the Almanac — the server deletes a
    // casualty outright and keeps no record of it, so there is nothing here to check
    // against. Bounded the same way: a hostile client must not be able to inflate the
    // blob, and none of these fields is ever read back as gameplay truth.
    const validFallen = validFallenList(body.data.fallen);
    // Saved farm line-ups ride the `ui` blob (see the client's SaveManager).
    const ui = body.data.ui as { teams?: unknown; stats?: unknown } | undefined;
    const validUi = ui === undefined ||
      (!!ui && typeof ui === "object" && !Array.isArray(ui) &&
        validTeamList(ui.teams) && validStatsBlob(ui.stats));
    const objectLayout = body.data.objectLayout as unknown;
    // Derived, NOT a literal 512, and one MORE than the object cap. A farm may hold
    // MAX_FUNCTIONAL_OBJECTS server objects, and the layout carries one thing the object
    // document never does: the free starter shed, which is presentation-only until it is
    // upgraded (`adoptsFreeStarterShed`) and which `reconcileObjectLayouts` deliberately
    // exempts from tombstone pruning for exactly that reason. So a player who fills their
    // farm to the cap sends 513 layouts against a bound of 512, and the whole presentation
    // write is refused — every zombie name, team, Almanac entry, camera position and
    // lifetime counter stops saving, silently and for good, for the most decorated farms
    // in the game. Two independently-written copies of one number is what made that
    // possible; there is now one.
    const validObjectLayout = objectLayout === undefined || (Array.isArray(objectLayout) &&
      objectLayout.length <= MAX_FUNCTIONAL_OBJECTS + 1 && objectLayout.every((entry) => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
        const row = entry as { id?: unknown; key?: unknown; oc?: unknown; or?: unknown;
          rotation?: unknown; turn?: unknown; skin?: unknown; memorial?: unknown };
        return typeof row.id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(row.id) &&
          (row.key === undefined || row.key === "storage01") &&
          Number.isSafeInteger(row.oc) && Number(row.oc) >= 0 && Number(row.oc) < 128 &&
          Number.isSafeInteger(row.or) && Number(row.or) >= 0 && Number(row.or) < 128 &&
          (row.rotation === undefined || row.rotation === 0 || row.rotation === 1) &&
          // A road bend stores which corner it is turned to instead of a mirror flag.
          (row.turn === undefined ||
            (Number.isSafeInteger(row.turn) && Number(row.turn) >= 0 && Number(row.turn) < 8)) &&
          // A cosmetic appearance override: the catalog key of an earlier shed whose
          // art this object wears. Bounded as a catalog key and nothing more — which
          // skin is legal for which object is the client's ladder to know, and it is
          // re-checked there on the way back in (src/objectSkins.ts). It can never buy
          // capacity: the object document, not this blob, says what tier is placed.
          (row.skin === undefined ||
            (typeof row.skin === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(row.skin))) &&
          // A Memorial Statue carries the one zombie carved on it.
          (row.memorial === undefined || validFallenEntry(row.memorial));
      }));
    if (!Object.keys(body.data).every((key) => presentationKeys.has(key)) ||
        !validObjectLayout || !validRosterLayout || !validPot || !validPots || !validAlmanac ||
        !validFallen || !validUi) {
      return c.json({ error: "bad_presentation" }, 400);
    }
    // Carry a lifetime tally past a client too old to send one. The extra read happens
    // ONLY for such a client — an up-to-date one always sends the field, so the common
    // path is unchanged. Not atomic with the write, and it does not need to be: the
    // version CAS below rejects anything that landed in between, and the client retries.
    let data = body.data;
    if ((body.data.ui as { stats?: unknown } | undefined)?.stats === undefined) {
      const carried = statsToCarryForward(
        body.data, await v3.readPresentationData(c.env.DB, accountId)
      );
      if (carried !== undefined) {
        data = { ...body.data, ui: { ...(body.data.ui as Record<string, unknown> ?? {}), stats: carried } };
      }
    }
    const encoded = JSON.stringify(data);
    if (encoded.length > MAX_PRESENTATION_BYTES) return c.json({ error: "too_large" }, 413);
    const saved = await v3.writePresentation(c.env.DB, accountId, body.expectedVersion, data, Date.now());
    if (!saved) return c.json({ error: "presentation_conflict" }, 409);
    metric("presentation", accountId, started, { payloadBytes: encoded.length });
    return c.json(saved);
  });
  // Saved farm layouts (farmLayouts.ts). Whole-list replace: the client fetches, edits,
  // and writes the list back. A Worker deployed ahead of migration 0061 has no table, so
  // both routes answer 503 `layouts_unavailable` and the client keeps a local copy.
  app.get("/farm-layouts", async (c) => {
    try {
      return c.json({ layouts: await readFarmLayouts(c.env.DB, c.get("accountId")) });
    } catch {
      return c.json({ error: "layouts_unavailable" }, 503);
    }
  });
  app.put("/farm-layouts", async (c) => {
    if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);
    const body = await c.req.json<{ layouts?: unknown }>().catch(() => null);
    try {
      if (!body || !await writeFarmLayouts(c.env.DB, c.get("accountId"), body.layouts, Date.now())) {
        return c.json({ error: "bad_layouts" }, 400);
      }
    } catch {
      return c.json({ error: "layouts_unavailable" }, 503);
    }
    return c.json({ ok: true });
  });
}
