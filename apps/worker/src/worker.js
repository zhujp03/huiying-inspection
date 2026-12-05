import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadConfig } from "../../api/src/config.js";
import { createPool } from "../../api/src/db/pool.js";
import { uuidv7 } from "../../api/src/ids.js";
import { advanceCampaignOverdue, selectOverdueCampaigns } from "../../api/src/campaign-state.js";
import { createStorageProvider } from "../../api/src/storage/index.js";
import { runObjectCleanupJobs } from "./object-cleanup.js";
import { createOcrClient } from "./ocr-client.js";
import { runReceiptOcrJobs } from "./receipt-ocr.js";
import { recoverStaleSubmissions } from "./submission-recovery.js";
import { expireExportJobs, runExportJobs } from "./export-jobs.js";
import { runArchiveRestoreJobs } from "./archive-restores.js";
import { runRetention } from "./retention.js";
import { runObjectReconciliation } from "./object-reconciliation.js";

// 子任务独立捕获异常：任一任务抛错只记日志，后续任务照常执行（前序异常不得饿死后续任务）。
// 任务可以是函数，也可以是 { name, run }，后者用于线上日志定位具体子任务。
export async function runTasks(tasks, logger = console) {
  for (const task of tasks) {
    const named = typeof task === "object" && task !== null;
    const run = named ? task.run : task;
    const name = named ? task.name : task.name || "anonymous";
    try { await run(); }
    catch (error) { logger.error("worker task failed", { task: name, code: error?.code }); }
  }
}

// 单飞互斥：同一 tick 未结束时再次触发直接复用同一 promise，不再并发执行。
export function createSingleFlight() {
  let inflight = null;
  return {
    run(work) {
      if (inflight) return inflight;
      inflight = (async () => {
        try { return await work(); }
        finally { inflight = null; }
      })();
      return inflight;
    },
    get inflight() { return inflight; },
  };
}

// 关停：先停定时器阻止新 tick，再等当前在途 tick/ocrTick 结束，最后才 pool.end()。
export function createShutdownHandler({ timers = [], inflight = () => [], pool, logger = console, exit = (code) => process.exit(code) }) {
  let shuttingDown = false;
  return async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const timer of timers) clearInterval(timer);
    try { await Promise.all(inflight().filter(Boolean)); }
    catch (error) { logger.error("worker shutdown wait failed", { code: error?.code }); }
    await pool.end();
    exit(0);
  };
}

async function main() {
  const config = loadConfig();
  const pool = createPool({ ...config, DATABASE_POOL_MAX: 5 });
  const cos = createStorageProvider(config);
  const ocr = createOcrClient(config);
  if (!pool) throw new Error("Worker requires DATABASE_URL; it never uses in-memory queues");
  await pool.query("SELECT 1");
  const recordJobRun = async (job, detail = null) => {
    await pool.query("INSERT INTO system_job_runs (id, job, status, completed_at, heartbeat_at, detail_json) VALUES ($1, $2, 'completed', now(), now(), $3)", [uuidv7(), job, detail ? JSON.stringify(detail) : null]);
  };
  async function advanceOverdueCampaigns() {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const campaigns = await selectOverdueCampaigns(client);
      for (const campaign of campaigns) await advanceCampaignOverdue(client, campaign);
      await client.query("COMMIT");
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }
  const tickGate = createSingleFlight();
  const tick = () => tickGate.run(() => {
    const tasks = [{ name: "advanceOverdueCampaigns", run: advanceOverdueCampaigns }];
    if (cos.configured) tasks.push(
      { name: "objectCleanup", run: () => runObjectCleanupJobs({ pool, cos }) },
      { name: "archiveRestores", run: () => runArchiveRestoreJobs({ pool, cos }) },
    );
    if (cos.exportConfigured) tasks.push(
      { name: "expireExportJobs", run: () => expireExportJobs({ pool, cos }) },
      { name: "runExportJobs", run: () => runExportJobs({ pool, cos }) },
    );
    tasks.push(
      { name: "submissionRecovery", run: () => recoverStaleSubmissions({ pool }) },
      { name: "retention", run: () => runRetention({ pool, policyVersion: config.RETENTION_POLICY_VERSION }) },
    );
    if (cos.configured) tasks.push({ name: "objectReconciliation", run: () => runObjectReconciliation({ pool, cos, policyVersion: config.RETENTION_POLICY_VERSION, sampleSize: config.OBJECT_RECONCILIATION_SAMPLE_SIZE }) });
    return runTasks(tasks);
  });
  // OCR 小票识别使用独立、可配置的轮询间隔与有界并发；间隔和并发都有安全上下界
  // （见 config.js OCR_WORKER_*）。单轮最多领取 claimLimit 个 job，同时最多
  // maxConcurrency 个 job 并行，不展开无界 Promise。
  const ocrGate = createSingleFlight();
  const ocrTick = () => ocrGate.run(async () => {
    // OCR 功能关闭（provider=none → configured=false）或 COS 未配置时静默早退，
    // 避免每个轮询间隔都产生 OCR 未配置报错。
    if (!cos.configured || !ocr.configured) return;
    try {
      const outcome = await runReceiptOcrJobs({
        pool, cos, ocr,
        leaseSeconds: config.OCR_JOB_LEASE_SECONDS,
        limit: config.OCR_WORKER_CLAIM_LIMIT,
        maxConcurrency: config.OCR_WORKER_MAX_CONCURRENCY,
      });
      if (outcome.claimed > 0 || outcome.queuedCount > 0) console.log("receipt OCR poll", JSON.stringify(outcome));
    } catch (error) { console.error("receipt OCR poll failed", { code: error?.code }); }
  });
  const timer = setInterval(() => tick().catch((error) => console.error("worker tick failed", { code: error?.code })), 60_000);
  const ocrTimer = setInterval(() => ocrTick().catch((error) => console.error("ocr tick failed", { code: error?.code })), config.OCR_WORKER_POLL_INTERVAL_MS);
  try { await tick(); } catch (error) { console.error("worker initial tick failed", { code: error?.code }); }
  try { await ocrTick(); } catch (error) { console.error("worker initial OCR tick failed", { code: error?.code }); }
  // 心跳与告警数据源：metrics 的 worker_heartbeat_age_seconds 依赖该行。
  try { await recordJobRun("worker_heartbeat"); } catch (error) { console.error("worker heartbeat failed", { code: error?.code }); }
  const heartbeatTimer = setInterval(() => recordJobRun("worker_heartbeat").catch((error) => console.error("worker heartbeat failed", { code: error?.code })), 60_000);
  const shutdown = createShutdownHandler({ timers: [timer, ocrTimer, heartbeatTimer], inflight: () => [tickGate.inflight, ocrGate.inflight], pool });
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  console.log(`worker connected; overdue advancement, object cleanup, archive restores, exports, submission recovery, and retention run every minute; receipt OCR polls every ${config.OCR_WORKER_POLL_INTERVAL_MS}ms with concurrency ${config.OCR_WORKER_MAX_CONCURRENCY}`);
}

// 入口守卫：单元测试 import 本模块时不得启动连接池、定时器与信号处理器。
// 用 realpath 比较，兼容经符号链接目录（如 Linux 蓝绿 /srv/current）启动 worker。
export function isWorkerEntrypoint({ argv1 = process.argv[1], moduleUrl = import.meta.url } = {}) {
  if (!argv1) return false;
  try { return realpathSync(resolve(argv1)) === realpathSync(fileURLToPath(moduleUrl)); }
  catch { return pathToFileURL(resolve(argv1)).href === moduleUrl; }
}
// 入口失败兜底：结构化日志 + 非零码退出，避免未处理拒绝只留下裸堆栈。
if (isWorkerEntrypoint()) main().catch((error) => { console.error("worker main failed", { code: error?.code, message: error?.message }); process.exit(1); });
