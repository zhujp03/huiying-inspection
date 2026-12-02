// uuidv7 同毫秒单调性：rand_a 12 位自增计数保证同毫秒严格递增，且仍是合法 UUIDv7。
import { describe, expect, it } from "vitest";
import { uuidv7 } from "../../apps/api/src/ids.js";

const V7_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const timestampHex = (id) => id.replace(/-/g, "").slice(0, 12);

describe("uuidv7 monotonicity", () => {
  it("generates 1000 strictly increasing unique ids within the same millisecond", () => {
    const now = 1_700_000_000_000;
    const ids = Array.from({ length: 1000 }, () => uuidv7(now));
    expect(new Set(ids).size).toBe(1000);
    expect([...ids].sort()).toEqual(ids);
    // 起始计数随机；极端情况下计数溢出会推进时间戳，故只断言首个 ID 的时间戳位。
    expect(timestampHex(ids[0])).toBe(now.toString(16).padStart(12, "0"));
    for (const id of ids) expect(id).toMatch(V7_PATTERN);
  });

  it("stays strictly increasing across the 12-bit counter overflow", () => {
    const now = 1_700_000_200_000;
    const ids = Array.from({ length: 4200 }, () => uuidv7(now));
    expect(new Set(ids).size).toBe(4200);
    expect([...ids].sort()).toEqual(ids);
    for (const id of ids) expect(id).toMatch(V7_PATTERN);
  });

  it("keeps a fixed timestamp monotonic and still increases when the clock advances", () => {
    const fixed = 1_700_000_123_456;
    const first = uuidv7(fixed);
    const second = uuidv7(fixed);
    expect(second > first).toBe(true);
    const later = uuidv7(fixed + 1);
    expect(later > second).toBe(true);
    expect(later).toMatch(V7_PATTERN);
  });
});
