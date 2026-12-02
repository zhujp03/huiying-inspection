import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import argon2 from "argon2";
import pg from "pg";
import { buildApp } from "../../apps/api/src/app.js";
import { encrypt, hmac, normalizePhone, normalizeUsername } from "../../apps/api/src/auth/crypto.js";
import { uuidv7 } from "../../apps/api/src/ids.js";
import { seedRbac } from "../../db/seeds/rbac.mjs";

import { assertIntegrationTestDatabase } from "../helpers/test-database-guard.mjs";

// 集成测试会清空业务表：误指向开发库时立即失败而不是清空数据。
assertIntegrationTestDatabase();

// 计数钩子必须在 vi.mock 工厂之前创建（vi.mock 会被提升到 import 之前）。
const passwordCalls = vi.hoisted(() => ({ hash: 0, verify: 0 }));
vi.mock("../../apps/api/src/auth/passwords.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    createPasswordService: (options) => {
      const real = actual.createPasswordService(options);
      return Object.freeze({
        hash: (password) => { passwordCalls.hash += 1; return real.hash(password); },
        verify: (hash, password) => { passwordCalls.verify += 1; return real.verify(hash, password); },
      });
    },
  };
});

const connectionString = process.env.DATABASE_URL;
const test = connectionString ? it : it.skip;
const pool = connectionString ? new pg.Pool({ connectionString, max: 10 }) : null;
let databaseLock = null;
const config = {
  NODE_ENV: "test", API_REQUEST_TIMEOUT_MS: 12000, AUTH_HASH_MAX_CONCURRENCY: 2, AUTH_HASH_MAX_QUEUE: 8,
  AUTH_TOKEN_HMAC_KEY: "auth-test-key-auth-test-key-auth-test-key", PHONE_ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 7).toString("base64"),
};
const encryptionKey = Buffer.from(config.PHONE_ENCRYPTION_KEY_BASE64, "base64");
const PASSWORD = "A-secure-pass";
const providers = { verifyCaptcha: async () => true, sendSms: async () => ({ messageId: "test-message" }) };
const passwordHash = () => argon2.hash(PASSWORD, { type: argon2.argon2id, memoryCost: 19 * 1024, timeCost: 2, parallelism: 1 });

const insertUser = async ({ username, displayName, phone, status = "approved_active", roles = [], hash = null }) => {
  const id = uuidv7();
  await pool.query(`INSERT INTO users (id,username_display,username_normalized,display_name,phone_ciphertext,phone_lookup_hmac,phone_verified_at,password_hash,status)
    VALUES ($1,$2,$3,$4,$5,$6,now(),$7,$8)`,
  [id, username, normalizeUsername(username), displayName, encrypt(encryptionKey, normalizePhone(phone)), hmac(config.AUTH_TOKEN_HMAC_KEY, normalizePhone(phone)), hash || await passwordHash(), status]);
  for (const roleCode of roles) {
    const role = await pool.query("SELECT id FROM roles WHERE code = $1", [roleCode]);
    await pool.query("INSERT INTO user_roles (id,user_id,role_id) VALUES ($1,$2,$3)", [uuidv7(), id, role.rows[0].id]);
  }
  return id;
};

describe.sequential("login hardening and multi-role priority", () => {
  beforeEach(async () => {
    if (!pool) return;
    databaseLock = await pool.connect();
    await databaseLock.query("SELECT pg_advisory_lock(hashtext('junde-login-rate-limit-tests'))");
    await pool.query("TRUNCATE auth_sessions, password_reset_tokens, phone_verification_challenges, rate_limit_buckets, inspector_registrations, user_roles, role_permissions, user_data_scopes, roles, permissions, audit_logs, users RESTART IDENTITY CASCADE");
    await seedRbac(pool);
    passwordCalls.hash = 0;
    passwordCalls.verify = 0;
  });
  afterEach(async () => {
    if (!databaseLock) return;
    await databaseLock.query("SELECT pg_advisory_unlock(hashtext('junde-login-rate-limit-tests'))");
    databaseLock.release();
    databaseLock = null;
  });
  afterAll(async () => { await pool?.end(); });

  test("repeated failures for one username are rate limited before password verification", async () => {
    await insertUser({ username: "FailUser", displayName: "失败用户", phone: "13800000000" });
    const app = buildApp({ config, pool, logger: false, providers });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "FailUser", password: "wrong-pass" } });
      expect(response.statusCode, response.body).toBe(401);
      expect(response.json().error.code).toBe("INVALID_CREDENTIALS");
    }
    const verifyBefore = passwordCalls.verify;
    const limited = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "FailUser", password: PASSWORD } });
    expect(limited.statusCode, limited.body).toBe(429);
    expect(limited.json().error).toMatchObject({ code: "RATE_LIMITED", retryable: true });
    expect(passwordCalls.verify).toBe(verifyBefore);
    await app.close();
  });

  test("an unknown username still performs one Argon2id verify against a memoized dummy hash", async () => {
    const app = buildApp({ config, pool, logger: false, providers });
    const hashBefore = passwordCalls.hash;
    const verifyBefore = passwordCalls.verify;
    const first = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "NoSuchUser", password: "whatever-pass" } });
    expect(first.statusCode).toBe(401);
    expect(first.json().error.code).toBe("INVALID_CREDENTIALS");
    expect(passwordCalls.verify).toBe(verifyBefore + 1);
    expect(passwordCalls.hash).toBe(hashBefore + 1);
    const second = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "NoSuchUser", password: "whatever-pass" } });
    expect(second.statusCode).toBe(401);
    expect(passwordCalls.verify).toBe(verifyBefore + 2);
    expect(passwordCalls.hash).toBe(hashBefore + 1);
    await app.close();
  });

  test("login audit snapshots username_display for both failures and successes", async () => {
    await insertUser({ username: "AuditActor", displayName: "审计显示名", phone: "13800000001", roles: ["inspector"] });
    const app = buildApp({ config, pool, logger: false, providers });
    // 用不同大小写登录：审计必须记录 user.username_display 的快照，而不是请求体里的原始输入。
    const failed = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "auditactor", password: "wrong-pass" } });
    expect(failed.statusCode).toBe(401);
    const failureAudit = (await pool.query("SELECT actor_name, actor_username FROM audit_logs WHERE action = 'login_failed'")).rows[0];
    expect(failureAudit).toEqual({ actor_name: "审计显示名", actor_username: "AuditActor" });
    const success = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "auditactor", password: PASSWORD } });
    expect(success.statusCode).toBe(200);
    const successAudit = (await pool.query("SELECT actor_name, actor_username FROM audit_logs WHERE action = 'inspector_login'")).rows[0];
    expect(successAudit).toEqual({ actor_name: "审计显示名", actor_username: "AuditActor" });
    await app.close();
  });

  test("a super_admin who also holds inspector can log into admin and keeps super_admin as the primary role", async () => {
    await insertUser({ username: "MultiRole", displayName: "多角色管理员", phone: "13800000002", roles: ["super_admin", "inspector"] });
    const app = buildApp({ config, pool, logger: false, providers });
    const login = await app.inject({ method: "POST", url: "/api/admin/auth/login", payload: { username: "MultiRole", password: PASSWORD } });
    expect(login.statusCode, login.body).toBe(200);
    expect(login.json().user.role).toBe("super_admin");
    const me = await app.inject({ method: "GET", url: "/api/me", headers: { cookie: login.headers["set-cookie"] } });
    expect(me.statusCode, me.body).toBe(200);
    expect(me.json().user.role).toBe("super_admin");
    await app.close();
  });

  test("a pure inspector still cannot log into the admin console, but active non-inspector accounts can use the inspector login", async () => {
    await insertUser({ username: "PureInspector", displayName: "纯探员", phone: "13800000003", roles: ["inspector"] });
    await insertUser({ username: "AdminOnly", displayName: "仅管理员", phone: "13800000004", roles: ["admin"] });
    const app = buildApp({ config, pool, logger: false, providers });
    const denied = await app.inject({ method: "POST", url: "/api/admin/auth/login", payload: { username: "PureInspector", password: PASSWORD } });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error.code).toBe("ADMIN_ACCESS_DENIED");
    const allowed = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "AdminOnly", password: PASSWORD } });
    expect(allowed.statusCode, allowed.body).toBe(200);
    expect(allowed.json().user.status).toBe("approved_active");
    await app.close();
  });
});
