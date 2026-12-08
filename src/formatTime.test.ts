import { describe, expect, it } from "vitest";
import { fmtCooldown, fmtTimer, fmtWait } from "./formatTime";

const S = 1000, M = 60 * S, H = 60 * M, D = 24 * H;

describe("formatTime", () => {
  it("fmtCooldown ticks m:ss under an hour, h mm above", () => {
    expect(fmtCooldown(0)).toBe("0:00");
    expect(fmtCooldown(-5 * S)).toBe("0:00");
    expect(fmtCooldown(2 * M + 4.2 * S)).toBe("2:05");
    expect(fmtCooldown(H + 3 * M)).toBe("1h 03m");
    expect(fmtCooldown(3 * D)).toBe("72h 00m");
  });

  it("fmtWait is coarse and rounds minutes up unless told otherwise", () => {
    expect(fmtWait(18 * M)).toBe("18m");
    expect(fmtWait(30 * S)).toBe("1m");
    expect(fmtWait(30 * S, true)).toBe("0m");
    expect(fmtWait(5 * H + 12 * M)).toBe("5h 12m");
    expect(fmtWait(5 * H + 2 * M)).toBe("5h 02m");
    expect(fmtWait(2 * D + 4 * H + 30 * M)).toBe("2d 4h");
    expect(fmtWait(-1)).toBe("0m");
  });

  it("fmtTimer shows seconds for short jobs", () => {
    expect(fmtTimer(45 * S)).toBe("45s");
    expect(fmtTimer(3 * M + 20 * S)).toBe("3m 20s");
    expect(fmtTimer(2 * H + 5 * M)).toBe("2h 5m");
  });
});
