import { describe, expect, it } from "vitest";
import { DashboardFilterSchema, ExportRequestSchema, SubmissionDetailSchema } from "../../packages/contracts/index.js";

// 看板筛选契约：日期必须是真实存在的 YYYY-MM-DD（非法文本会进入 SQL 或静默串月），
// 区间最多 60 个自然月（与 monthRange 上限一致），4 个筛选项必须是安全 UUID。
const UUID = "01900000-0000-7000-8000-000000000001";
const valid = { from: "2026-07-01", to: "2026-08-31" };

describe("DashboardFilterSchema", () => {
  it("接受真实日期与 60 个自然月的整跨度", () => {
    expect(DashboardFilterSchema.safeParse(valid).success).toBe(true);
    expect(DashboardFilterSchema.safeParse({ from: "2021-01-01", to: "2025-12-31" }).success).toBe(true);
    expect(DashboardFilterSchema.safeParse({ from: "2024-02-29", to: "2024-02-29" }).success).toBe(true);
  });

  it("拒绝非法格式与不存在的日期", () => {
    for (const from of ["2026-02-30", "2026-13-01", "20260101", "abc", "2026-1-1"]) {
      expect(DashboardFilterSchema.safeParse({ ...valid, from }).success, from).toBe(false);
    }
    expect(DashboardFilterSchema.safeParse({ ...valid, to: "2026-04-31" }).success).toBe(false);
  });

  it("拒绝超过 60 个自然月的跨度", () => {
    expect(DashboardFilterSchema.safeParse({ from: "2021-01-01", to: "2026-01-01" }).success).toBe(false);
    expect(DashboardFilterSchema.safeParse({ from: "2020-12-01", to: "2025-12-01" }).success).toBe(false);
  });

  it("拒绝结束日期早于开始日期", () => {
    const parsed = DashboardFilterSchema.safeParse({ from: "2026-08-31", to: "2026-08-01" });
    expect(parsed.success).toBe(false);
    expect(parsed.error.issues[0].message).toBe("结束日期不能早于开始日期");
  });

  it("4 个筛选项必须是安全 UUID", () => {
    for (const key of ["brandId", "cityRegionId", "regionId", "storeId"]) {
      expect(DashboardFilterSchema.safeParse({ ...valid, [key]: "not-a-uuid" }).success, key).toBe(false);
      expect(DashboardFilterSchema.safeParse({ ...valid, [key]: UUID }).success, key).toBe(true);
    }
  });

  it("ExportRequestSchema.dashboardFilters 复用同一套严格筛选", () => {
    expect(ExportRequestSchema.safeParse({ kind: "dashboard", dashboardFilters: { ...valid, brandId: UUID } }).success).toBe(true);
    expect(ExportRequestSchema.safeParse({ kind: "dashboard", dashboardFilters: { from: "2026-02-30", to: "2026-03-01" } }).success).toBe(false);
    expect(ExportRequestSchema.safeParse({ kind: "dashboard", dashboardFilters: { ...valid, storeId: "store-one" } }).success).toBe(false);
  });
});

// T6 起：无 evidence:read 或归档恢复中，题目证据只回显 previewUrl: null（字段保留）。
describe("SubmissionDetailSchema 证据附件预览", () => {
  it("允许题目证据预览为 null", () => {
    const detail = {
      questionnaireName: "问卷", totalScore: 2, scoreRate: "100", issueCount: 0, highlight: "",
      questions: [{ id: UUID, number: 1, text: "题目", answer: "scored", previewUrls: [], attachments: [{ id: UUID, type: "audio", previewUrl: null }] }],
    };
    expect(SubmissionDetailSchema.safeParse(detail).success).toBe(true);
  });
});
