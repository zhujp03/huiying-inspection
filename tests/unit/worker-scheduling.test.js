import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";

import { createShutdownHandler, createSingleFlight, isWorkerEntrypoint, runTasks } from "../../apps/worker/src/worker.js";

const execFileAsync = promisify(execFile);
const workerPath = fileURLToPath(new URL("../../apps/worker/src/worker.js", import.meta.url));

// worker.js 顶层只有入口守卫（import 时不得启动池/定时器），本文件可安全导入。
describe("worker scheduling helpers", () => {
  it("continues with later tasks when an earlier task throws", async () => {
    const executed = [];
    const logged = [];
    await runTasks([
      async () => { executed.push("first"); throw Object.assign(new Error("boom"), { code: "E_FIRST_TASK" }); },
      async () => { executed.push("second"); },
      async () => { executed.push("third"); },
    ], { error: (...args) => logged.push(args) });
    expect(executed).toEqual(["first", "second", "third"]);
    expect(logged).toHaveLength(1);
    expect(logged[0][1]).toMatchObject({ code: "E_FIRST_TASK" });
  });

  it("labels named tasks in failure logs", async () => {
    const logged = [];
    await runTasks([
      { name: "retention", run: async () => { throw Object.assign(new Error("boom"), { code: "E_RETENTION" }); } },
      async () => {},
    ], { error: (...args) => logged.push(args) });
    expect(logged[0][1]).toMatchObject({ task: "retention", code: "E_RETENTION" });
  });

  it("recognizes a worker started through a symbolic link", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "junde-worker-entrypoint-"));
    try {
      const realPath = path.join(directory, "worker.js");
      const linkPath = path.join(directory, "current.js");
      await writeFile(realPath, "export {};\n");
      await symlink(realPath, linkPath);
      expect(isWorkerEntrypoint({ argv1: linkPath, moduleUrl: pathToFileURL(realPath).href })).toBe(true);
      expect(isWorkerEntrypoint({ argv1: linkPath, moduleUrl: pathToFileURL(path.join(directory, "other.js")).href })).toBe(false);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("runs one tick at a time and exposes the in-flight promise", async () => {
    const gate = createSingleFlight();
    let calls = 0;
    let release;
    const first = gate.run(async () => { calls += 1; await new Promise((resolve) => { release = resolve; }); return "first"; });
    const second = gate.run(async () => { calls += 1; return "second"; });
    expect(second).toBe(first);
    expect(calls).toBe(1);
    expect(gate.inflight).toBe(first);
    release();
    await expect(first).resolves.toBe("first");
    expect(gate.inflight).toBeNull();
    await gate.run(async () => { calls += 1; });
    expect(calls).toBe(2);
  });

  it("waits for the in-flight tick before ending the pool on SIGTERM", async () => {
    let finishTick;
    const inflight = new Promise((resolve) => { finishTick = resolve; });
    const pool = { end: vi.fn(async () => {}) };
    const exit = vi.fn();
    const timer = setInterval(() => {}, 60_000);
    const shutdown = createShutdownHandler({ timers: [timer], inflight: () => [inflight], pool, exit });
    const handling = shutdown("SIGTERM");
    await Promise.resolve();
    expect(pool.end).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
    finishTick();
    await handling;
    expect(pool.end).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("handles a repeated shutdown signal only once", async () => {
    const pool = { end: vi.fn(async () => {}) };
    const exit = vi.fn();
    const shutdown = createShutdownHandler({ timers: [], inflight: () => [], pool, exit });
    await Promise.all([shutdown("SIGTERM"), shutdown("SIGINT")]);
    expect(pool.end).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
  });
});

// worker 入口兜底：main() 失败必须留结构化日志并以非零码退出，不能只留裸堆栈；
// 子任务日志里的 error.code 一律可选链取值，避免非 Error 抛出时二次崩溃。
describe("worker entrypoint failure handling", () => {
  it("guards main() with a structured log and never reads error.code unguarded", async () => {
    const source = await readFile(workerPath, "utf8");
    expect(source).toContain("main().catch(");
    expect(source).not.toContain("await main()");
    expect(source).not.toMatch(/\berror\.code\b/);
    // 9 处既有日志（含 L114-122 的 7 处）+ 入口兜底 1 处，全部可选链取值
    expect(source.match(/\berror\?\.code\b/g)).toHaveLength(10);
  });

  it("exits non-zero with a structured log when the database is unreachable", async () => {
    // 离线确定性：127.0.0.1:1 必然连接被拒，进程应快速失败退出（不依赖外部服务）。
    const failure = await execFileAsync(process.execPath, [workerPath], {
      env: { NODE_ENV: "test", DATABASE_URL: "postgres://worker:worker@127.0.0.1:1/junde_test" },
      timeout: 10_000,
    }).then(() => null, (error) => error);
    expect(failure).not.toBeNull();
    expect(failure.code).not.toBe(0);
    expect(String(failure.stderr)).toContain("worker main failed");
  }, 20_000);
});
