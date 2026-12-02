// 运维脚本加固回归（W4）：
//   1) backup-database：连接信息只经 PG* 环境变量传给 pg_dump/pg_restore（argv 无密码）；
//      pg_restore --list 的大输出必须被消费，否则 stdout 管道写满后永久死锁；
//   2) restore-drill：恢复输出提高 maxBuffer（默认 1MB 会 ENOBUFS），PG* 传递同样不走 argv；
//   3) .dockerignore：导出评估表 Logo 的取反规则必须晚于 *.png 排除；
//   4) Caddyfile：公网 /metrics 阻断（仅私网/回环放行）、Admin CSP 放行腾讯地图与 API Origin、全站 HSTS；
//   5) release-prepare/preflight：补齐 apps/web/dist 构建/存在性/泄密扫描，子进程 exit→close（防截断）；
//   6) start-render：spawn error 监听 + waitAll 已退出守卫；
//   7) db/migrate：事务内 advisory lock + lock_timeout（并发迁移有界失败而非互踩/无限等锁）。
import { describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import pg from "pg";

import { assertIntegrationTestDatabase } from "../helpers/test-database-guard.mjs";

const root = resolve(import.meta.dirname, "../..");
const read = (relative) => readFile(join(root, relative), "utf8");
const DATABASE_URL = process.env.DATABASE_URL;
assertIntegrationTestDatabase();

const runNode = (args, { cwd = root, env = process.env, timeoutMs = 25_000 } = {}) => new Promise((resolveRun) => {
  const child = spawn(process.execPath, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeoutMs);
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  child.on("error", (error) => { clearTimeout(timer); resolveRun({ code: -1, stdout, stderr: `${stderr}${error.message}`, timedOut }); });
  child.on("close", (code) => { clearTimeout(timer); resolveRun({ code, stdout, stderr, timedOut }); });
});

// 假 pg_dump：把收到的连接环境与 argv 落盘；argv 中出现连接串或密码即失败。
const fakePgDump = (marker) => `#!/bin/sh
set -u
file=""
prev=""
for arg in "$@"; do
  if [ "$prev" = "--file" ]; then file="$arg"; fi
  prev="$arg"
done
{
  echo "PGHOST=\${PGHOST-<unset>}"
  echo "PGPORT=\${PGPORT-<unset>}"
  echo "PGUSER=\${PGUSER-<unset>}"
  echo "PGPASSWORD=\${PGPASSWORD-<unset>}"
  echo "PGDATABASE=\${PGDATABASE-<unset>}"
  echo "PGSSLMODE=\${PGSSLMODE-<unset>}"
  echo "ARGV=$*"
} > ${JSON.stringify(marker)}
[ -n "$file" ] && printf 'fake-dump-bytes' > "$file"
exit 0
`;
// 假 pg_restore：校验 PG* 环境与 argv 无凭据，然后向 stdout 写约 2MB（超过默认 64KB 管道与 1MB maxBuffer）。
const fakePgRestore = (marker) => `#!/bin/sh
set -u
{
  echo "PGHOST=\${PGHOST-<unset>}"
  echo "PGPASSWORD=\${PGPASSWORD-<unset>}"
  echo "PGDATABASE=\${PGDATABASE-<unset>}"
  echo "ARGV=$*"
} > ${JSON.stringify(marker)}
case "$*" in
  *supersecret*|*postgresql://*|*postgres://*) echo "connection string leaked into argv" >&2; exit 9;;
esac
head -c 2100000 /dev/zero | tr '\\0' 'x'
exit 0
`;

const makeFakeBin = async (workspace, { dumpMarker, restoreMarker }) => {
  const bin = join(workspace, "bin");
  await mkdir(bin, { recursive: true });
  const dumpPath = join(bin, "pg_dump");
  const restorePath = join(bin, "pg_restore");
  await writeFile(dumpPath, fakePgDump(dumpMarker));
  await writeFile(restorePath, fakePgRestore(restoreMarker));
  await chmod(dumpPath, 0o755);
  await chmod(restorePath, 0o755);
  return bin;
};

describe.skipIf(!DATABASE_URL)("ops/backup-database.mjs", () => {
  it("passes connection details only via PG* env and drains large pg_restore --list output", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "junde-ops-backup-"));
    try {
      const dumpMarker = join(workspace, "dump-env.txt");
      const restoreMarker = join(workspace, "restore-env.txt");
      const bin = await makeFakeBin(workspace, { dumpMarker, restoreMarker });
      const result = await runNode(["ops/backup-database.mjs"], {
        timeoutMs: 20_000,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          NODE_ENV: "test",
          BACKUP_EXECUTION_CONFIRM: "yes",
          // DATABASE_HOST_URL 显式置空：宿主机脚本应回退到 DATABASE_URL。
          DATABASE_HOST_URL: "",
          DATABASE_URL: "postgresql://backupuser:supersecret@db.example.test:6543/junde?sslmode=require",
          STORAGE_PROVIDER: "local",
          // 非空占位桶：让脚本走过 pg_dump/pg_restore 后才在「本地存储无备份上传」处失败关闭。
          COS_BACKUP_BUCKET: "test-backup-bucket",
        },
      });
      expect(result.timedOut, `backup script hung (stdout pipe not consumed): ${result.stderr.slice(-500)}`).toBe(false);
      // 走到「本地存储形态无备份上传」即证明 pg_dump 与 pg_restore --list 都已成功返回。
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain("备份目标未配置");

      const dumpEnv = await readFile(dumpMarker, "utf8");
      expect(dumpEnv).toContain("PGHOST=db.example.test");
      expect(dumpEnv).toContain("PGPORT=6543");
      expect(dumpEnv).toContain("PGUSER=backupuser");
      expect(dumpEnv).toContain("PGPASSWORD=supersecret");
      expect(dumpEnv).toContain("PGDATABASE=junde");
      expect(dumpEnv).toContain("PGSSLMODE=require");
      expect(dumpEnv).not.toContain("postgresql://");
      expect(dumpEnv).not.toContain("supersecret@");

      const restoreEnv = await readFile(restoreMarker, "utf8");
      expect(restoreEnv).toContain("PGPASSWORD=supersecret");
      expect(restoreEnv).toContain("PGDATABASE=junde");
      expect(restoreEnv).not.toContain("postgresql://");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }, 30_000);

  it("maps IPv6 hosts and percent-encoded credentials into PG*", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "junde-ops-backup-ipv6-"));
    try {
      const dumpMarker = join(workspace, "dump-env.txt");
      const restoreMarker = join(workspace, "restore-env.txt");
      const bin = await makeFakeBin(workspace, { dumpMarker, restoreMarker });
      const result = await runNode(["ops/backup-database.mjs"], {
        timeoutMs: 20_000,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          NODE_ENV: "test",
          BACKUP_EXECUTION_CONFIRM: "yes",
          DATABASE_HOST_URL: "",
          // IPv6 字面量带方括号、用户名/密码/库名均为 percent-encoded。
          DATABASE_URL: "postgresql://%75ser:%70%40ss@[::1]:6543/jun%64e?sslmode=require",
          STORAGE_PROVIDER: "local",
          COS_BACKUP_BUCKET: "test-backup-bucket",
        },
      });
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain("备份目标未配置");
      const dumpEnv = await readFile(dumpMarker, "utf8");
      // libpq 不认带方括号的 IPv6 字面量，必须去掉括号。
      expect(dumpEnv).toContain("PGHOST=::1");
      expect(dumpEnv).not.toContain("PGHOST=[::1]");
      expect(dumpEnv).toContain("PGUSER=user");
      expect(dumpEnv).toContain("PGPASSWORD=p@ss");
      expect(dumpEnv).toContain("PGDATABASE=junde");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }, 30_000);
});

describe.skipIf(!DATABASE_URL)("ops/restore-drill.mjs", () => {
  it("raises maxBuffer and passes only the pure database name via --dbname", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "junde-ops-drill-"));
    try {
      const restoreMarker = join(workspace, "restore-env.txt");
      const bin = await makeFakeBin(workspace, { dumpMarker: join(workspace, "unused-dump.txt"), restoreMarker });
      const dumpPath = join(workspace, "drill.dump");
      await writeFile(dumpPath, "fake-dump-bytes");
      const result = await runNode(["ops/restore-drill.mjs"], {
        timeoutMs: 25_000,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          BACKUP_EXECUTION_CONFIRM: "yes",
          DRILL_DUMP_PATH: dumpPath,
          DRILL_DATABASE_URL: DATABASE_URL,
        },
      });
      expect(result.timedOut).toBe(false);
      expect(result.code, `${result.stdout}\n${result.stderr}`.slice(-1200)).toBe(0);
      expect(result.stdout).toContain("restore-drill: PASS");
      const restoreEnv = await readFile(restoreMarker, "utf8");
      expect(restoreEnv).toMatch(/PGPASSWORD=(?!<unset>).+/);
      expect(restoreEnv).not.toContain("postgresql://");
      // 真实 pg_restore 在无 -f 时必须显式 -d/--dbname；argv 只允许纯库名（主机/凭据仍走 PG*）。
      const databaseName = decodeURIComponent(new URL(DATABASE_URL).pathname.replace(/^\//, ""));
      expect(restoreEnv).toContain(`ARGV=--dbname ${databaseName} --no-owner`);
      expect(restoreEnv).not.toContain("://");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }, 35_000);

  it("fails the drill when a sampled integrity_hash is empty", async () => {
    // 真实表有 NOT NULL + 64 位 hex 约束，无法直接写入空 hash；用同列替身 schema 构造
    // 「恢复数据损坏」场景，让脚本走完整流程（restore → migration checksum → 抽样校验）。
    const schema = `drill_empty_${Date.now()}`;
    const admin = new pg.Pool({ connectionString: DATABASE_URL, max: 1 });
    const client = await admin.connect();
    const workspace = await mkdtemp(join(tmpdir(), "junde-ops-drill-empty-"));
    try {
      await client.query(`CREATE SCHEMA ${schema}`);
      await client.query(`CREATE TABLE ${schema}.schema_migrations AS SELECT * FROM public.schema_migrations`);
      await client.query(`CREATE TABLE ${schema}.users (id uuid)`);
      await client.query(`CREATE TABLE ${schema}.audit_campaigns (id uuid)`);
      await client.query(`CREATE TABLE ${schema}.audit_assignments (id uuid)`);
      await client.query(`CREATE TABLE ${schema}.survey_attempts (id uuid)`);
      await client.query(`CREATE TABLE ${schema}.submission_versions (id uuid, integrity_hash text)`);
      await client.query(`INSERT INTO ${schema}.submission_versions VALUES ('00000000-0000-4000-8000-000000000001', '')`);
      const drillUrl = `${DATABASE_URL}${DATABASE_URL.includes("?") ? "&" : "?"}options=${encodeURIComponent(`-c search_path=${schema}`)}`;
      const restoreMarker = join(workspace, "restore-env.txt");
      const bin = await makeFakeBin(workspace, { dumpMarker: join(workspace, "unused-dump.txt"), restoreMarker });
      const dumpPath = join(workspace, "drill.dump");
      await writeFile(dumpPath, "fake-dump-bytes");
      const result = await runNode(["ops/restore-drill.mjs"], {
        timeoutMs: 25_000,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          BACKUP_EXECUTION_CONFIRM: "yes",
          DRILL_DUMP_PATH: dumpPath,
          DRILL_DATABASE_URL: drillUrl,
        },
      });
      expect(result.timedOut).toBe(false);
      expect(result.code, `${result.stdout}\n${result.stderr}`.slice(-1000)).not.toBe(0);
      expect(result.stderr).toContain("integrity_hash 为空");
      // 失败关闭：不得先打印「抽样成功」日志再抛错。
      expect(result.stdout).not.toContain("随机提交抽样");
    } finally {
      await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
      client.release();
      await admin.end();
      await rm(workspace, { recursive: true, force: true });
    }
  }, 40_000);
});

describe(".dockerignore", () => {
  it("keeps the worker export logo despite the global *.png exclusion", async () => {
    const lines = (await read(".dockerignore")).split("\n").map((line) => line.trim());
    const pngIndex = lines.indexOf("*.png");
    const negateIndex = lines.indexOf("!apps/worker/src/assets/jiangdao-logo.png");
    expect(pngIndex).toBeGreaterThan(-1);
    expect(negateIndex).toBeGreaterThan(pngIndex);
    // 取反规则之后不得再有同路径的排除规则（dockerignore 后者覆盖前者）。
    const laterPngExcludes = lines.slice(negateIndex + 1).filter((line) => line === "*.png" || line === "**/*.png" || line === "apps/worker/**" || line === "apps/worker/src/assets");
    expect(laterPngExcludes).toEqual([]);
  });
});

const caddyfile = async () => read("ops/docker/Caddyfile");
const siteBlock = (text, startMarker, endMarker) => text.slice(text.indexOf(startMarker), text.indexOf(endMarker));

describe("ops/docker/Caddyfile", () => {
  it("blocks public /metrics while private ranges and loopback are still proxied", async () => {
    const apiBlock = siteBlock(await caddyfile(), "{$PUBLIC_API_ORIGIN} {", "# Admin 静态托管");
    // 尾斜杠 / 子路径一并覆盖：/metrics/ 与 /metrics/x 也不能绕过公网阻断。
    expect(apiBlock).toContain("path /metrics /metrics/*");
    expect(apiBlock).toMatch(/not\s+remote_ip/);
    for (const range of ["127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "::1/128", "fc00::/7"]) {
      expect(apiBlock).toContain(range);
    }
    expect(apiBlock).toMatch(/respond\s+@\w+\s+404/);
    // 阻断必须在 reverse_proxy 之前生效，且不影响其余路径（reverse_proxy 无路径限制）。
    expect(apiBlock.indexOf("path /metrics /metrics/*")).toBeLessThan(apiBlock.indexOf("reverse_proxy api:8787"));
    expect(apiBlock).toContain("reverse_proxy api:8787");
  });

  it("serves the admin app under a CSP compatible with Tencent Maps, Recharts and COS images", async () => {
    const adminBlock = siteBlock(await caddyfile(), "{$ADMIN_ORIGIN} {", "# 探员端 H5");
    expect(adminBlock).toContain("Content-Security-Policy");
    expect(adminBlock).toMatch(/script-src[^;"]*'self'/);
    expect(adminBlock).toMatch(/script-src[^;"]*https:\/\/map\.qq\.com/);
    expect(adminBlock).toMatch(/script-src[^;"]*https:\/\/apis\.map\.qq\.com/);
    expect(adminBlock).toMatch(/img-src[^;"]*'self'/);
    expect(adminBlock).toMatch(/img-src[^;"]*data:/);
    expect(adminBlock).toMatch(/img-src[^;"]*blob:/);
    expect(adminBlock).toMatch(/img-src[^;"]*https:/);
    // 音频证据（COS 预签名 https / 本地存储形态 API Origin）不得回落到 default-src 'self'。
    expect(adminBlock).toMatch(/media-src[^;"]*'self'/);
    expect(adminBlock).toMatch(/media-src[^;"]*blob:/);
    expect(adminBlock).toMatch(/media-src[^;"]*https:/);
    expect(adminBlock).toMatch(/style-src[^;"]*'unsafe-inline'/);
    expect(adminBlock).toMatch(/connect-src[^;"]*'self'/);
    expect(adminBlock).toContain("{$PUBLIC_API_ORIGIN}");
    expect(adminBlock).toMatch(/connect-src[^;"]*https:\/\/apis\.map\.qq\.com/);
    expect(adminBlock).toContain("object-src 'none'");
    expect(adminBlock).toContain("base-uri 'self'");
    expect(adminBlock).toContain("form-action 'self'");
  });

  it("sets HSTS on every public site", async () => {
    const text = await caddyfile();
    const count = (text.match(/Strict-Transport-Security/g) || []).length;
    expect(count).toBeGreaterThanOrEqual(3);
    expect(text).toMatch(/Strict-Transport-Security "max-age=31536000/);
    expect(text).toMatch(/Strict-Transport-Security "[^"]*includeSubDomains/);
  });
});

describe("release/preflight web dist coverage", () => {
  it("release-prepare builds apps/web and scans its dist for secrets/placeholders", async () => {
    const source = await read("scripts/release-prepare.mjs");
    expect(source).toMatch(/--prefix[\s\S]{0,20}"apps\/web"[\s\S]{0,20}run[\s\S]{0,20}"build"/);
    expect(source).toContain("apps/web/dist");
  });

  it("preflight checks apps/web/dist/index.html next to the admin bundle", async () => {
    const source = await read("scripts/preflight-production.mjs");
    expect(source).toContain("apps/admin/dist/index.html");
    expect(source).toContain("apps/web/dist/index.html");
  });

  it("waits for child 'close' (not 'exit') before reading subprocess output", async () => {
    const source = await read("scripts/preflight-production.mjs");
    expect(source).toMatch(/\.on\("close"/);
    expect(source).not.toMatch(/\.on\("exit"/);
  });
});

describe("scripts/start-render.mjs", () => {
  const patchedSupervisor = async (workspace, { executable = process.execPath, extraDelayBeforeWaitAll = false } = {}) => {
    const repoRoot = (segment) => JSON.stringify(join(root, segment));
    const patched = (await read("scripts/start-render.mjs"))
      .replace('"../apps/api/src/config.js"', repoRoot("apps/api/src/config.js"))
      .replace('"../apps/api/src/storage/index.js"', repoRoot("apps/api/src/storage/index.js"))
      .replace('"../apps/api/src/storage/local.js"', repoRoot("apps/api/src/storage/local.js"))
      .replace("spawn(process.execPath, [scriptPath], {", `spawn(${JSON.stringify(executable)}, [scriptPath], {`);
    const withDelay = extraDelayBeforeWaitAll ? patched.replace("await waitAll();", "await new Promise((r) => setTimeout(r, 600));\nawait waitAll();") : patched;
    const file = join(workspace, "supervisor.mjs");
    await writeFile(file, withDelay);
    return file;
  };
  const supervisorEnv = (workspace) => ({
    ...process.env,
    NODE_ENV: "test",
    STORAGE_PROVIDER: "local",
    LOCAL_STORAGE_DIR: workspace,
  });

  it("reports spawn failures and exits instead of crashing with an unhandled 'error'", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "junde-render-spawn-error-"));
    try {
      const file = await patchedSupervisor(workspace, { executable: join(workspace, "missing-node-binary") });
      const result = await runNode([file], { cwd: workspace, env: supervisorEnv(workspace), timeoutMs: 15_000 });
      expect(result.timedOut).toBe(false);
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain("failed to start");
      expect(`${result.stdout}${result.stderr}`).not.toMatch(/Unhandled 'error' event|UnhandledPromiseRejection/);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }, 25_000);

  it("does not hang when a child exited before waitAll attached its listener", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "junde-render-waitall-"));
    try {
      for (const name of ["api", "worker"]) {
        await writeFile(join(workspace, `${name}.mjs`), "setTimeout(() => process.exit(0), 10);\n");
      }
      const file = await patchedSupervisor(workspace, { extraDelayBeforeWaitAll: true });
      const patched = (await readFile(file, "utf8"))
        .replace('spawnChild("api", "apps/api/src/server.js");', `spawnChild("api", ${JSON.stringify(join(workspace, "api.mjs"))});`)
        .replace('spawnChild("worker", "apps/worker/src/worker.js");', `spawnChild("worker", ${JSON.stringify(join(workspace, "worker.mjs"))});`);
      await writeFile(file, patched);
      const result = await runNode([file], { cwd: workspace, env: supervisorEnv(workspace), timeoutMs: 15_000 });
      expect(result.timedOut, `supervisor hung waiting for already-exited children: ${result.stdout.slice(-300)}`).toBe(false);
      // 必须真正走完 waitAll 并打印收尾日志；旧实现挂起的 top-level await 会被 Node 以 13 号退出，
      // 在事件循环空转时掩盖「监听不到已退出子进程」的缺陷。
      expect(result.stdout).toContain("all children exited");
      expect(result.code).toBe(1);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }, 25_000);
});

describe.skipIf(!DATABASE_URL)("db/migrate.mjs", () => {
  it("fails with a bounded lock timeout when another session holds the migration lock", async () => {
    const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 1 });
    const client = await pool.connect();
    await client.query("SELECT pg_advisory_lock(hashtext('junde-db-migrate'))");
    const startedAt = Date.now();
    try {
      const result = await runNode(["db/migrate.mjs"], { timeoutMs: 20_000, env: { ...process.env, DATABASE_HOST_URL: "" } });
      const elapsed = Date.now() - startedAt;
      expect(result.timedOut).toBe(false);
      expect(result.code, `${result.stdout}\n${result.stderr}`.slice(-800)).not.toBe(0);
      expect(`${result.stdout}${result.stderr}`).toMatch(/lock timeout|canceling statement due to lock timeout/i);
      expect(elapsed).toBeGreaterThanOrEqual(4_000);
    } finally {
      await client.query("SELECT pg_advisory_unlock(hashtext('junde-db-migrate'))");
      client.release();
      await pool.end();
    }
  }, 30_000);
});
