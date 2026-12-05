import { describe, expect, it } from "vitest";
import { fetchDashboardStats } from "../../apps/api/src/stats/queries.js";

// 看板统计的范围来源：默认回查发起人当前 user_data_scopes（管理后台接口）；
// worker 导出必须传入创建时快照 ∩ 当前范围的 effectiveScopes，避免任务排队后被扩权越权导出。
const USER_ID = "01900000-0000-7000-8000-0000000000aa";
const FILTER = { from: "2026-07-01", to: "2026-08-31" };
const SCOPES = [
  { scope_type: "region", region_id: "01900000-0000-7000-8000-0000000000b1" },
  { scope_type: "store", store_id: "01900000-0000-7000-8000-0000000000b2" },
];

const capturePool = () => {
  const queries = [];
  return {
    queries,
    async query(text, params) {
      queries.push({ text: String(text), params: params ? [...params] : params });
      return { rows: [] };
    },
  };
};

// 4 个统计查询（趋势/门店/大项/考核点）必须共用同一套 WHERE 与参数；分类字典查询不带范围条件。
const statQueries = (pool) => pool.queries.filter((query) => query.text.includes("submission_versions sv") || query.text.includes("submission_question_scores sqs"));

describe("fetchDashboardStats 的范围来源", () => {
  it("传入 effectiveScopes 时 4 个查询都按交集过滤、不再回查 user_data_scopes", async () => {
    const pool = capturePool();
    await fetchDashboardStats(pool, FILTER, USER_ID, { effectiveScopes: SCOPES });
    const stats = statQueries(pool);
    expect(stats).toHaveLength(4);
    const scopeJson = JSON.stringify(SCOPES);
    for (const query of stats) {
      expect(query.text).toContain("jsonb_to_recordset");
      expect(query.text).not.toContain("user_data_scopes");
      expect(query.params).toContain(scopeJson);
      expect(query.params).not.toContain(USER_ID);
    }
    // 4 个查询共用同一套范围条件与参数（参数化占位符不会错位）
    const whereClauses = stats.map((query) => query.text.slice(query.text.indexOf("WHERE"), query.text.indexOf("GROUP BY")));
    expect(new Set(whereClauses).size).toBe(1);
    for (const query of stats) expect(query.params).toEqual(stats[0].params);
  });

  it("effectiveScopes 为空数组时仍走 jsonb 过滤（fail-closed），不回退到 user_data_scopes", async () => {
    const pool = capturePool();
    await fetchDashboardStats(pool, FILTER, USER_ID, { effectiveScopes: [] });
    const stats = statQueries(pool);
    expect(stats).toHaveLength(4);
    for (const query of stats) {
      expect(query.text).toContain("jsonb_to_recordset");
      expect(query.text).not.toContain("user_data_scopes");
      expect(query.params).toContain("[]");
    }
  });

  it("未传 effectiveScopes 时保持既有行为：回查 user_data_scopes 且参数以 userId 结尾", async () => {
    const pool = capturePool();
    await fetchDashboardStats(pool, FILTER, USER_ID);
    const stats = statQueries(pool);
    expect(stats).toHaveLength(4);
    for (const query of stats) {
      expect(query.text).toContain("user_data_scopes");
      expect(query.text).not.toContain("jsonb_to_recordset");
      expect(query.params).toEqual([FILTER.from, FILTER.to, USER_ID]);
    }
  });
});
