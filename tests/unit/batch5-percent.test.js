import { describe, expect, it } from "vitest";
import { percent } from "../../apps/api/src/batch5/routes.js";

// 红绿灯：满分缺失/为 0 时不得输出 "NaN%"（既有契约字段 scoreRate 仍是 string）
describe("batch5 percent", () => {
  it("max<=0 或非数值返回安全值 0%，正常值仍按四舍五入输出百分比", () => {
    expect(percent(0, 0)).toBe("0%");
    expect(percent(5, 0)).toBe("0%");
    expect(percent(0, null)).toBe("0%");
    expect(percent(null, null)).toBe("0%");
    expect(percent(3, 5)).toBe("60%");
    expect(percent(5, 5)).toBe("100%");
  });
});
