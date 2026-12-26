import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../net/api";
import { completeMarketTrade } from "./marketTrade";

const wait = async () => {};
/** `replies` in order: a value to return, or an Error to throw. */
const trade = (replies: unknown[], adopt: () => Promise<void> = async () => {}) => {
  const send = vi.fn(async () => {
    const next = replies.shift();
    if (next instanceof Error) throw next;
    return next;
  });
  const spy = vi.fn(adopt);
  return { send, adopt: spy, run: () => completeMarketTrade({ send, adopt: spy, wait }) };
};

describe("completeMarketTrade", () => {
  it("asks again when the reply is lost, and reports the finished trade", async () => {
    const t = trade([new ApiError(0, "offline"), new ApiError(502, "http_502"), "done"]);
    await expect(t.run()).resolves.toBe("done");
    expect(t.send).toHaveBeenCalledTimes(3);
    expect(t.adopt).toHaveBeenCalledTimes(1);
  });

  it("a completed trade stays completed when the refresh afterwards fails", async () => {
    const t = trade(["done"], async () => { throw new ApiError(0, "offline"); });
    await expect(t.run()).resolves.toBe("done");
  });

  it("passes a real refusal straight through", async () => {
    const t = trade([new ApiError(409, "insufficient_gold")]);
    await expect(t.run()).rejects.toThrow("insufficient_gold");
    expect(t.send).toHaveBeenCalledTimes(1);
  });

  it("never calls it a failure once a reply was lost: the first try may have settled", async () => {
    const refusedLater = trade([new ApiError(0, "offline"), ...Array.from({ length: 9 }, () => new ApiError(409, "order_closed"))]);
    await expect(refusedLater.run()).rejects.toThrow("market_unconfirmed");
    expect(refusedLater.adopt).toHaveBeenCalledTimes(1);
    const dead = trade(Array.from({ length: 9 }, () => new ApiError(0, "offline")));
    await expect(dead.run()).rejects.toThrow("market_unconfirmed");
    expect(dead.send).toHaveBeenCalledTimes(4);
  });

  it("keeps asking while its own first try may still be committing", async () => {
    const t = trade([new ApiError(0, "offline"), new ApiError(409, "state_conflict"), "done"]);
    await expect(t.run()).resolves.toBe("done");
  });

  it("still waits out a seller who is mid-save", async () => {
    const t = trade([new ApiError(409, "counterparty_busy"), "done"]);
    await expect(t.run()).resolves.toBe("done");
  });
});
