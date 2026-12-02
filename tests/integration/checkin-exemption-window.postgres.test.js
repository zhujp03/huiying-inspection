import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { buildApp } from "../../apps/api/src/app.js";
import { createPasswordService } from "../../apps/api/src/auth/passwords.js";
import { encrypt, hmac, normalizePhone } from "../../apps/api/src/auth/crypto.js";
import { seedRbac } from "../../db/seeds/rbac.mjs";
import { uuidv7 } from "../../apps/api/src/ids.js";

import { assertIntegrationTestDatabase } from "../helpers/test-database-guard.mjs";

// 集成测试会清空业务表：误指向开发库时立即失败而不是清空数据。
assertIntegrationTestDatabase();

const connectionString = process.env.DATABASE_URL;
const test = connectionString ? it : it.skip;
const pool = connectionString ? new pg.Pool({ connectionString, max: 10 }) : null;
let databaseLock = null;
const config = {
  NODE_ENV: "test", AUTH_HASH_MAX_CONCURRENCY: 2, AUTH_HASH_MAX_QUEUE: 8,
  AUTH_TOKEN_HMAC_KEY: "auth-test-key-auth-test-key-auth-test-key", PHONE_ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 7).toString("base64"),
};
const providers = { verifyCaptcha: async () => true, sendSms: async () => ({ messageId: "test-message" }) };
const TRUNCATE = `object_reconciliation_runs,retention_runs,legal_holds,object_cleanup_jobs,question_answer_edit_session_removals,question_evidence_attachments,question_answer_edit_sessions,question_answers,survey_attempts,checkin_exemptions,audit_checkins,assignment_dish_requirements,audit_assignments,audit_campaigns,question_evidence_requirements,questions,questionnaire_versions,questionnaire_templates,question_categories,brands,stores,regions,auth_sessions,password_reset_tokens,phone_verification_challenges,rate_limit_buckets,inspector_registrations,user_roles,role_permissions,user_data_scopes,roles,permissions,users RESTART IDENTITY CASCADE`;

async function seedUser({ role, username, phone }) {
  const passwordHash = await createPasswordService().hash("A-secure-pass");
  const encryptionKey = Buffer.from(config.PHONE_ENCRYPTION_KEY_BASE64, "base64");
  const userId = uuidv7();
  await pool.query(`INSERT INTO users (id,username_display,username_normalized,display_name,phone_ciphertext,phone_lookup_hmac,phone_verified_at,password_hash,status)
    VALUES ($1,$2,$3,'豁免测试用户',$4,$5,now(),$6,'approved_active')`,
    [userId, username, username.toLowerCase(), encrypt(encryptionKey, normalizePhone(phone)), hmac(config.AUTH_TOKEN_HMAC_KEY, normalizePhone(phone)), passwordHash]);
  const roleRow = await pool.query("SELECT id FROM roles WHERE code = $1", [role]);
  await pool.query("INSERT INTO user_roles (id,user_id,role_id) VALUES ($1,$2,$3)", [uuidv7(), userId, roleRow.rows[0].id]);
  if (role === "super_admin") await pool.query("INSERT INTO user_data_scopes (id,user_id,scope_type) VALUES ($1,$2,'all')", [uuidv7(), userId]);
  return userId;
}

let sequence = 0;
async function seedAssignment(adminId) {
  sequence += 1;
  const suffix = String(sequence).padStart(3, "0");
  const provinceId = uuidv7();
  const districtId = uuidv7();
  const storeId = uuidv7();
  const templateId = uuidv7();
  const versionId = uuidv7();
  const campaignId = uuidv7();
  await pool.query("INSERT INTO regions (id,name,code,level) VALUES ($1,'豁免省',$2,1)", [provinceId, `31${String(sequence).padStart(2, "0")}00`]);
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,$2,$3,$4,3)", [districtId, `豁免区${suffix}`, `31${String(sequence).padStart(2, "0")}06`, provinceId]);
  await pool.query(`INSERT INTO stores (id,business_no,name,region_id,address,latitude_gcj02,longitude_gcj02,coordinate_source)
    VALUES ($1,$2,'豁免门店',$3,'豁免地址',31.2304,121.4737,'poi')`, [storeId, `SE-${suffix}`, districtId]);
  await pool.query("INSERT INTO questionnaire_templates (id,name,mode,created_by) VALUES ($1,'豁免模板','secret',$2)", [templateId, adminId]);
  await pool.query("INSERT INTO questionnaire_versions (id,template_id,version_number,status,created_by,published_by,published_at) VALUES ($1,$2,1,'published',$3,$3,now())", [versionId, templateId, adminId]);
  await pool.query(`INSERT INTO audit_campaigns (id,business_no,name,store_id,starts_at,due_at,status,created_by)
    VALUES ($1,$2,'豁免任务',$3,now() - interval '1 hour',now() + interval '2 hours','published',$4)`, [campaignId, `CE-${suffix}`, storeId, adminId]);
  const assignmentId = uuidv7();
  await pool.query(`INSERT INTO audit_assignments (id,business_no,campaign_id,inspector_id,questionnaire_version_id,task_type,starts_at,due_at,budget_limit_cents,status,created_by)
    VALUES ($1,$2,$3,$4,$5,'secret',now() - interval '30 minutes',now() + interval '90 minutes',0,'assigned',$4)`, [assignmentId, `AE-${suffix}`, campaignId, adminId, versionId]);
  return assignmentId;
}

describe.sequential("check-in exemption 30 minute window (PostgreSQL clock)", () => {
  beforeEach(async () => {
    if (!pool) return;
    databaseLock = await pool.connect();
    await databaseLock.query("SELECT pg_advisory_lock(hashtext('junde-checkin-exemption-window-tests'))");
    await pool.query(`TRUNCATE ${TRUNCATE}`);
    await seedRbac(pool);
    await pool.query("INSERT INTO question_categories (id,code,name,sort_order) VALUES ($1,'environment','环境卫生',1),($2,'service','为客服务',2),($3,'product','产品品质',3)", [uuidv7(), uuidv7(), uuidv7()]);
  });
  afterEach(async () => {
    if (!databaseLock) return;
    await databaseLock.query("SELECT pg_advisory_unlock(hashtext('junde-checkin-exemption-window-tests'))");
    databaseLock.release();
    databaseLock = null;
  });
  afterAll(async () => { await pool?.end(); });

  test("creates the maximum 30 minute exemption without violating the CHECK constraint", async () => {
    const adminId = await seedUser({ role: "super_admin", username: "ExemptAdmin", phone: "13400000001" });
    const assignmentId = await seedAssignment(adminId);
    const app = buildApp({ config, pool, logger: false, providers });
    const login = await app.inject({ method: "POST", url: "/api/admin/auth/login", payload: { username: "ExemptAdmin", password: "A-secure-pass" } });
    expect(login.statusCode, login.body).toBe(200);
    const headers = { cookie: login.headers["set-cookie"], "x-csrf-token": login.json().csrfToken, "idempotency-key": uuidv7() };

    const created = await app.inject({ method: "POST", url: `/api/admin/assignments/${assignmentId}/check-in-exemptions`, headers, payload: { assignmentRevision: 0, reason: "定位服务异常", validForMinutes: 30 } });
    expect(created.statusCode, created.body).toBe(201);
    const exemption = created.json().exemption;
    expect(exemption.status).toBe("active");

    const window = await pool.query(`SELECT granted_at, valid_until, valid_until = granted_at + interval '30 minutes' AS exact,
      valid_until <= granted_at + interval '30 minutes' AS within_limit, EXTRACT(EPOCH FROM (valid_until - granted_at))::int AS span_seconds FROM checkin_exemptions WHERE id=$1`, [exemption.id]);
    expect(window.rows[0].exact).toBe(true);
    expect(window.rows[0].within_limit).toBe(true);
    expect(window.rows[0].span_seconds).toBe(30 * 60);
    expect(exemption.validUntil).toBe(window.rows[0].valid_until.toISOString());
    await app.close();
  });

  test("keeps other exemption durations on the same server-side clock", async () => {
    const adminId = await seedUser({ role: "super_admin", username: "ExemptAdmin", phone: "13400000002" });
    const app = buildApp({ config, pool, logger: false, providers });
    const login = await app.inject({ method: "POST", url: "/api/admin/auth/login", payload: { username: "ExemptAdmin", password: "A-secure-pass" } });
    expect(login.statusCode, login.body).toBe(200);
    const headers = { cookie: login.headers["set-cookie"], "x-csrf-token": login.json().csrfToken };

    for (const minutes of [1, 10, 29]) {
      const assignmentId = await seedAssignment(adminId);
      const created = await app.inject({ method: "POST", url: `/api/admin/assignments/${assignmentId}/check-in-exemptions`, headers: { ...headers, "idempotency-key": uuidv7() }, payload: { assignmentRevision: 0, reason: `豁免 ${minutes} 分钟`, validForMinutes: minutes } });
      expect(created.statusCode, created.body).toBe(201);
      const row = await pool.query("SELECT granted_at, valid_until, EXTRACT(EPOCH FROM (valid_until - granted_at))::int AS span_seconds FROM checkin_exemptions WHERE id=$1", [created.json().exemption.id]);
      expect(row.rows[0].span_seconds).toBe(minutes * 60);
      expect(row.rows[0].valid_until > row.rows[0].granted_at).toBe(true);
    }
    await app.close();
  });
});
