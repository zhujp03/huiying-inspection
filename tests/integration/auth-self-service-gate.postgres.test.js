import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { buildApp } from "../../apps/api/src/app.js";
import { encrypt, hmac, normalizePhone, normalizeUsername, opaqueToken } from "../../apps/api/src/auth/crypto.js";
import { uuidv7 } from "../../apps/api/src/ids.js";
import { seedRbac } from "../../db/seeds/rbac.mjs";

import { assertIntegrationTestDatabase } from "../helpers/test-database-guard.mjs";

// 集成测试会清空业务表：误指向开发库时立即失败而不是清空数据。
assertIntegrationTestDatabase();

// 计数钩子必须在 vi.mock 工厂之前创建（vi.mock 会被提升到 import 之前）。
// 只替换密码服务工厂：路由与错误处理仍是生产实现，仅观察 hash/verify 调用次数并注入失败。
const passwordCalls = vi.hoisted(() => ({ hash: 0, verify: 0, failNextHash: null }));
vi.mock("../../apps/api/src/auth/passwords.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    createPasswordService: (options) => {
      const real = actual.createPasswordService(options);
      return Object.freeze({
        hash: async (password) => {
          passwordCalls.hash += 1;
          if (passwordCalls.failNextHash) {
            const error = passwordCalls.failNextHash;
            passwordCalls.failNextHash = null;
            throw error;
          }
          return real.hash(password);
        },
        verify: (hash, password) => {
          passwordCalls.verify += 1;
          return real.verify(hash, password);
        },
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
const CORRECT_CODE = "246810";
const providers = { verifyCaptcha: async () => true, sendSms: async () => ({ messageId: "test-message" }), generateCode: async () => CORRECT_CODE };

const buildTestApp = (configOverrides = {}, providerOverrides = {}) => buildApp({
  config: { ...config, ...configOverrides },
  pool,
  logger: false,
  providers: { ...providers, ...providerOverrides },
});

const phoneCodePayload = (phone) => ({ phone, captchaTicket: "test-ticket", captchaRandstr: "test-randstr" });
const registerPayload = (challengeId, phone, overrides = {}) => ({
  username: "SelfServiceUser", phone, password: "A-secure-pass", confirmPassword: "A-secure-pass",
  phoneChallengeId: challengeId, smsCode: CORRECT_CODE, ...overrides,
});
const beginChallenge = async (app, phone) => {
  const response = await app.inject({ method: "POST", url: "/api/auth/register/phone-code", payload: phoneCodePayload(phone) });
  expect(response.statusCode, response.body).toBe(200);
  return response.json().phoneChallengeId;
};
const insertUser = async ({ username, displayName, phone, status = "approved_active" }) => {
  const id = uuidv7();
  await pool.query(`INSERT INTO users (id,username_display,username_normalized,display_name,phone_ciphertext,phone_lookup_hmac,phone_verified_at,password_hash,status)
    VALUES ($1,$2,$3,$4,$5,$6,now(),'argon2-placeholder',$7)`,
  [id, username, normalizeUsername(username), displayName, encrypt(encryptionKey, normalizePhone(phone)), hmac(config.AUTH_TOKEN_HMAC_KEY, normalizePhone(phone)), status]);
  return id;
};
const count = async (sql, params = []) => Number((await pool.query(sql, params)).rows[0].n);

describe.sequential("self-service auth hardening", () => {
  beforeEach(async () => {
    if (!pool) return;
    databaseLock = await pool.connect();
    await databaseLock.query("SELECT pg_advisory_lock(hashtext('junde-auth-self-service-gate-tests'))");
    await pool.query("TRUNCATE auth_sessions, password_reset_tokens, phone_verification_challenges, rate_limit_buckets, inspector_registrations, user_roles, role_permissions, user_data_scopes, roles, permissions, audit_logs, users RESTART IDENTITY CASCADE");
    await seedRbac(pool);
    passwordCalls.hash = 0;
    passwordCalls.verify = 0;
    passwordCalls.failNextHash = null;
  });
  afterEach(async () => {
    if (!databaseLock) return;
    await databaseLock.query("SELECT pg_advisory_unlock(hashtext('junde-auth-self-service-gate-tests'))");
    databaseLock.release();
    databaseLock = null;
  });
  afterAll(async () => { await pool?.end(); });

  test("AUTH_SELF_SERVICE=disabled turns all six self-service endpoints into a side-effect-free 503", async () => {
    const app = buildTestApp({ AUTH_SELF_SERVICE: "disabled" });
    const requests = [
      ["/api/auth/register/phone-code", phoneCodePayload("13800000000")],
      ["/api/auth/register", registerPayload(uuidv7(), "13800000000")],
      ["/api/auth/registration/resubmit", { phoneChallengeId: uuidv7(), smsCode: CORRECT_CODE }],
      ["/api/auth/password-resets/code", phoneCodePayload("13800000000")],
      ["/api/auth/password-resets/verify", { phoneChallengeId: uuidv7(), smsCode: CORRECT_CODE }],
      ["/api/auth/password-resets/complete", { resetToken: "x".repeat(43), password: "A-secure-pass", confirmPassword: "A-secure-pass" }],
    ];
    for (const [url, payload] of requests) {
      const response = await app.inject({ method: "POST", url, payload });
      expect(response.statusCode, `${url} ${response.body}`).toBe(503);
      expect(response.json().error, url).toMatchObject({ code: "AUTH_SELF_SERVICE_DISABLED", retryable: false });
    }
    expect(passwordCalls.hash).toBe(0);
    expect(passwordCalls.verify).toBe(0);
    expect(await count("SELECT count(*)::int n FROM users")).toBe(0);
    expect(await count("SELECT count(*)::int n FROM phone_verification_challenges")).toBe(0);
    expect(await count("SELECT count(*)::int n FROM rate_limit_buckets")).toBe(0);
    expect(await count("SELECT count(*)::int n FROM password_reset_tokens")).toBe(0);
    expect(await count("SELECT count(*)::int n FROM inspector_registrations")).toBe(0);
    await app.close();
  });

  test("AUTH_SELF_SERVICE=enabled keeps the full registration flow working", async () => {
    const app = buildTestApp({ AUTH_SELF_SERVICE: "enabled" });
    const challengeId = await beginChallenge(app, "13800000000");
    const registration = await app.inject({ method: "POST", url: "/api/auth/register", payload: registerPayload(challengeId, "13800000000") });
    expect(registration.statusCode, registration.body).toBe(201);
    expect(await count("SELECT count(*)::int n FROM users")).toBe(1);
    await app.close();
  });

  test("sandbox mode without a fixed code falls back to a random six-digit code", async () => {
    let sentCode = null;
    const app = buildTestApp({}, { generateCode: async () => null, sendSms: async ({ code }) => { sentCode = code; return { messageId: "test-message" }; } });
    const challengeId = await beginChallenge(app, "13800000000");
    expect(sentCode).toMatch(/^\d{6}$/);
    const registration = await app.inject({ method: "POST", url: "/api/auth/register", payload: registerPayload(challengeId, "13800000000", { smsCode: sentCode }) });
    expect(registration.statusCode, registration.body).toBe(201);
    await app.close();
  });

  test("registration verifies the challenge before hashing: invalid codes never reach Argon2id", async () => {
    const app = buildTestApp();
    const challengeId = await beginChallenge(app, "13800000000");
    const hashBefore = passwordCalls.hash;
    const wrong = await app.inject({ method: "POST", url: "/api/auth/register", payload: registerPayload(challengeId, "13800000000", { smsCode: "000000" }) });
    expect(wrong.statusCode).toBe(422);
    expect(wrong.json().error.code).toBe("SMS_CODE_INVALID");
    const missing = await app.inject({ method: "POST", url: "/api/auth/register", payload: registerPayload(uuidv7(), "13800000001", { username: "MissingChallengeUser" }) });
    expect(missing.statusCode).toBe(409);
    expect(passwordCalls.hash).toBe(hashBefore);
    const success = await app.inject({ method: "POST", url: "/api/auth/register", payload: registerPayload(challengeId, "13800000000") });
    expect(success.statusCode, success.body).toBe(201);
    expect(passwordCalls.hash).toBe(hashBefore + 1);
    await app.close();
  });

  test("a hashing failure rolls back the registration transaction and leaves the challenge unconsumed", async () => {
    const app = buildTestApp();
    const challengeId = await beginChallenge(app, "13800000000");
    passwordCalls.failNextHash = Object.assign(new Error("hash queue full"), { code: "AUTH_BUSY" });
    const busy = await app.inject({ method: "POST", url: "/api/auth/register", payload: registerPayload(challengeId, "13800000000") });
    expect(busy.statusCode).toBe(503);
    expect(busy.json().error.code).toBe("AUTH_BUSY");
    const challenge = (await pool.query("SELECT consumed_at, invalidated_at, failed_attempts FROM phone_verification_challenges WHERE id = $1", [challengeId])).rows[0];
    expect(challenge.consumed_at).toBeNull();
    expect(Number(challenge.failed_attempts)).toBe(0);
    const retry = await app.inject({ method: "POST", url: "/api/auth/register", payload: registerPayload(challengeId, "13800000000", { username: "RetryAfterBusyUser" }) });
    expect(retry.statusCode, retry.body).toBe(201);
    await app.close();
  });

  test("password-resets/complete verifies the token before hashing and keeps it on hash failure", async () => {
    const userId = await insertUser({ username: "ResetBusy", displayName: "重置忙", phone: "13800000000" });
    const rawToken = opaqueToken();
    await pool.query("INSERT INTO password_reset_tokens (id,user_id,token_hmac,expires_at) VALUES ($1,$2,$3,$4)",
      [uuidv7(), userId, hmac(config.AUTH_TOKEN_HMAC_KEY, rawToken), new Date(Date.now() + 600_000)]);
    const app = buildTestApp();
    const hashBefore = passwordCalls.hash;
    const invalid = await app.inject({ method: "POST", url: "/api/auth/password-resets/complete", payload: { resetToken: opaqueToken(), password: "New-secure-pass", confirmPassword: "New-secure-pass" } });
    expect(invalid.statusCode).toBe(409);
    expect(invalid.json().error.code).toBe("RESET_TOKEN_INVALID");
    expect(passwordCalls.hash).toBe(hashBefore);
    passwordCalls.failNextHash = Object.assign(new Error("hash queue full"), { code: "AUTH_BUSY" });
    const busy = await app.inject({ method: "POST", url: "/api/auth/password-resets/complete", payload: { resetToken: rawToken, password: "New-secure-pass", confirmPassword: "New-secure-pass" } });
    expect(busy.statusCode).toBe(503);
    expect(busy.json().error.code).toBe("AUTH_BUSY");
    const token = (await pool.query("SELECT consumed_at FROM password_reset_tokens WHERE token_hmac = $1", [hmac(config.AUTH_TOKEN_HMAC_KEY, rawToken)])).rows[0];
    expect(token.consumed_at).toBeNull();
    const retry = await app.inject({ method: "POST", url: "/api/auth/password-resets/complete", payload: { resetToken: rawToken, password: "New-secure-pass", confirmPassword: "New-secure-pass" } });
    expect(retry.statusCode, retry.body).toBe(204);
    await app.close();
  });

  test("the phone-number rate limit is consumed only after CAPTCHA passes", async () => {
    let captchaPasses = false;
    const app = buildTestApp({}, { verifyCaptcha: async () => captchaPasses });
    const rejected = await app.inject({ method: "POST", url: "/api/auth/register/phone-code", payload: phoneCodePayload("13800000000") });
    expect(rejected.statusCode).toBe(422);
    expect(rejected.json().error.code).toBe("CAPTCHA_REJECTED");
    expect(await count("SELECT count(*)::int n FROM rate_limit_buckets WHERE scope = $1", ["sms:registration:phone"])).toBe(0);
    expect(await count("SELECT count(*)::int n FROM phone_verification_challenges")).toBe(0);
    captchaPasses = true;
    const accepted = await app.inject({ method: "POST", url: "/api/auth/register/phone-code", payload: phoneCodePayload("13800000000") });
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect(await count("SELECT count(*)::int n FROM rate_limit_buckets WHERE scope = $1", ["sms:registration:phone"])).toBe(1);
    await app.close();
  });

  test("password reset codes answer registered and unregistered phones with an identical shape and text", async () => {
    await insertUser({ username: "RegisteredPhone", displayName: "已注册", phone: "13800000001" });
    const sent = [];
    const app = buildTestApp({}, { sendSms: async ({ phone, code }) => { sent.push({ phone, code }); return { messageId: "test-message" }; } });
    const registered = await app.inject({ method: "POST", url: "/api/auth/password-resets/code", payload: phoneCodePayload("13800000001") });
    const unregistered = await app.inject({ method: "POST", url: "/api/auth/password-resets/code", payload: phoneCodePayload("13800000002") });
    expect(registered.statusCode, registered.body).toBe(200);
    expect(unregistered.statusCode, unregistered.body).toBe(200);
    expect(Object.keys(unregistered.json()).sort()).toEqual(Object.keys(registered.json()).sort());
    expect(unregistered.json().message).toBe(registered.json().message);
    expect(unregistered.json().phoneChallengeId).toMatch(/^[0-9a-f-]{36}$/);
    expect(unregistered.json().phoneChallengeId).not.toBe(registered.json().phoneChallengeId);
    expect(sent).toHaveLength(1);
    expect(await count("SELECT count(*)::int n FROM phone_verification_challenges")).toBe(1);
    expect(await count("SELECT count(*)::int n FROM phone_verification_challenges WHERE id = $1", [registered.json().phoneChallengeId])).toBe(1);
    expect(await count("SELECT count(*)::int n FROM phone_verification_challenges WHERE id = $1", [unregistered.json().phoneChallengeId])).toBe(0);
    await app.close();
  });

  test("register and password reset endpoints are IP rate limited", async () => {
    const app = buildTestApp();
    const registerAttempt = () => app.inject({ method: "POST", url: "/api/auth/register", payload: registerPayload(uuidv7(), "13800000000") });
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const response = await registerAttempt();
      expect(response.statusCode, response.body).toBe(409);
    }
    const limitedRegister = await registerAttempt();
    expect(limitedRegister.statusCode).toBe(429);
    expect(limitedRegister.json().error).toMatchObject({ code: "RATE_LIMITED", retryable: true });
    const completeAttempt = () => app.inject({ method: "POST", url: "/api/auth/password-resets/complete", payload: { resetToken: opaqueToken(), password: "New-secure-pass", confirmPassword: "New-secure-pass" } });
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const response = await completeAttempt();
      expect(response.statusCode, response.body).toBe(409);
    }
    const limitedComplete = await completeAttempt();
    expect(limitedComplete.statusCode).toBe(429);
    expect(passwordCalls.hash).toBe(0);
    await app.close();
  });

  test("password reset verification and registration resubmit are IP rate limited", async () => {
    const app = buildTestApp();
    const verifyAttempt = () => app.inject({ method: "POST", url: "/api/auth/password-resets/verify", payload: { phoneChallengeId: uuidv7(), smsCode: CORRECT_CODE } });
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect((await verifyAttempt()).statusCode).toBe(409);
    }
    const limitedVerify = await verifyAttempt();
    expect(limitedVerify.statusCode).toBe(429);
    expect(limitedVerify.json().error.code).toBe("RATE_LIMITED");
    const resubmitAttempt = () => app.inject({ method: "POST", url: "/api/auth/registration/resubmit", payload: { phoneChallengeId: uuidv7(), smsCode: CORRECT_CODE } });
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect((await resubmitAttempt()).statusCode).toBe(401);
    }
    const limitedResubmit = await resubmitAttempt();
    expect(limitedResubmit.statusCode).toBe(429);
    expect(limitedResubmit.json().error.code).toBe("RATE_LIMITED");
    await app.close();
  });

  test("password reset completion stores the user snapshot in the audit log", async () => {
    await insertUser({ username: "ResetAudit", displayName: "重置快照", phone: "13800000000" });
    const userId = (await pool.query("SELECT id FROM users WHERE username_normalized = $1", [normalizeUsername("ResetAudit")])).rows[0].id;
    const rawToken = opaqueToken();
    await pool.query("INSERT INTO password_reset_tokens (id,user_id,token_hmac,expires_at) VALUES ($1,$2,$3,$4)",
      [uuidv7(), userId, hmac(config.AUTH_TOKEN_HMAC_KEY, rawToken), new Date(Date.now() + 600_000)]);
    const app = buildTestApp();
    const complete = await app.inject({ method: "POST", url: "/api/auth/password-resets/complete", payload: { resetToken: rawToken, password: "New-secure-pass", confirmPassword: "New-secure-pass" } });
    expect(complete.statusCode, complete.body).toBe(204);
    const audit = (await pool.query("SELECT actor_name, actor_username FROM audit_logs WHERE action = 'password_reset_completed' AND subject_id = $1", [userId])).rows[0];
    expect(audit).toEqual({ actor_name: "重置快照", actor_username: "ResetAudit" });
    await app.close();
  });
});
