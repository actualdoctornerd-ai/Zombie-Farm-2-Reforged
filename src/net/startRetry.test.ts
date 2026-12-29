import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe("starting a fight while the farm is still saving", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv("VITE_API_URL", "https://api.test");
    const session = JSON.stringify({ token: "s", accountId: "a", username: "P", friendCode: "AAAA-BBBB" });
    const store = { getItem: (key: string) => key === "zf2r.v3.session" ? session : null, setItem() {}, removeItem() {} };
    vi.stubGlobal("localStorage", store);
    vi.stubGlobal("sessionStorage", { ...store, getItem: () => null });
    vi.resetModules();
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it("waits out a busy account and then starts", async () => {
    const fetch = vi.fn()
      .mockImplementationOnce(async () => reply(409, { error: "operation_in_progress" }))
      .mockImplementationOnce(async () => reply(409, { error: "operation_in_progress" }))
      .mockImplementation(async () => reply(200, { ok: true, sessionId: "r1" }));
    vi.stubGlobal("fetch", fetch);
    const api = await import("./api");
    const started = api.raidStart(false, 1, ["z"]);
    await vi.runAllTimersAsync();
    expect((await started).sessionId).toBe("r1");
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("gives up eventually", async () => {
    const fetch = vi.fn(async () => reply(409, { error: "operation_in_progress" }));
    vi.stubGlobal("fetch", fetch);
    const api = await import("./api");
    const refused = expect(api.raidStart(false, 1, ["z"])).rejects.toMatchObject({ code: "operation_in_progress" });
    await vi.runAllTimersAsync();
    await refused;
    expect(fetch).toHaveBeenCalledTimes(api.START_BUSY_RETRY_MS.length + 1);
  });

  it("never repeats a start whose answer was lost: the fight may have begun", async () => {
    const fetch = vi.fn(async () => { throw new TypeError("network"); });
    vi.stubGlobal("fetch", fetch);
    const api = await import("./api");
    await expect(api.raidStart(false, 1, ["z"])).rejects.toMatchObject({ code: "offline" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
