import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { buildApp } from "../../apps/api/src/app.js";
import { createPasswordService } from "../../apps/api/src/auth/passwords.js";
import { uuidv7 } from "../../apps/api/src/ids.js";
import { seedRbac } from "../../db/seeds/rbac.mjs";

import { assertIntegrationTestDatabase } from "../helpers/test-database-guard.mjs";

// 集成测试会清空业务表：误指向开发库时立即失败而不是清空数据。
assertIntegrationTestDatabase();

const connectionString = process.env.DATABASE_URL;
const dbTest = connectionString ? it : it.skip;
const pool = connectionString ? new pg.Pool({ connectionString, max: 10 }) : null;
let databaseLock = null;
const config = {
  NODE_ENV: "test", API_REQUEST_TIMEOUT_MS: 12000, AUTH_HASH_MAX_CONCURRENCY: 2, AUTH_HASH_MAX_QUEUE: 8,
  AUTH_TOKEN_HMAC_KEY: "auth-test-key-auth-test-key-auth-test-key", PHONE_ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 7).toString("base64"),
};
const providers = { verifyCaptcha: async () => true, sendSms: async () => ({ messageId: "test-message" }) };

async function createAdminUser(username) {
  const passwordHash = await createPasswordService().hash("A-secure-pass");
  const userId = uuidv7();
  await pool.query("INSERT INTO users (id,username_display,username_normalized,display_name,phone_ciphertext,phone_lookup_hmac,phone_verified_at,password_hash,status) VALUES ($1,$2,$3,$2,'cipher',$3,now(),$4,'approved_active')", [userId, username, username.toLowerCase(), passwordHash]);
  const role = await pool.query("SELECT id FROM roles WHERE code='admin'");
  await pool.query("INSERT INTO user_roles (id,user_id,role_id) VALUES ($1,$2,$3)", [uuidv7(), userId, role.rows[0].id]);
  await pool.query("INSERT INTO user_data_scopes (id,user_id,scope_type) VALUES ($1,$2,'all')", [uuidv7(), userId]);
  return userId;
}

async function loginAdmin(app, username) {
  const login = await app.inject({ method: "POST", url: "/api/admin/auth/login", payload: { username, password: "A-secure-pass" } });
  expect(login.statusCode, login.body).toBe(200);
  return { cookie: login.headers["set-cookie"], "x-csrf-token": login.json().csrfToken };
}

// 上海的省 → 市辖区 → 区县三级：直辖市的地级节点是「市辖区」，展示时应回退省名。
async function seedShanghaiRegions() {
  const provinceId = uuidv7();
  const cityId = uuidv7();
  const districtId = uuidv7();
  await pool.query("INSERT INTO regions (id,name,code,level) VALUES ($1,'上海市','310000',1)", [provinceId]);
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,'市辖区','310100',$2,2)", [cityId, provinceId]);
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,'静安区','310106',$2,3)", [districtId, cityId]);
  return { provinceId, cityId, districtId };
}

async function insertStore(businessNo, name, regionId, ownerId) {
  const storeId = uuidv7();
  await pool.query(`INSERT INTO stores (id,business_no,name,region_id,address,latitude_gcj02,longitude_gcj02,coordinate_source,location_verified_at,location_verified_by,active)
    VALUES ($1,$2,$3,$4,'测试地址',31.2304,121.4737,'poi',now(),$5,true)`, [storeId, businessNo, name, regionId, ownerId]);
  return storeId;
}

async function insertTemplate(ownerId) {
  const templateId = uuidv7();
  await pool.query("INSERT INTO questionnaire_templates (id,name,mode,created_by) VALUES ($1,'看板时区题库','secret',$2)", [templateId, ownerId]);
  return templateId;
}

async function insertVersion(templateId, versionNumber, ownerId) {
  const versionId = uuidv7();
  await pool.query("INSERT INTO questionnaire_versions (id,template_id,version_number,status,created_by) VALUES ($1,$2,$3,'draft',$4)", [versionId, templateId, versionNumber, ownerId]);
  return versionId;
}

async function insertQuestion(versionId, key, number, category, text) {
  const id = uuidv7();
  await pool.query("INSERT INTO questions (id,version_id,question_key,question_number,category,text,max_score,enabled,sort_order) VALUES ($1,$2,$3,$4,$5,$6,2,true,$4)", [id, versionId, key, number, category, text]);
  return { id, key, number, text, category };
}

async function insertSubmission({ storeId, versionId, ownerId, submittedAt }) {
  const campaignId = uuidv7();
  const assignmentId = uuidv7();
  const attemptId = uuidv7();
  const submissionId = uuidv7();
  const inspectorId = uuidv7();
  const suffix = submissionId.replaceAll("-", "").slice(-12);
  await pool.query("INSERT INTO users (id,username_display,username_normalized,display_name,phone_ciphertext,phone_lookup_hmac,phone_verified_at,password_hash,status) VALUES ($1,$2,$2,$2,'c',$2,now(),$3,'approved_active')", [inspectorId, `ins-${suffix}`, "x"]);
  await pool.query("INSERT INTO audit_campaigns (id,business_no,name,store_id,starts_at,due_at,questionnaire_deadline_at,status,created_by) VALUES ($1,$2,'看板任务',$3,$4,$5,$5,'completed',$6)", [campaignId, `C-${suffix}`, storeId, new Date("2026-07-01T00:00:00Z"), new Date("2026-08-31T00:00:00Z"), ownerId]);
  await pool.query("INSERT INTO audit_assignments (id,business_no,campaign_id,inspector_id,questionnaire_version_id,task_type,starts_at,due_at,questionnaire_deadline_at,budget_limit_cents,status,created_by) VALUES ($1,$2,$3,$4,$5,'secret',$6,$7,$7,0,'submitted',$8)", [assignmentId, `A-${suffix}`, campaignId, inspectorId, versionId, new Date("2026-07-01T00:00:00Z"), new Date("2026-08-31T00:00:00Z"), ownerId]);
  await pool.query("INSERT INTO survey_attempts (id,assignment_id,questionnaire_version_id,mode,status,submitted_at) VALUES ($1,$2,$3,'secret','submitted',$4)", [attemptId, assignmentId, versionId, submittedAt]);
  await pool.query(`INSERT INTO submission_versions (id,attempt_id,assignment_id,campaign_id,questionnaire_version_id,submitted_by,submitted_at,total_score,max_score,issue_count,answer_snapshot_json,dish_snapshot_json,other_snapshot_json,evidence_snapshot_json,receipt_snapshot_json,ocr_snapshot_json,integrity_hash)
    VALUES ($1,$2,$3,$4,$5,$6,$7,2,2,0,'[]','[]','{}','[]','[]','[]',$8)`, [submissionId, attemptId, assignmentId, campaignId, versionId, inspectorId, submittedAt, "a".repeat(64)]);
  return submissionId;
}

async function insertScore(submissionId, question, awarded) {
  await pool.query(`INSERT INTO submission_question_scores (id,submission_id,question_id,question_key,question_number,question_text,category,answer,awarded_score,max_score)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,2)`, [uuidv7(), submissionId, question.id, question.key, question.number, question.text, question.category, awarded > 0 ? "scored" : "unscored", awarded]);
}

describe.sequential("dashboard stats Asia/Shanghai timezone and question_key", () => {
  beforeEach(async () => {
    if (!pool) return;
    databaseLock = await pool.connect();
    await databaseLock.query("SELECT pg_advisory_lock(hashtext('junde-dashboard-stats-tests'))");
    await pool.query("TRUNCATE submission_question_scores, submission_versions, survey_attempts, question_answers, question_evidence_requirements, questions, questionnaire_versions, questionnaire_templates, export_jobs, audit_logs, checkin_exemptions, audit_checkins, assignment_dish_requirements, audit_assignments, audit_campaigns, brands, stores, regions, auth_sessions, password_reset_tokens, phone_verification_challenges, rate_limit_buckets, inspector_registrations, user_data_scopes, user_roles, role_permissions, permissions, roles, users RESTART IDENTITY CASCADE");
    await seedRbac(pool);
  });
  afterEach(async () => {
    if (!databaseLock) return;
    await databaseLock.query("SELECT pg_advisory_unlock(hashtext('junde-dashboard-stats-tests'))");
    databaseLock.release();
    databaseLock = null;
  });
  afterAll(async () => { await pool?.end(); });

  dbTest("from/to 按 Asia/Shanghai 自然日过滤，UTC 晚间提交归入北京时间次日", async () => {
    const ownerId = await createAdminUser("TimezoneAdmin");
    const app = buildApp({ config, pool, logger: false, providers });
    const headers = await loginAdmin(app, "TimezoneAdmin");
    const { districtId } = await seedShanghaiRegions();
    const storeId = await insertStore("S-TZ", "时区门店", districtId, ownerId);
    const versionId = await insertVersion(await insertTemplate(ownerId), 1, ownerId);
    // A：UTC 7/31 16:30 = 北京 8/1 00:30；B：UTC 8/1 15:59 = 北京 8/1 23:59
    await insertSubmission({ storeId, versionId, ownerId, submittedAt: new Date("2026-07-31T16:30:00Z") });
    await insertSubmission({ storeId, versionId, ownerId, submittedAt: new Date("2026-08-01T15:59:00Z") });

    const july = await app.inject({ method: "GET", url: "/api/admin/stats/dashboard?from=2026-07-01&to=2026-07-31", headers });
    expect(july.statusCode, july.body).toBe(200);
    expect(july.json().trend).toEqual([]);
    expect(july.json().stores).toEqual([]);

    const august = await app.inject({ method: "GET", url: "/api/admin/stats/dashboard?from=2026-08-01&to=2026-08-01", headers });
    expect(august.statusCode, august.body).toBe(200);
    expect(august.json().months).toEqual(["2026-08"]);
    expect(august.json().trend).toEqual([{ month: "2026-08", submissions: 2, score: 100 }]);
    expect(august.json().stores).toEqual([expect.objectContaining({ storeName: "时区门店", submissions: 2, cityName: "上海市" })]);
    await app.close();
  });

  dbTest("考核点按 question_key 跨版本聚合，同题号的不同题不串行", async () => {
    const ownerId = await createAdminUser("QuestionKeyAdmin");
    const app = buildApp({ config, pool, logger: false, providers });
    const headers = await loginAdmin(app, "QuestionKeyAdmin");
    const { districtId } = await seedShanghaiRegions();
    const storeId = await insertStore("S-QK", "考核点门店", districtId, ownerId);
    const templateId = await insertTemplate(ownerId);
    const version1 = await insertVersion(templateId, 1, ownerId);
    const version2 = await insertVersion(templateId, 2, ownerId);
    // v1：同题 q_shared 编号 1；v2：q_shared 被重排到编号 2，编号 1 是新题 q_new。
    const v1Shared = await insertQuestion(version1, "q_shared", 1, "environment", "环境是否整洁");
    const v1Old = await insertQuestion(version1, "q_old", 2, "service", "迎宾是否主动");
    const v2New = await insertQuestion(version2, "q_new", 1, "product", "菜品是否推荐");
    const v2Shared = await insertQuestion(version2, "q_shared", 2, "environment", "环境是否整洁");
    const first = await insertSubmission({ storeId, versionId: version1, ownerId, submittedAt: new Date("2026-07-15T10:00:00+08:00") });
    await insertScore(first, v1Shared, 2);
    await insertScore(first, v1Old, 2);
    const second = await insertSubmission({ storeId, versionId: version2, ownerId, submittedAt: new Date("2026-08-10T10:00:00+08:00") });
    await insertScore(second, v2New, 0);
    await insertScore(second, v2Shared, 2);

    const stats = await app.inject({ method: "GET", url: "/api/admin/stats/dashboard?from=2026-07-01&to=2026-08-31", headers });
    expect(stats.statusCode, stats.body).toBe(200);
    const rows = stats.json().questions;
    // 按 number/text/overallRate 断言聚合身份，不依赖展示 key 的取值形态。
    expect(rows.map((row) => [row.number, row.text, row.overallRate])).toEqual([
      [1, "菜品是否推荐", 0],
      [1, "环境是否整洁", 100],
      [2, "迎宾是否主动", 100],
    ]);
    const byText = new Map(rows.map((row) => [row.text, row]));
    // 同 key 跨版本合并为一行：编号取较小值，月度两月都在，未被编号 1 的新题覆盖
    expect(byText.get("环境是否整洁").number).toBe(1);
    expect(byText.get("环境是否整洁").monthly).toEqual([{ month: "2026-07", rate: 100 }, { month: "2026-08", rate: 100 }]);
    expect(byText.get("环境是否整洁").delta).toBe(0);
    // 编号 1 的新题独立成行，不与同题号的 q_shared 合并
    expect(byText.get("菜品是否推荐").monthly).toEqual([{ month: "2026-07", rate: null }, { month: "2026-08", rate: 0 }]);
    expect(byText.get("迎宾是否主动").monthly).toEqual([{ month: "2026-07", rate: 100 }, { month: "2026-08", rate: null }]);
    await app.close();
  });

  dbTest("直辖市门店直接挂在省级区域时 cityName 回退省名", async () => {
    const ownerId = await createAdminUser("MunicipalityAdmin");
    const app = buildApp({ config, pool, logger: false, providers });
    const headers = await loginAdmin(app, "MunicipalityAdmin");
    const { provinceId } = await seedShanghaiRegions();
    const storeId = await insertStore("S-MUN", "直辖市门店", provinceId, ownerId);
    const versionId = await insertVersion(await insertTemplate(ownerId), 1, ownerId);
    await insertSubmission({ storeId, versionId, ownerId, submittedAt: new Date("2026-07-15T10:00:00+08:00") });

    const stats = await app.inject({ method: "GET", url: "/api/admin/stats/dashboard?from=2026-07-01&to=2026-07-31", headers });
    expect(stats.statusCode, stats.body).toBe(200);
    expect(stats.json().stores).toEqual([expect.objectContaining({ storeName: "直辖市门店", cityName: "上海市" })]);
    await app.close();
  });

  dbTest("认证未配置时看板返回 503 AUTH_NOT_CONFIGURED 而不是 500", async () => {
    const app = buildApp({ config: { ...config, AUTH_TOKEN_HMAC_KEY: undefined }, pool, logger: false, providers });
    const response = await app.inject({ method: "GET", url: "/api/admin/stats/dashboard", headers: { authorization: "Bearer some-opaque-token" } });
    expect(response.statusCode, response.body).toBe(503);
    expect(response.json().error.code).toBe("AUTH_NOT_CONFIGURED");
    await app.close();
  });
});
