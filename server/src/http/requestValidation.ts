// Shape checks for what clients send: the legacy presentation blob's fields and every
// gameplay command. A request that fails here never reaches the engine.

import { MAX_PRESENTATION_FALLEN } from "../presentationLimits";
import {
  COMMAND_BATCH_LIMIT, EPIC_BOSS_TOKEN_GRANT_LIMIT, FARM_BULK_LIMIT, GAMEPLAY_PROTOCOL,
  MAX_BOOST_BUY_COUNT, MAX_PEN_SLOTS, type CommandBatchRequest, type GameplayCommand,
} from "../../../src/net/protocol";

/** One entry of a LEGACY client's graveyard.
 *
 *  The graveyard is server-owned now (fallen_v3, migration 0047): current clients
 *  read it from the bootstrap and never write it here. This check survives only so
 *  a client built before that table — which still puts `fallen` and
 *  `objectLayout[].memorial` in its presentation blob — is not rejected wholesale,
 *  which would stop its object positions and zombie names from saving too. The
 *  contents are ignored on read; only shape and size are enforced. */
export function validFallenEntry(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  const str = (v: unknown, max: number) =>
    typeof v === "string" && [...v].length <= max && !/[\u0000-\u001f\u007f]/.test(v);
  const num = (v: unknown, max: number) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max;
  return /^[A-Za-z0-9_-]{1,80}$/.test(String(row.id ?? "")) &&
    /^[A-Za-z0-9_-]{1,80}$/.test(String(row.key ?? "")) &&
    (row.name === undefined || str(row.name, 24)) &&
    (row.color === undefined || (Array.isArray(row.color) && row.color.length === 3 &&
      row.color.every((channel) => num(channel, 255)))) &&
    num(row.mutation, Number.MAX_SAFE_INTEGER) && num(row.invasions, 1e9) &&
    num(row.diedAt, Number.MAX_SAFE_INTEGER);
}

/** The client's saved farm line-ups (`ui.teams`): a name plus the account's own
 *  zombie ids. Cosmetic and client-authored — assembling a team only issues the
 *  ordinary roster.status commands this Worker validates one by one, so there is
 *  nothing here to check against. Bounded like every other client-authored shape
 *  purely so it cannot crowd out the rest of a 128 KB blob. Absent, or written by
 *  a client that predates teams, is fine. */
export function validTeamList(value: unknown): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value) || value.length > 16) return false;
  return value.every((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    const row = entry as { id?: unknown; name?: unknown; members?: unknown };
    return typeof row.id === "string" && /^[A-Za-z0-9_-]{1,32}$/.test(row.id) &&
      typeof row.name === "string" && [...row.name].length <= 24 &&
      !/[\u0000-\u001f\u007f]/.test(row.name) &&
      Array.isArray(row.members) && row.members.length <= 64 &&
      row.members.every((id) => typeof id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(id));
  });
}

/** The client's lifetime statistics tally (see the client's src/stats.ts). Cosmetic
 *  and client-authored like the Almanac: nothing on the server reads it back, and no
 *  price, gate or reward consults it. Bounded here for the same reason the Almanac is
 *  — a presentation blob must not be a place to park unbounded data. */
export function validStatsBlob(value: unknown): boolean {
  if (value === undefined) return true;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const stats = value as Record<string, unknown>;
  const counter = (n: unknown) =>
    n === undefined || (typeof n === "number" && Number.isSafeInteger(n) && n >= 0);
  for (const [key, entry] of Object.entries(stats)) {
    if (key === "harvested") continue;
    if (!/^[A-Za-z][A-Za-z0-9]{0,31}$/.test(key) || !counter(entry)) return false;
  }
  const harvested = stats.harvested;
  if (harvested === undefined) return true;
  if (!harvested || typeof harvested !== "object" || Array.isArray(harvested)) return false;
  const crops = Object.entries(harvested as Record<string, unknown>);
  return crops.length <= 512 && crops.every(([key, n]) =>
    /^[A-Za-z0-9_.-]{1,80}$/.test(key) &&
    typeof n === "number" && Number.isSafeInteger(n) && n >= 0);
}

/**
 * The lifetime tally to splice into an incoming presentation write, or undefined to
 * store the write as it stands.
 *
 * The blob is stored WHOLESALE, and a client built before the tally existed sends a
 * `ui` object with no `stats` in it. That write is otherwise perfectly good and must
 * keep being accepted — but taken verbatim it erases the account's counters, and the
 * next updated client to sign in reads the silence as a farm that has never harvested
 * anything. So a write that says nothing about the tally leaves the stored one alone,
 * rather than deleting it. A client that DOES send one is authoritative over it (the
 * counters are client-authored; see the client's src/stats.ts).
 *
 * Only "no opinion" is protected. Nothing here can raise a counter, and nothing reads
 * these numbers back as truth.
 */
export function statsToCarryForward(
  incoming: Record<string, unknown>,
  stored: Record<string, unknown> | null
): unknown {
  const sent = (incoming.ui as { stats?: unknown } | undefined)?.stats;
  if (sent !== undefined) return undefined;
  return (stored?.ui as { stats?: unknown } | undefined)?.stats;
}

export function validFallenList(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) &&
    value.length <= MAX_PRESENTATION_FALLEN && value.every(validFallenEntry));
}

const commandString = (value: unknown, max = 128): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max;

const commandInt = (value: unknown): value is number => Number.isSafeInteger(value);

/** The door every gameplay command must pass before the engine sees it. A type
 *  missing here is refused as `bad_command_batch`, which kills the WHOLE batch —
 *  so an omission doesn't degrade one action, it pauses the player's farm for good
 *  (the outbox persists, and the rebuilt batch carries the same command). Exported
 *  so a test can hold it against the client's GameplayCommand union; engine tests
 *  call the engine directly and cannot catch a gap here. */
export const validGameplayCommand = (value: unknown): value is GameplayCommand => {
  if (!value || typeof value !== "object") return false;
  const command = value as Record<string, unknown>;
  switch (command.type) {
    case "writer.claim": return true;
    case "farm.plow": case "farm.harvest": case "farm.remove":
      return commandInt(command.oc) && commandInt(command.or);
    case "farm.move":
      return commandInt(command.oc) && commandInt(command.or) &&
        commandInt(command.toOc) && commandInt(command.toOr);
    case "farm.plant":
      return commandInt(command.oc) && commandInt(command.or) && commandString(command.cropKey) &&
        (command.fertilized === undefined || typeof command.fertilized === "boolean");
    // Bulk forms. FARM_BULK_LIMIT is the whole board (289 plots), so the cap bounds the
    // payload without ever refusing a legitimate full-farm stroke. An empty list is
    // accepted and applies nothing — a length floor here would turn a harmless
    // client-side edge into `bad_command_batch`, which pauses the farm permanently.
    case "farm.plow_many":
      return Array.isArray(command.plots) && command.plots.length <= FARM_BULK_LIMIT &&
        command.plots.every((plot) => !!plot && typeof plot === "object" &&
          commandInt((plot as Record<string, unknown>).oc) &&
          commandInt((plot as Record<string, unknown>).or));
    case "farm.harvest_many":
    case "power.grow_many":
      return Array.isArray(command.plots) && command.plots.length <= FARM_BULK_LIMIT &&
        command.plots.every((plot) => !!plot && typeof plot === "object" &&
          commandInt((plot as Record<string, unknown>).oc) &&
          commandInt((plot as Record<string, unknown>).or));
    case "farm.plant_many":
      return commandString(command.cropKey) && Array.isArray(command.plots) &&
        command.plots.length <= FARM_BULK_LIMIT &&
        command.plots.every((entry) => {
          if (!entry || typeof entry !== "object") return false;
          const plot = entry as Record<string, unknown>;
          return commandInt(plot.oc) && commandInt(plot.or) &&
            (plot.fertilized === undefined || typeof plot.fertilized === "boolean");
        });
    case "power.buy":
      return commandString(command.key) && (command.count === undefined ||
        (commandInt(command.count) && command.count >= 1 && command.count <= MAX_BOOST_BUY_COUNT));
    case "power.use":
      return commandString(command.key) && (command.oc === undefined || commandInt(command.oc)) &&
        (command.or === undefined || commandInt(command.or)) &&
        (command.target === undefined || command.target === "zombie_pot") &&
        (command.skipZombies === undefined || typeof command.skipZombies === "boolean");
    case "object.buy":
      return commandString(command.catalogKey) &&
        (command.clientInstanceId === undefined || commandString(command.clientInstanceId));
    case "object.refund": return commandString(command.instanceId);
    case "object.upgrade": return commandString(command.instanceId) && commandString(command.catalogKey);
    case "object.status":
      return commandString(command.instanceId) && (command.status === "placed" || command.status === "stored");
    case "object.harvest_trees":
      return Array.isArray(command.instanceIds) && command.instanceIds.length <= 225 &&
        command.instanceIds.every((id) => commandString(id));
    case "storage.claim":
      return commandString(command.itemName) &&
        (command.clientInstanceId === undefined || commandString(command.clientInstanceId));
    case "storage.refund": return commandString(command.itemName);
    case "storage.move":
      return commandString(command.itemKey) && (command.direction === "store" || command.direction === "take") &&
        commandInt(command.quantity);
    case "roster.sell": return commandString(command.unitId);
    case "roster.status": return commandString(command.unitId) && typeof command.stored === "boolean";
    case "roster.combine_start":
      return commandString(command.potId) && commandString(command.parentAId) &&
        commandString(command.parentBId) &&
        (command.playerLevel === undefined || (commandInt(command.playerLevel) && command.playerLevel >= 1));
    case "roster.combine":
      return commandString(command.parentAId) && commandString(command.parentBId) &&
        (command.potId === undefined || commandString(command.potId)) &&
        (command.stored === undefined || typeof command.stored === "boolean") &&
        (command.playerLevel === undefined || (commandInt(command.playerLevel) && command.playerLevel >= 1));
    case "shop.size": return commandInt(command.size) && (command.currency === "gold" || command.currency === "brains");
    case "shop.climate": return commandString(command.terrain);
    case "farmer.buy": return commandInt(command.headId);
    case "farmer.equip": return commandInt(command.headId);
    case "farmer.bonus": return command.headId === null || commandInt(command.headId);
    case "pet.buy": return commandString(command.petKey);
    case "pet.equip": return command.petKey === null || commandString(command.petKey);
    case "pet.pen":
      // "" is an empty pen slot (src/petPens.ts).
      return Array.isArray(command.petKeys) && command.petKeys.length <= MAX_PEN_SLOTS &&
        command.petKeys.every((key) => key === "" || commandString(key));
    case "memorial.enshrine":
      return commandString(command.instanceId) && commandString(command.unitId) &&
        (command.name === undefined || commandString(command.name, 64));
    case "memorial.clear": return commandString(command.instanceId);
    case "quest.periodic_claim":
      return (command.scope === "daily" || command.scope === "weekly") &&
        commandString(command.questId, 64);
    case "quest.periodic_author":
      return (command.scope === "daily" || command.scope === "weekly") &&
        commandInt(command.level) && command.level >= 1 && command.level <= 200;
    case "epicBoss.token":
      return commandString(command.runId) &&
        (command.count === undefined ||
          (commandInt(command.count) && command.count >= 1 && command.count <= EPIC_BOSS_TOKEN_GRANT_LIMIT));
    case "tutorial.complete": return true;
    default: return false;
  }
};

export const validCommandBatch = (body: unknown): body is CommandBatchRequest => {
  if (!body || typeof body !== "object") return false;
  const b = body as Partial<CommandBatchRequest>;
  if (b.protocolVersion !== GAMEPLAY_PROTOCOL || typeof b.deviceId !== "string" || b.deviceId.length < 8 || b.deviceId.length > 128) return false;
  if (typeof b.batchId !== "string" || b.batchId.length < 8 || b.batchId.length > 128) return false;
  if (!Number.isSafeInteger(b.firstSequence) || !Number.isSafeInteger(b.expectedAccountVersion) || !Number.isSafeInteger(b.writerGeneration)) return false;
  if (!Array.isArray(b.commands) || b.commands.length < 1 || b.commands.length > COMMAND_BATCH_LIMIT) return false;
  return b.commands.every((entry, index) =>
    !!entry && typeof entry === "object" && entry.sequence === (b.firstSequence as number) + index &&
    validGameplayCommand(entry.command)
  );
};

/** Why a batch failed `validCommandBatch`, in a form that is safe to log.
 *
 *  This is the one rejection in the system with no recovery: the client returns the
 *  commands to its outbox, rebuilds an identical envelope, and is refused again — so a
 *  single unacceptable command pauses that farm across reloads, for good. It was also
 *  the ONLY rejection path with no `slog` line, which meant the failure mode we most
 *  need to see left no trace on the server at all; the player's own toast was the only
 *  evidence anywhere.
 *
 *  Deliberately shape-only. Command TYPES are named (that is what identifies the
 *  offending client build), but no field values are read out — a batch that reached
 *  here is by definition untrusted input, and its payload is nobody's business. */
export function describeInvalidBatch(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object") return { reason: "not_an_object" };
  const b = body as Partial<CommandBatchRequest>;
  const commands = Array.isArray(b.commands) ? b.commands : null;
  const label = (entry: unknown): string => {
    if (!entry || typeof entry !== "object") return "<malformed>";
    const command = (entry as { command?: unknown }).command;
    if (!command || typeof command !== "object") return "<no-command>";
    const type = (command as { type?: unknown }).type;
    return typeof type === "string" ? type.slice(0, 64) : "<untyped>";
  };
  // Envelope problems come first: with a bad envelope the command list has not been
  // judged at all, so naming a command as the culprit would be a guess.
  const envelope =
    b.protocolVersion !== GAMEPLAY_PROTOCOL ? "protocol_version"
    : typeof b.deviceId !== "string" || b.deviceId.length < 8 || b.deviceId.length > 128 ? "device_id"
    : typeof b.batchId !== "string" || b.batchId.length < 8 || b.batchId.length > 128 ? "batch_id"
    : !Number.isSafeInteger(b.firstSequence) ? "first_sequence"
    : !Number.isSafeInteger(b.expectedAccountVersion) ? "expected_account_version"
    : !Number.isSafeInteger(b.writerGeneration) ? "writer_generation"
    : !commands ? "commands_not_array"
    : commands.length < 1 ? "commands_empty"
    : commands.length > COMMAND_BATCH_LIMIT ? "commands_too_many"
    : null;
  if (envelope || !commands) {
    return { reason: "envelope", field: envelope ?? "commands_not_array",
      protocolVersion: typeof b.protocolVersion === "number" ? b.protocolVersion : null,
      commandCount: commands?.length ?? null };
  }
  const index = commands.findIndex((entry, at) =>
    !entry || typeof entry !== "object" || entry.sequence !== (b.firstSequence as number) + at ||
    !validGameplayCommand(entry.command));
  const offender = index >= 0 ? commands[index] : null;
  return {
    reason: "command",
    index,
    // The refused command, plus the whole batch's shape: a type that is valid on its
    // own but arrives in an order the server does not expect looks identical to an
    // unknown type unless the neighbours are visible too.
    commandType: label(offender),
    sequenceOk: !!offender && typeof offender === "object" &&
      offender.sequence === (b.firstSequence as number) + index,
    commandCount: commands.length,
    types: [...new Set(commands.map(label))].slice(0, 12),
  };
}
