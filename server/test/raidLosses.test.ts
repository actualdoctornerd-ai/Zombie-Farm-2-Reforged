import { describe, expect, it } from "vitest";
import { mergeRaidLosses } from "../src/v3/raid";

// Owner rule, 2026-12-26: never delete a zombie that did not die on the player's screen.
describe("mergeRaidLosses", () => {
  it("deletes exactly the dead when both fights agree", () => {
    expect(mergeRaidLosses(["a"], ["b", "c"], ["a"]))
      .toEqual({ losses: ["a"], spared: [], concededDeaths: [], flawless: false });
  });

  it("spares a zombie only the replay killed, without calling the fight flawless", () => {
    expect(mergeRaidLosses(["a", "b"], ["c"], ["a"]))
      .toEqual({ losses: ["a"], spared: ["b"], concededDeaths: [], flawless: false });
    expect(mergeRaidLosses(["a"], ["b"], []))
      .toEqual({ losses: [], spared: ["a"], concededDeaths: [], flawless: false });
  });

  it("still takes the player's word for a death the replay missed", () => {
    expect(mergeRaidLosses([], ["a", "b"], ["b"]))
      .toEqual({ losses: ["b"], spared: [], concededDeaths: ["b"], flawless: false });
  });

  it("keeps the replay's dead when the client sent no list, and ignores ids it never sent out", () => {
    expect(mergeRaidLosses(["a"], ["b"], null).losses).toEqual(["a"]);
    expect(mergeRaidLosses([], ["b"], ["stranger"]))
      .toEqual({ losses: [], spared: [], concededDeaths: [], flawless: true });
  });
});
