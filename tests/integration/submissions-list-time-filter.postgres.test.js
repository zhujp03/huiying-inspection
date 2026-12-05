import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { buildApp } from "../../apps/api/src/app.js";
import { createPasswordService } from "../../apps/api/src/auth/passwords.js";
import { uuidv7 } from "../../apps/api/src/ids.js";
import { seedRbac } from "../../db/seeds/rbac.mjs";

import { assertIntegrationTestDatabase } from "../helpers/test-database-guard.mjs";

// 集成测试会清空业务表：误指向开发库时立即失败而不是清空数据。
assertIntegrationTestDatabase();

// 管理后台「提交时间」筛选来自 <input type="datetime-local">，经 URL 原样上送 YYYY-MM-DDTHH:mm，
// 修复前只接受 YYYY-MM-DD 会被 422；同时非法/不存在的日历时间必须继续 422（不能流到 PG 变成 500）。
// 校验通过的值仍原样绑定 $n::timestamptz（不截断日期、不在 JS 换算时区）：无时区表单用同一 SQL
// 表达式的结果作 oracle，显式 Z / ±HH:MM 的用例给出与运行环境无关的确定断言。

const connectionString = process.env.DATABASE_URL;
const test = connectionString ? it.sequential : it.skip;
const pool = connectionString ? new pg.Pool({ connectionString, max: 10 }) : null;
let databaseLock = null;
const config = {
  NODE_ENV: "test", API_REQUEST_TIMEOUT_MS: 12000, AUTH_HASH_MAX_CONCURRENCY: 2, AUTH_HASH_MAX_QUEUE: 8,
  AUTH_TOKEN_HMAC_KEY: "auth-test-key-auth-test-key-auth-test-key", PHONE_ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 7).toString("base64"),
};

let phoneSequence = 200;
async function insertUser(username, displayName) {
  const userId = uuidv7();
  const { encrypt, hmac: phoneHmac, normalizePhone } = await import("../../apps/api/src/auth/crypto.js");
  const phoneKey = Buffer.from(config.PHONE_ENCRYPTION_KEY_BASE64, "base64");
  phoneSequence += 1;
  const normalizedPhone = normalizePhone(`138000${String(phoneSequence).padStart(5, "0")}`);
  await pool.query("INSERT INTO users (id,username_display,username_normalized,display_name,phone_ciphertext,phone_lookup_hmac,phone_verified_at,password_hash,status) VALUES ($1,$2,$3,$4,$5,$6,now(),$7,'approved_active')",
    [userId, username, username, displayName, encrypt(phoneKey, normalizedPhone), phoneHmac(config.AUTH_TOKEN_HMAC_KEY, normalizedPhone), await createPasswordService().hash("a-secure-password")]);
  return userId;
}

// 基础世界：超管（范围 all）+ 探员 + 省区/门店/题库 + 已登录 admin 会话
async function createWorld() {
  const adminId = await insertUser("timeadmin", "时间超管");
  const inspectorId = await insertUser("timeinspector", "时间探员");
  const superAdmin = await pool.query("SELECT id FROM roles WHERE code = 'super_admin'");
  await pool.query("INSERT INTO user_roles (id,user_id,role_id) VALUES ($1,$2,$3)", [uuidv7(), adminId, superAdmin.rows[0].id]);
  await pool.query("INSERT INTO user_data_scopes (id,user_id,scope_type) VALUES ($1,$2,'all')", [uuidv7(), adminId]);
  const provinceId = uuidv7(); const cityId = uuidv7(); const regionId = uuidv7();
  await pool.query("INSERT INTO regions (id,name,code,level) VALUES ($1,'上海市','310000',1)", [provinceId]);
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,'市辖区','310100',$2,2)", [cityId, provinceId]);
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,'筛选区','310106',$2,3)", [regionId, cityId]);
  const storeId = uuidv7();
  await pool.query("INSERT INTO stores (id,business_no,name,region_id,address,latitude_gcj02,longitude_gcj02,coordinate_source,location_verified_at,location_verified_by) VALUES ($1,'S-TIME','时间筛选门店',$2,'测试地址',31.2304,121.4737,'poi',now(),$3)", [storeId, regionId, adminId]);
  const templateId = uuidv7(); const versionId = uuidv7();
  await pool.query("INSERT INTO questionnaire_templates (id,name,mode,created_by) VALUES ($1,'时间筛选题库','secret',$2)", [templateId, adminId]);
  await pool.query("INSERT INTO questionnaire_versions (id,template_id,version_number,status,created_by) VALUES ($1,$2,1,'draft',$3)", [versionId, templateId, adminId]);
  const app = buildApp({ config, pool, logger: false, providers: { verifyCaptcha: async () => true, sendSms: async () => ({ messageId: "test" }) } });
  const login = await app.inject({ method: "POST", url: "/api/admin/auth/login", payload: { username: "timeadmin", password: "a-secure-password" } });
  expect(login.statusCode, login.body).toBe(200);
  return { adminId, inspectorId, app, storeId, versionId, headers: { cookie: login.headers["set-cookie"], "x-csrf-token": login.json().csrfToken, "idempotency-key": uuidv7() } };
}

// 直插一份最小提交（不经探员全流程）：submitted_at 显式指定，作为筛选边界的数据来源
let submissionSequence = 0;
async function insertSubmission({ storeId, versionId, userId, submittedAt, name }) {
  submissionSequence += 1;
  const campaignId = uuidv7();
  const assignmentId = uuidv7();
  const attemptId = uuidv7();
  const submissionId = uuidv7();
  const startsAt = new Date(Date.now() - 3_600_000);
  const dueAt = new Date(Date.now() + 3_600_000);
  await pool.query("INSERT INTO audit_campaigns (id,business_no,name,store_id,starts_at,due_at,questionnaire_deadline_at,status,created_by) VALUES ($1,$2,$3,$4,$5,$6,$6,'draft',$7)", [campaignId, `C-TIME-${String(submissionSequence).padStart(3, "0")}`, name, storeId, startsAt, dueAt, userId]);
  await pool.query("INSERT INTO audit_assignments (id,business_no,campaign_id,inspector_id,questionnaire_version_id,task_type,starts_at,due_at,budget_limit_cents,status,created_by) VALUES ($1,$2,$3,$4,$5,'secret',$6,$7,0,'draft',$8)", [assignmentId, `A-TIME-${String(submissionSequence).padStart(3, "0")}`, campaignId, userId, versionId, startsAt, dueAt, userId]);
  await pool.query("INSERT INTO survey_attempts (id,assignment_id,questionnaire_version_id,mode,status) VALUES ($1,$2,$3,'secret','draft')", [attemptId, assignmentId, versionId]);
  await pool.query(`INSERT INTO submission_versions (id,attempt_id,assignment_id,campaign_id,questionnaire_version_id,submitted_by,submitted_at,total_score,max_score,issue_count,answer_snapshot_json,dish_snapshot_json,other_snapshot_json,evidence_snapshot_json,receipt_snapshot_json,ocr_snapshot_json,integrity_hash)
    VALUES ($1,$2,$3,$4,$5,$6,$7,5,5,0,'[]','[]','{}','[]','[]','[]',$8)`, [submissionId, attemptId, assignmentId, campaignId, versionId, userId, submittedAt, "d".repeat(64)]);
  return submissionId;
}

// oracle：与接口相同的 $n::timestamptz 绑定与排序（默认 asc：submitted_at, then id）
async function expectedIds({ from, to } = {}) {
  const params = [];
  const conditions = [];
  if (from) { params.push(from); conditions.push(`submitted_at >= $${params.length}::timestamptz`); }
  if (to) { params.push(to); conditions.push(`submitted_at <= $${params.length}::timestamptz`); }
  const result = await pool.query(`SELECT id FROM submission_versions ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""} ORDER BY submitted_at, id`, params);
  return result.rows.map((row) => row.id);
}

const listSubmissions = async (app, headers, query) => {
  const response = await app.inject({ method: "GET", url: `/api/admin/submissions?${query}`, headers });
  expect(response.statusCode, `${query}: ${response.body}`).toBe(200);
  return response.json();
};

describe.sequential("PostgreSQL admin submissions submitted-time filter", () => {
  beforeEach(async () => {
    if (!pool) return;
    databaseLock = await pool.connect();
    await databaseLock.query("SELECT pg_advisory_lock(hashtext('junde-postgres-integration-tests'))");
    await pool.query("TRUNCATE export_jobs,audit_logs,submission_question_scores,submission_versions,survey_attempts,object_reconciliation_runs,retention_runs,legal_holds,object_cleanup_jobs,question_answer_edit_session_removals,question_evidence_attachments,question_answer_edit_sessions,question_answers,checkin_exemptions,audit_checkins,assignment_dish_requirements,audit_assignments,audit_campaigns,question_evidence_requirements,questions,questionnaire_versions,questionnaire_templates,question_categories,brands,stores,regions,auth_sessions,password_reset_tokens,phone_verification_challenges,rate_limit_buckets,inspector_registrations,user_roles,role_permissions,user_data_scopes,roles,permissions,users RESTART IDENTITY CASCADE");
    await seedRbac(pool);
    await pool.query("INSERT INTO question_categories (id,code,name,sort_order) VALUES ($1,'environment','环境卫生',1),($2,'service','为客服务',2),($3,'product','产品品质',3)", [uuidv7(), uuidv7(), uuidv7()]);
  });
  afterEach(async () => {
    if (!databaseLock) return;
    await databaseLock.query("SELECT pg_advisory_unlock(hashtext('junde-postgres-integration-tests'))");
    databaseLock.release();
    databaseLock = null;
  });
  afterAll(async () => { await pool?.end(); });

  test("显式 Z / 时区偏移 / 小数秒的筛选按真实 submitted_at 边界命中（含同刻边界）", async () => {
    const { app, headers, storeId, versionId, inspectorId } = await createWorld();
    const s1 = await insertSubmission({ storeId, versionId, userId: inspectorId, submittedAt: "2026-06-01T00:00:00.000Z", name: "零点提交" });
    const s2 = await insertSubmission({ storeId, versionId, userId: inspectorId, submittedAt: "2026-06-01T07:59:59.999Z", name: "差一毫秒" });
    const s3 = await insertSubmission({ storeId, versionId, userId: inspectorId, submittedAt: "2026-06-01T08:00:00.000Z", name: "整八点" });
    const s4 = await insertSubmission({ storeId, versionId, userId: inspectorId, submittedAt: "2026-06-01T08:00:30.000Z", name: "半分钟" });
    const s5 = await insertSubmission({ storeId, versionId, userId: inspectorId, submittedAt: "2026-06-01T08:00:30.500Z", name: "半秒" });
    const s6 = await insertSubmission({ storeId, versionId, userId: inspectorId, submittedAt: "2026-06-01T16:00:00.000Z", name: "东八区零点" });
    const s7 = await insertSubmission({ storeId, versionId, userId: inspectorId, submittedAt: "2026-06-01T15:59:59.000Z", name: "东八区前一秒" });

    const fromEight = await listSubmissions(app, headers, "submittedFrom=2026-06-01T08:00Z");
    expect(fromEight.total).toBe(5);
    expect(fromEight.items.map((row) => row.id)).toEqual([s3, s4, s5, s7, s6]);

    // 小写 z 等价（时区字母大小写不敏感）
    expect((await listSubmissions(app, headers, "submittedFrom=2026-06-01T08:00z")).total).toBe(5);

    const toHalfMinute = await listSubmissions(app, headers, "submittedTo=2026-06-01T08:00:30Z");
    expect(toHalfMinute.total).toBe(4);
    expect(toHalfMinute.items.map((row) => row.id)).toEqual([s1, s2, s3, s4]);

    // 东八区 16:00 = UTC 08:00：与上一条 fromEight 结果一致（筛选值不做时区换算，原样交给 PG）
    const plusEight = await listSubmissions(app, headers, `submittedFrom=${encodeURIComponent("2026-06-01T16:00:00+08:00")}`);
    expect(plusEight.items.map((row) => row.id)).toEqual([s3, s4, s5, s7, s6]);

    // 精确同刻上下界（>= 与 <= 都含边界）：只命中 s6
    const exact = await listSubmissions(app, headers, `submittedFrom=${encodeURIComponent("2026-06-01T16:00Z")}&submittedTo=${encodeURIComponent("2026-06-01T16:00Z")}`);
    expect(exact.total).toBe(1);
    expect(exact.items.map((row) => row.id)).toEqual([s6]);

    // 9 位小数秒：截断到毫秒语义（08:00:30.123456789 < 08:00:30.500）
    const fractional = await listSubmissions(app, headers, "submittedFrom=2026-06-01T08:00:30.123456789Z");
    expect(fractional.total).toBe(3);
    expect(fractional.items.map((row) => row.id)).toEqual([s5, s7, s6]);

    // 偏移换算参与筛选：14:00+08:00 = 06:00Z → 排除零点提交
    const shiftedFrom = await listSubmissions(app, headers, `submittedFrom=${encodeURIComponent("2026-06-01T14:00:00+08:00")}`);
    expect(shiftedFrom.total).toBe(6);
    expect(shiftedFrom.items.map((row) => row.id)).toEqual([s2, s3, s4, s5, s7, s6]);
    await app.close();
  });

  test("无时区 datetime-local 形式（含秒与小数秒）不再 422，且与 timestamptz 绑定语义一致", async () => {
    const { app, headers, storeId, versionId, inspectorId } = await createWorld();
    await insertSubmission({ storeId, versionId, userId: inspectorId, submittedAt: "2026-06-01T00:00:00.000Z", name: "零点提交" });
    await insertSubmission({ storeId, versionId, userId: inspectorId, submittedAt: "2026-06-01T07:59:59.999Z", name: "差一毫秒" });
    await insertSubmission({ storeId, versionId, userId: inspectorId, submittedAt: "2026-06-01T08:00:00.000Z", name: "整八点" });
    await insertSubmission({ storeId, versionId, userId: inspectorId, submittedAt: "2026-06-01T08:00:30.500Z", name: "半秒" });

    // datetime-local 原样形态：分钟精度
    const minute = await listSubmissions(app, headers, "submittedFrom=2026-06-01T08:00");
    expect(minute.items.map((row) => row.id)).toEqual(await expectedIds({ from: "2026-06-01T08:00" }));
    // 秒精度
    const second = await listSubmissions(app, headers, "submittedFrom=2026-06-01T08:00:30");
    expect(second.items.map((row) => row.id)).toEqual(await expectedIds({ from: "2026-06-01T08:00:30" }));
    // 小数秒（1 位）
    const fraction = await listSubmissions(app, headers, "submittedFrom=2026-06-01T08:00:30.5");
    expect(fraction.items.map((row) => row.id)).toEqual(await expectedIds({ from: "2026-06-01T08:00:30.5" }));
    // date-only 既有语义不变（仍按 timestamptz 比较，不做 ::date 截断）
    const dateOnly = await listSubmissions(app, headers, "submittedFrom=2026-06-01&submittedTo=2026-06-01");
    expect(dateOnly.items.map((row) => row.id)).toEqual(await expectedIds({ from: "2026-06-01", to: "2026-06-01" }));
    // 闰日合法值（2024 是闰年）：不被 422，边界语义同 timestamptz
    const leapDay = await listSubmissions(app, headers, "submittedFrom=2024-02-29");
    expect(leapDay.items.map((row) => row.id)).toEqual(await expectedIds({ from: "2024-02-29" }));
    // 组合：只有分钟精度的区间（后台「至」字段通常也是 datetime-local）
    const range = await listSubmissions(app, headers, "submittedFrom=2026-06-01T08:00&submittedTo=2026-06-01T08:00");
    expect(range.items.map((row) => row.id)).toEqual(await expectedIds({ from: "2026-06-01T08:00", to: "2026-06-01T08:00" }));
    await app.close();
  });

  test("非法格式与不存在的日历时间继续 422，绝不流到 PostgreSQL 变成 500", async () => {
    const { app, headers } = await createWorld();
    const invalid = ["2026-02-30", "2026-02-29", "2026-13-01", "2026-10-11T24:00", "2026-10-11T08:60", "2026-10-11T08:00:61", "abc", "2026-10-11 08:00", "2026-10-11T08:00+99:00", "2026-10-11T08:00+08:60", "2026-04-31T00:00Z"];
    for (const value of invalid) {
      const response = await app.inject({ method: "GET", url: `/api/admin/submissions?submittedFrom=${encodeURIComponent(value)}`, headers });
      expect(response.statusCode, `${value}: ${response.body}`).toBe(422);
      expect(response.json().error.code, value).toBe("VALIDATION_FAILED");
    }
    for (const value of ["2026-02-30", "2026-13-01", "abc"]) {
      const response = await app.inject({ method: "GET", url: `/api/admin/submissions?submittedTo=${encodeURIComponent(value)}`, headers });
      expect(response.statusCode, `submittedTo=${value}: ${response.body}`).toBe(422);
      expect(response.json().error.code, value).toBe("VALIDATION_FAILED");
    }
    await app.close();
  });
});
