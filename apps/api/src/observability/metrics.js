// 轻量可观测性：Prometheus 文本格式 /metrics（无额外依赖）。
// 指标只含聚合/脱敏值：不出现手机号、用户名、对象 Key、request body 或签名 URL。
import { performance } from "node:perf_hooks";

const buckets = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10];
// 数据库派生指标 15 秒单飞缓存：并发抓取共享同一次在途查询，避免 /metrics 打爆连接池。
const DB_CACHE_TTL_MS = 15000;
const dbCache = new WeakMap();

export function createMetrics() {
  const counters = new Map();   // key: `${name}${labelsJSON}` → count
  const histograms = new Map(); // key: `${name}${labelsJSON}` → { count, sum, buckets[] }
  const inc = (name, labels = {}) => {
    const key = `${name}${JSON.stringify(labels)}`;
    counters.set(key, (counters.get(key) || 0) + 1);
  };
  const observe = (name, seconds, labels = {}) => {
    const key = `${name}${JSON.stringify(labels)}`;
    const entry = histograms.get(key) || { count: 0, sum: 0, buckets: new Array(buckets.length).fill(0) };
    entry.count += 1;
    entry.sum += seconds;
    for (let index = 0; index < buckets.length; index += 1) if (seconds <= buckets[index]) entry.buckets[index] += 1;
    histograms.set(key, entry);
  };
  const requestStart = () => performance.now();
  const requestEnd = (startedAt, statusCode, routeName) => {
    const seconds = (performance.now() - startedAt) / 1000;
    const codeBucket = statusCode < 400 ? "2xx_3xx" : statusCode < 500 ? "4xx" : "5xx";
    inc("http_requests_total", { status: codeBucket, route: routeName || "unknown" });
    observe("http_request_duration_seconds", seconds, { route: routeName || "unknown" });
  };
  const serialise = () => {
    const counterEntries = {};
    for (const [key, value] of counters) {
      const labelsStart = key.indexOf("{");
      counterEntries[key.slice(labelsStart === -1 ? key.length : labelsStart)] = value;
    }
    const histogramEntries = {};
    for (const [key, entry] of histograms) {
      const labelsStart = key.indexOf("{");
      histogramEntries[key.slice(labelsStart === -1 ? key.length : labelsStart)] = { count: entry.count, sum: entry.sum, buckets: [...entry.buckets] };
    }
    return { counters: counterEntries, histograms: histogramEntries };
  };
  return Object.freeze({ inc, observe, requestStart, requestEnd, serialise });
}

// Prometheus 标签值转义：反斜杠、双引号、换行（顺序不能反，否则二次转义）。
const escapeLabel = (value) => String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
const formatLabels = (labels) => Object.entries(labels).map(([key, value]) => `${key}="${escapeLabel(value)}"`).join(",");
const formatValue = (value) => (typeof value === "number" && Number.isInteger(value) ? String(value) : Number(value).toFixed(6));

const push = (lines, name, type, help, samples) => {
  lines.push(`# TYPE ${name} ${type}`);
  if (help) lines.push(`# HELP ${name} ${help}`);
  for (const [labels, value] of samples) {
    const labelText = formatLabels(labels);
    lines.push(`${name}${labelText ? `{${labelText}}` : ""} ${formatValue(value)}`);
  }
};

// 标准 histogram 三件套：TYPE 声明家族名，bucket 按 le 升序且 +Inf 最后，sum/count 与 bucket 同标签集。
const pushHistogram = (lines, name, help, samples) => {
  lines.push(`# TYPE ${name} histogram`);
  if (help) lines.push(`# HELP ${name} ${help}`);
  for (const [labels, entry] of samples) {
    const base = Object.keys(labels).length ? `{${formatLabels(labels)}}` : "";
    for (let index = 0; index < buckets.length; index += 1) lines.push(`${name}_bucket{${formatLabels({ ...labels, le: String(buckets[index]) })}} ${entry.buckets[index]}`);
    lines.push(`${name}_bucket{${formatLabels({ ...labels, le: "+Inf" })}} ${entry.count}`);
    lines.push(`${name}_sum${base} ${formatValue(entry.sum)}`);
    lines.push(`${name}_count${base} ${entry.count}`);
  }
};

async function loadDatabaseMetrics(pool) {
  const submissionStates = await pool.query("SELECT status, count(*)::int count FROM idempotency_keys WHERE scope='questionnaire_submit' GROUP BY status");
  const ocrQueue = await pool.query("SELECT status, count(*)::int count FROM receipt_ocr_jobs WHERE status IN ('queued','processing') GROUP BY status");
  const ocrAge = await pool.query("SELECT COALESCE(EXTRACT(EPOCH FROM max(now()-created_at)), 0) age_seconds FROM receipt_ocr_jobs WHERE status IN ('queued','processing')");
  // now() - max(时间) 才是「最近一次」的年龄；max(now() - 时间) 取的是最旧一次。
  const backups = await pool.query("SELECT EXTRACT(EPOCH FROM (now() - max(completed_at))) age_seconds FROM system_job_runs WHERE job='database_backup'");
  const retentionLag = await pool.query("SELECT EXTRACT(EPOCH FROM (now() - max(completed_at))) lag_seconds FROM system_job_runs WHERE job='retention'");
  const heartbeat = await pool.query("SELECT EXTRACT(EPOCH FROM (now() - max(heartbeat_at))) age_seconds FROM system_job_runs WHERE job='worker_heartbeat'");
  return { submissionStates, ocrQueue, ocrAge, backups, retentionLag, heartbeat };
}

async function databaseMetrics(pool, metrics) {
  if (!metrics) return loadDatabaseMetrics(pool);
  let cache = dbCache.get(metrics);
  if (!cache) {
    cache = { at: 0, pending: null, data: null };
    dbCache.set(metrics, cache);
  }
  if (cache.data && Date.now() - cache.at < DB_CACHE_TTL_MS) return cache.data;
  if (cache.pending) return cache.pending;
  cache.pending = loadDatabaseMetrics(pool).then(
    (data) => { cache.data = data; cache.at = Date.now(); cache.pending = null; return data; },
    (error) => { cache.pending = null; throw error; },
  );
  return cache.pending;
}

export async function renderMetrics({ pool, metrics, startedAt }) {
  const lines = [];
  const serialised = metrics.serialise();
  const counterSamples = Object.entries(serialised.counters).map(([labelsJSON, value]) => [JSON.parse(labelsJSON), value]);
  push(lines, "http_requests_total", "counter", "HTTP requests by status class and route", counterSamples);
  const histogramSamples = Object.entries(serialised.histograms).map(([labelsJSON, entry]) => [JSON.parse(labelsJSON), entry]);
  pushHistogram(lines, "http_request_duration_seconds", "HTTP latency buckets", histogramSamples);
  const memory = process.memoryUsage();
  push(lines, "process_rss_bytes", "gauge", "Process resident set size", [[{}, memory.rss]]);
  push(lines, "process_heap_used_bytes", "gauge", "V8 heap used", [[{}, memory.heapUsed]]);
  const eventLoopDelay = await measureEventLoopDelay();
  push(lines, "event_loop_delay_seconds", "gauge", "Event loop delay (sampled per scrape)", [[{}, eventLoopDelay]]);
  push(lines, "process_uptime_seconds", "gauge", "Process uptime", [[{}, process.uptime()]]);
  if (pool) {
    // node-postgres 的真实属性名是 waitingCount/idleCount/totalCount（waiting/idle/total 不存在）。
    const poolStats = { waitingCount: pool.waitingCount ?? 0, idleCount: pool.idleCount ?? 0, totalCount: pool.totalCount ?? 0 };
    push(lines, "database_pool_waiting_count", "gauge", "Connections waiting for a pool slot", [[{}, poolStats.waitingCount]]);
    push(lines, "database_pool_idle_count", "gauge", "Idle pooled connections", [[{}, poolStats.idleCount]]);
    push(lines, "database_pool_total_count", "gauge", "Total pooled connections", [[{}, poolStats.totalCount]]);
    try {
      const db = await databaseMetrics(pool, metrics);
      push(lines, "submissions_total", "gauge", "Submission idempotency states", db.submissionStates.rows.map((row) => [{ status: row.status }, row.count]));
      push(lines, "ocr_queue_depth", "gauge", "OCR queue depth by status", db.ocrQueue.rows.map((row) => [{ status: row.status }, row.count]));
      push(lines, "ocr_queue_oldest_age_seconds", "gauge", "Oldest OCR job age", [[{}, db.ocrAge.rows[0]?.age_seconds ?? 0]]);
      push(lines, "backup_age_seconds", "gauge", "Age of latest database backup (-1 when never)", [[{}, db.backups.rows[0]?.age_seconds ?? -1]]);
      push(lines, "retention_lag_seconds", "gauge", "Seconds since last retention run", [[{}, db.retentionLag.rows[0]?.lag_seconds ?? -1]]);
      push(lines, "worker_heartbeat_age_seconds", "gauge", "Seconds since worker heartbeat", [[{}, db.heartbeat.rows[0]?.age_seconds ?? -1]]);
    } catch { push(lines, "database_metrics_unavailable", "gauge", "Database-derived metrics unavailable", [[{}, 1]]); }
  }
  lines.push(`# junde_api_started_seconds ${Math.floor(startedAt / 1000)}`);
  return lines.join("\n") + "\n";
}

const measureEventLoopDelay = () => new Promise((resolve) => {
  const started = performance.now();
  setTimeout(() => resolve((performance.now() - started) / 1000 - 0.001), 5);
});
