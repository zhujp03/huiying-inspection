// /metrics 修复回归：连接池属性名、标准 Prometheus histogram（le 升序/+Inf 最后/sum/count）、
// 标签转义、以及 15 秒单飞数据库缓存（并发抓取共享一次在途查询）。
import { describe, expect, it } from "vitest";
import { createMetrics, renderMetrics } from "../../apps/api/src/observability/metrics.js";

const render = (metrics, pool = null) => renderMetrics({ pool, metrics, startedAt: 1_700_000_000_000 });

describe("metrics pool gauges", () => {
  it("reads node-postgres waitingCount/idleCount/totalCount properties", async () => {
    const pool = { waitingCount: 2, idleCount: 3, totalCount: 9, query: async () => ({ rows: [] }) };
    const text = await render(createMetrics(), pool);
    expect(text).toContain("database_pool_waiting_count 2");
    expect(text).toContain("database_pool_idle_count 3");
    expect(text).toContain("database_pool_total_count 9");
  });
});

describe("Prometheus histogram exposition", () => {
  it("emits buckets in ascending le order with +Inf last, plus _sum and _count", async () => {
    const metrics = createMetrics();
    metrics.observe("http_request_duration_seconds", 0.06, { route: "test-route" });
    metrics.observe("http_request_duration_seconds", 0.3, { route: "test-route" });
    const lines = (await render(metrics)).split("\n");

    expect(lines).toContain("# TYPE http_request_duration_seconds histogram");
    const bucketLines = lines.filter((line) => line.startsWith("http_request_duration_seconds_bucket{"));
    expect(bucketLines.map((line) => line.match(/le="([^"]+)"/)[1])).toEqual(["0.05", "0.1", "0.25", "0.5", "1", "2", "5", "10", "+Inf"]);
    // 累计桶：0.06 → le=0.1 起；0.3 → le=0.5 起。
    expect(bucketLines.map((line) => Number(line.split(" ").at(-1)))).toEqual([0, 1, 1, 2, 2, 2, 2, 2, 2]);

    const sumLine = lines.find((line) => line.startsWith("http_request_duration_seconds_sum{"));
    const countLine = lines.find((line) => line.startsWith("http_request_duration_seconds_count{"));
    expect(Number(sumLine.split(" ").at(-1))).toBeCloseTo(0.36);
    expect(Number(countLine.split(" ").at(-1))).toBe(2);
    expect(bucketLines.at(-1)).toContain('le="+Inf"');
  });

  it("escapes backslashes, double quotes, and newlines in label values", async () => {
    const metrics = createMetrics();
    metrics.inc("test_total", { route: 'a"b\\c\nd' });
    const text = await render(metrics);
    expect(text).toContain(String.raw`route="a\"b\\c\nd"`);
  });
});

describe("15s single-flight database metrics cache", () => {
  it("shares one in-flight database query set across concurrent scrapes and reuses it within 15s", async () => {
    let queries = 0;
    const pool = {
      waitingCount: 0, idleCount: 0, totalCount: 0,
      query: async () => { queries += 1; return { rows: [] }; },
    };
    const metrics = createMetrics();
    await Promise.all([render(metrics, pool), render(metrics, pool)]);
    const afterConcurrent = queries;
    expect(afterConcurrent).toBeGreaterThan(0);
    await render(metrics, pool);
    expect(queries).toBe(afterConcurrent);
  });
});
