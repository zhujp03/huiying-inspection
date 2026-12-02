import { describe, expect, it } from "vitest";

import { retryDelayMs } from "../../apps/worker/src/object-cleanup.js";

describe("object cleanup retry backoff", () => {
  it("doubles per attempt and caps at one hour", () => {
    expect(retryDelayMs(0)).toBe(1_000);
    expect(retryDelayMs(1)).toBe(2_000);
    expect(retryDelayMs(9)).toBe(512_000);
    expect(retryDelayMs(11)).toBe(2_048_000);
    expect(retryDelayMs(12)).toBe(3_600_000);
    expect(retryDelayMs(40)).toBe(3_600_000);
  });

  it("never returns a negative or zero delay", () => {
    expect(retryDelayMs(-3)).toBe(1_000);
  });
});
