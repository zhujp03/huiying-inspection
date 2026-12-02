import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { buildApp } from "../../apps/api/src/app.js";
import { createPasswordService } from "../../apps/api/src/auth/passwords.js";
import { uuidv7 } from "../../apps/api/src/ids.js";
import { seedRbac } from "../../db/seeds/rbac.mjs";

import { assertIntegrationTestDatabase } from "../helpers/test-database-guard.mjs";

// 集成测试会清空业务表：误指向开发库时立即失败而不是清空数据。
assertIntegrationTestDatabase();

// 审计日志范围隔离：受限管理员只能看到能关联到自身范围内门店/任务的记录；
// 操作人快照为空时搜索回退 users 表；新增动作有中文标签。

const connectionString = process.env.DATABASE_URL;
const test = connectionString ? it.sequential : it.skip;
const pool = connectionString ? new pg.Pool({ connectionString, max: 10 }) : null;
let databaseLock = null;
const config = {
  NODE_ENV: "test", API_REQUEST_TIMEOUT_MS: 12000, AUTH_HASH_MAX_CONCURRENCY: 2, AUTH_HASH_MAX_QUEUE: 8,
  AUTH_TOKEN_HMAC_KEY: "auth-test-key-auth-test-key-auth-test-key", PHONE_ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 7).toString("base64"),
};

let phoneSequence = 0;
async function insertUser(username, displayName, roleCode) {
  const userId = uuidv7();
  const { encrypt, hmac: phoneHmac, normalizePhone } = await import("../../apps/api/src/auth/crypto.js");
  const phoneKey = Buffer.from(config.PHONE_ENCRYPTION_KEY_BASE64, "base64");
  phoneSequence += 1;
  const normalizedPhone = normalizePhone(`136002${String(phoneSequence).padStart(5, "0")}`);
  await pool.query("INSERT INTO users (id,username_display,username_normalized,display_name,phone_ciphertext,phone_lookup_hmac,phone_verified_at,password_hash,status) VALUES ($1,$2,$3,$4,$5,$6,now(),$7,'approved_active')",
    [userId, username, username.toLowerCase(), displayName, encrypt(phoneKey, normalizedPhone), phoneHmac(config.AUTH_TOKEN_HMAC_KEY, normalizedPhone), await createPasswordService().hash("a-secure-password")]);
  if (roleCode) {
    const role = await pool.query("SELECT id FROM roles WHERE code=$1", [roleCode]);
    await pool.query("INSERT INTO user_roles (id,user_id,role_id) VALUES ($1,$2,$3)", [uuidv7(), userId, role.rows[0].id]);
  }
  return userId;
}

async function insertRegionChain(provinceCode, cityCode, districtCode, names) {
  const provinceId = uuidv7(); const cityId = uuidv7(); const districtId = uuidv7();
  await pool.query("INSERT INTO regions (id,name,code,level) VALUES ($1,$2,$3,1)", [provinceId, names.province, provinceCode]);
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,$2,$3,$4,2)", [cityId, names.city, cityCode, provinceId]);
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,$2,$3,$4,3)", [districtId, names.district, districtCode, cityId]);
  return { provinceId, cityId, districtId };
}

async function insertStore(storeId, businessNo, name, regionId, createdBy) {
  await pool.query("INSERT INTO stores (id,business_no,name,region_id,address,latitude_gcj02,longitude_gcj02,coordinate_source,location_verified_at,location_verified_by) VALUES ($1,$2,$3,$4,'测试地址',31.2304,121.4737,'poi',now(),$5)", [storeId, businessNo, name, regionId, createdBy]);
}

async function insertSubmission({ storeId, versionId, questionId, submittedBy, index }) {
  const campaignId = uuidv7(); const assignmentId = uuidv7(); const attemptId = uuidv7(); const submissionId = uuidv7();
  const startsAt = new Date(Date.now() - 3_600_000); const dueAt = new Date(Date.now() + 3_600_000);
  await pool.query("INSERT INTO audit_campaigns (id,business_no,name,store_id,starts_at,due_at,questionnaire_deadline_at,status,created_by) VALUES ($1,$2,'审计任务',$3,$4,$5,$5,'draft',$6)", [campaignId, `C-AUD-${index}`, storeId, startsAt, dueAt, submittedBy]);
  await pool.query("INSERT INTO audit_assignments (id,business_no,campaign_id,inspector_id,questionnaire_version_id,task_type,starts_at,due_at,questionnaire_deadline_at,budget_limit_cents,status,created_by) VALUES ($1,$2,$3,$4,$5,'secret',$6,$7,$7,0,'draft',$4)", [assignmentId, `A-AUD-${index}`, campaignId, submittedBy, versionId, startsAt, dueAt]);
  await pool.query("INSERT INTO survey_attempts (id,assignment_id,questionnaire_version_id,mode,status) VALUES ($1,$2,$3,'secret','draft')", [attemptId, assignmentId, versionId]);
  await pool.query(`INSERT INTO submission_versions (id,attempt_id,assignment_id,campaign_id,questionnaire_version_id,submitted_by,submitted_at,total_score,max_score,issue_count,answer_snapshot_json,dish_snapshot_json,other_snapshot_json,evidence_snapshot_json,receipt_snapshot_json,ocr_snapshot_json,integrity_hash)
    VALUES ($1,$2,$3,$4,$5,$6,now(),5,5,0,'[]','[]','{}','[]','[]','[]',$7)`, [submissionId, attemptId, assignmentId, campaignId, versionId, submittedBy, "e".repeat(64)]);
  return submissionId;
}

async function insertAudit({ action, subjectType, subjectId, actorId = null, actorName = null, actorUsername = null, data = {} }) {
  const id = uuidv7();
  await pool.query("INSERT INTO audit_logs (id,actor_id,actor_name,actor_username,action,subject_type,subject_id,data_json) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [id, actorId, actorName, actorUsername, action, subjectType, subjectId, JSON.stringify(data)]);
  return id;
}

async function createWorld() {
  const superAdminId = await insertUser("auditsuper", "审计超管", "super_admin");
  await pool.query("INSERT INTO user_data_scopes (id,user_id,scope_type) VALUES ($1,$2,'all')", [uuidv7(), superAdminId]);
  const auditorId = await insertUser("auditscoped", "受限审计员", "auditor");
  const inspectorId = await insertUser("scopeinspector", "范围探员");

  const regionA = await insertRegionChain("320000", "320100", "320104", { province: "范围省", city: "范围市", district: "范围区" });
  const regionB = await insertRegionChain("330000", "330100", "330104", { province: "外省", city: "外市", district: "外区" });
  const storeA = uuidv7(); const storeB = uuidv7();
  await insertStore(storeA, "S-AUD-A", "范围内门店", regionA.districtId, superAdminId);
  await insertStore(storeB, "S-AUD-B", "范围外门店", regionB.districtId, superAdminId);
  await pool.query("INSERT INTO user_data_scopes (id,user_id,scope_type,store_id) VALUES ($1,$2,'store',$3)", [uuidv7(), auditorId, storeA]);

  const templateId = uuidv7(); const versionId = uuidv7(); const questionId = uuidv7();
  await pool.query("INSERT INTO questionnaire_templates (id,name,mode,created_by) VALUES ($1,'审计问卷','secret',$2)", [templateId, superAdminId]);
  await pool.query("INSERT INTO questionnaire_versions (id,template_id,version_number,status,created_by) VALUES ($1,$2,1,'draft',$3)", [versionId, templateId, superAdminId]);
  await pool.query("INSERT INTO questions (id,version_id,question_key,question_number,category,text,max_score,sort_order) VALUES ($1,$2,'audit-q',1,'service','审计题',5,1)", [questionId, versionId]);

  const submissionA = await insertSubmission({ storeId: storeA, versionId, questionId, submittedBy: inspectorId, index: 1 });
  const submissionB = await insertSubmission({ storeId: storeB, versionId, questionId, submittedBy: inspectorId, index: 2 });

  const app = buildApp({ config, pool, logger: false, providers: { verifyCaptcha: async () => true, sendSms: async () => ({ messageId: "test" }) } });
  const login = async (username) => {
    const response = await app.inject({ method: "POST", url: "/api/admin/auth/login", payload: { username, password: "a-secure-password" } });
    expect(response.statusCode, response.body).toBe(200);
    return { cookie: response.headers["set-cookie"] };
  };
  return { app, superCookie: (await login("auditsuper")).cookie, auditorCookie: (await login("auditscoped")).cookie, submissionA, submissionB, storeA, storeB, inspectorId };
}

describe.sequential("audit logs scope", () => {
  beforeEach(async () => {
    if (!pool) return;
    databaseLock = await pool.connect();
    await databaseLock.query("SELECT pg_advisory_lock(hashtext('junde-audit-logs-scope-tests'))");
    await pool.query("TRUNCATE archive_restore_jobs,export_jobs,audit_logs,submission_question_scores,submission_versions,survey_attempts,object_reconciliation_runs,retention_runs,legal_holds,object_cleanup_jobs,question_answer_edit_session_removals,question_evidence_attachments,question_answer_edit_sessions,question_answers,checkin_exemptions,audit_checkins,assignment_dish_requirements,audit_assignments,audit_campaigns,question_evidence_requirements,questions,questionnaire_versions,questionnaire_templates,question_categories,brands,stores,regions,auth_sessions,password_reset_tokens,phone_verification_challenges,rate_limit_buckets,inspector_registrations,user_roles,role_permissions,user_data_scopes,roles,permissions,users RESTART IDENTITY CASCADE");
    await seedRbac(pool);
    await pool.query("INSERT INTO question_categories (id,code,name,sort_order) VALUES ($1,'environment','环境卫生',1),($2,'service','为客服务',2),($3,'product','产品品质',3)", [uuidv7(), uuidv7(), uuidv7()]);
  });
  afterEach(async () => {
    if (!databaseLock) return;
    await databaseLock.query("SELECT pg_advisory_unlock(hashtext('junde-audit-logs-scope-tests'))");
    databaseLock.release();
    databaseLock = null;
  });
  afterAll(async () => { await pool?.end(); });

  test("受限管理员只见范围内记录，操作人快照为空时按 username_display 回退搜索，六个动作均有中文标签", async () => {
    const { app, superCookie, auditorCookie, submissionA, submissionB, storeA, inspectorId } = await createWorld();
    // 快照为空的范围内记录：搜索必须回退到 users 表（显示名/用户名）
    const inScopeLog = await insertAudit({ action: "questionnaire_submitted", subjectType: "submission", subjectId: submissionA, actorId: inspectorId, data: { marker: "in_scope" } });
    const outScopeLog = await insertAudit({ action: "questionnaire_submitted", subjectType: "submission", subjectId: submissionB, actorId: inspectorId, data: { marker: "out_scope" } });
    const unlinkedLog = await insertAudit({ action: "user_updated", subjectType: "user", subjectId: inspectorId, actorId: inspectorId, data: { marker: "unlinked" } });
    const storeLog = await insertAudit({ action: "store_updated", subjectType: "store", subjectId: storeA, data: { marker: "store_in_scope" } });
    const labels = {
      attempt_recovered: "问卷已恢复重答",
      highlight_photo_uploaded: "上传闪光点照片",
      highlight_photo_removed: "删除闪光点照片",
      registration_approved: "批准注册申请",
      registration_rejected: "不批准注册申请",
      registration_reopened: "重新打开注册申请",
    };
    const actionLogIds = {};
    for (const action of Object.keys(labels)) {
      actionLogIds[action] = await insertAudit({ action, subjectType: "submission", subjectId: submissionA, data: { marker: action } });
    }

    const restricted = await app.inject({ method: "GET", url: "/api/admin/audit-logs?limit=50", headers: { cookie: auditorCookie } });
    expect(restricted.statusCode, restricted.body).toBe(200);
    const restrictedIds = restricted.json().items.map((item) => item.id);
    expect(restrictedIds).toContain(inScopeLog);
    expect(restrictedIds).toContain(storeLog);
    for (const id of Object.values(actionLogIds)) expect(restrictedIds).toContain(id);
    expect(restrictedIds).not.toContain(outScopeLog);
    expect(restrictedIds).not.toContain(unlinkedLog);

    // 搜索回退：audit_logs.actor_name/actor_username 为空，按 users.username_display 命中
    const searched = await app.inject({ method: "GET", url: "/api/admin/audit-logs?limit=50&actor=scopeinspector", headers: { cookie: auditorCookie } });
    expect(searched.statusCode, searched.body).toBe(200);
    expect(searched.json().items.map((item) => item.id)).toContain(inScopeLog);
    expect(searched.json().items.map((item) => item.id)).not.toContain(outScopeLog);

    // 全范围用户可以照旧看到范围外与无法关联的记录
    const full = await app.inject({ method: "GET", url: "/api/admin/audit-logs?limit=50", headers: { cookie: superCookie } });
    expect(full.statusCode, full.body).toBe(200);
    const fullIds = full.json().items.map((item) => item.id);
    expect(fullIds).toContain(outScopeLog);
    expect(fullIds).toContain(unlinkedLog);

    // 六个动作的中文标签
    const byMarker = new Map(restricted.json().items.filter((item) => item.details?.marker).map((item) => [item.details.marker, item.actionLabel]));
    for (const [action, label] of Object.entries(labels)) expect(byMarker.get(action)).toBe(label);
    await app.close();
  });
});
