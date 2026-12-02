import { describe, expect, it } from "vitest";
import { evaluateCheckin } from "../../apps/api/src/location.js";

const store = { latitudeGcj02: 31.2304, longitudeGcj02: 121.4737, radiusMeters: 100, accuracyAllowanceMaxMeters: 200 };
const now = new Date("2026-07-24T15:00:00.000Z");
const sample = (overrides) => ({ latitude: 31.2304, longitude: 121.4737, accuracy: 20, capturedAt: "2026-07-24T14:59:30.000Z", ...overrides });

describe("server-side check-in guards", () => {
  it("rejects an unparseable capturedAt instead of skipping the freshness comparison", () => {
    const result = evaluateCheckin(sample({ capturedAt: "not-a-date" }), store, now);
    expect(result).toMatchObject({ result: "rejected", failureCode: "CAPTURED_AT_INVALID" });
  });

  it("accepts a normal accuracy sample when the allowance cap is zero and does not widen the radius", () => {
    const result = evaluateCheckin(sample({ accuracy: 35 }), { ...store, accuracyAllowanceMaxMeters: 0 }, now);
    expect(result).toMatchObject({ result: "accepted", allowanceMeters: 0, effectiveRadiusMeters: 100 });
  });

  it("still rejects an outside-radius sample when the allowance cap is zero", () => {
    const result = evaluateCheckin(sample({ latitude: 31.2404, accuracy: 1 }), { ...store, accuracyAllowanceMaxMeters: 0 }, now);
    expect(result).toMatchObject({ result: "outside_radius", effectiveRadiusMeters: 100 });
  });
});
