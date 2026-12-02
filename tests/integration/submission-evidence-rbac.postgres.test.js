import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { buildApp } from "../../apps/api/src/app.js";
import { createPasswordService } from "../../apps/api/src/auth/passwords.js";
import { uuidv7 } from "../../apps/api/src/ids.js";
import { seedRbac } from "../../db/seeds/rbac.mjs";
import { runArchiveRestoreJobs } from "../../apps/worker/src/archive-restores.js";

import { assertIntegrationTestDatabase } from "../helpers/test-database-guard.mjs";

// 集成测试会清空业务表：误指向开发库时立即失败而不是清空数据。
assertIntegrationTestDatabase();

// 提交详情附件可见性（evidence:read）与归档恢复：
// - 仅 submission:read 的角色可看详情，但所有预览链接必须为 null（不生成预签名）；
// - 补 evidence:read 后正常签发；
// - restore 并发不因 UNIQUE 冲突裸 500，闪光点照片也可恢复，详情回显恢复状态。

const connectionString = process.env.DATABASE_URL;
const test = connectionString ? it.sequential : it.skip;
const pool = connectionString ? new pg.Pool({ connectionString, max: 10 }) : null;
let databaseLock = null;
const config = {
  NODE_ENV: "test", API_REQUEST_TIMEOUT_MS: 12000, AUTH_HASH_MAX_CONCURRENCY: 2, AUTH_HASH_MAX_QUEUE: 8,
  AUTH_TOKEN_HMAC_KEY: "auth-test-key-auth-test-key-auth-test-key", PHONE_ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 7).toString("base64"),
};

let phoneSequence = 0;
async function insertUser(username, displayName) {
  const userId = uuidv7();
  const { encrypt, hmac: phoneHmac, normalizePhone } = await import("../../apps/api/src/auth/crypto.js");
  const phoneKey = Buffer.from(config.PHONE_ENCRYPTION_KEY_BASE64, "base64");
  phoneSequence += 1;
  const normalizedPhone = normalizePhone(`137001${String(phoneSequence).padStart(5, "0")}`);
  await pool.query("INSERT INTO users (id,username_display,username_normalized,display_name,phone_ciphertext,phone_lookup_hmac,phone_verified_at,password_hash,status) VALUES ($1,$2,$3,$4,$5,$6,now(),$7,'approved_active')",
    [userId, username, username.toLowerCase(), displayName, encrypt(phoneKey, normalizedPhone), phoneHmac(config.AUTH_TOKEN_HMAC_KEY, normalizedPhone), await createPasswordService().hash("a-secure-password")]);
  return userId;
}

async function grantRole(userId, roleCode) {
  const role = await pool.query("SELECT id FROM roles WHERE code=$1", [roleCode]);
  await pool.query("INSERT INTO user_roles (id,user_id,role_id) VALUES ($1,$2,$3)", [uuidv7(), userId, role.rows[0].id]);
}

async function grantAllScope(userId) {
  await pool.query("INSERT INTO user_data_scopes (id,user_id,scope_type) VALUES ($1,$2,'all')", [uuidv7(), userId]);
}

const createFakeCos = () => {
  const previewCalls = [];
  const restoreRequests = [];
  return {
    previewCalls, restoreRequests, exportConfigured: true,
    createPreviewUrl: async (key) => {
      previewCalls.push(key);
      return { url: `https://preview.example.test/${encodeURIComponent(key)}?sig=1`, expiresAt: new Date(Date.now() + 60_000).toISOString() };
    },
    requestArchiveRestore: async ({ key, storageVersionId }) => { restoreRequests.push({ key, storageVersionId }); },
    archiveRestoreStatus: async () => ({ status: "ready", expiresAt: new Date(Date.now() + 3_600_000).toISOString() }),
    createExportDownloadUrl: async () => ({ url: "https://private.example.test/export", expiresAt: new Date(Date.now() + 60_000).toISOString() }),
  };
};

async function createWorld() {
  const superAdminId = await insertUser("rbacsuper", "恢复超管");
  await grantRole(superAdminId, "super_admin");
  await grantAllScope(superAdminId);
  const restrictedId = await insertUser("rbacviewer", "仅提交查看");
  // reviewer 属管理员类角色（可登录后台），种子里未授予任何权限；只挂 submission:read 便于验证 evidence:read 缺失路径
  const viewerRole = await pool.query("SELECT id FROM roles WHERE code='reviewer'");
  const viewerRoleId = viewerRole.rows[0].id;
  await pool.query("INSERT INTO role_permissions (role_id,permission_id) SELECT $1,id FROM permissions WHERE code='submission:read'", [viewerRoleId]);
  await pool.query("INSERT INTO user_roles (id,user_id,role_id) VALUES ($1,$2,$3)", [uuidv7(), restrictedId, viewerRoleId]);
  await grantAllScope(restrictedId);
  const inspectorId = await insertUser("rbacinspector", "恢复探员");

  const provinceId = uuidv7(); const cityId = uuidv7(); const regionId = uuidv7(); const storeId = uuidv7();
  await pool.query("INSERT INTO regions (id,name,code,level) VALUES ($1,'上海市','310000',1)", [provinceId]);
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,'市辖区','310100',$2,2)", [cityId, provinceId]);
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,'证据恢复区','310104',$2,3)", [regionId, cityId]);
  await pool.query("INSERT INTO stores (id,business_no,name,region_id,address,latitude_gcj02,longitude_gcj02,coordinate_source,location_verified_at,location_verified_by) VALUES ($1,'S-RBAC','证据恢复店',$2,'测试地址',31.2304,121.4737,'poi',now(),$3)", [storeId, regionId, superAdminId]);

  const templateId = uuidv7(); const versionId = uuidv7();
  await pool.query("INSERT INTO questionnaire_templates (id,name,mode,created_by) VALUES ($1,'证据恢复问卷','secret',$2)", [templateId, superAdminId]);
  await pool.query("INSERT INTO questionnaire_versions (id,template_id,version_number,status,created_by) VALUES ($1,$2,1,'draft',$3)", [versionId, templateId, superAdminId]);
  const questionId = uuidv7();
  await pool.query("INSERT INTO questions (id,version_id,question_key,question_number,category,text,max_score,sort_order) VALUES ($1,$2,'evidence-q',1,'service','证据题',5,1)", [questionId, versionId]);

  const app = buildApp({ config, pool, storage: createFakeCos(), logger: false, providers: { verifyCaptcha: async () => true, sendSms: async () => ({ messageId: "test" }) } });
  const login = async (username) => {
    const response = await app.inject({ method: "POST", url: "/api/admin/auth/login", payload: { username, password: "a-secure-password" } });
    expect(response.statusCode, response.body).toBe(200);
    return { cookie: response.headers["set-cookie"], "x-csrf-token": response.json().csrfToken };
  };
  const superHeaders = { ...(await login("rbacsuper")), "idempotency-key": uuidv7() };
  const restrictedHeaders = { ...(await login("rbacviewer")), "idempotency-key": uuidv7() };
  const submission = await insertSubmission({ storeId, versionId, questionId, submittedBy: inspectorId });
  return { app, pool, superHeaders, restrictedHeaders, viewerRoleId, submission, storeId, versionId };
}

async function insertSubmission({ storeId, versionId, questionId, submittedBy }) {
  const campaignId = uuidv7(); const assignmentId = uuidv7(); const attemptId = uuidv7(); const submissionId = uuidv7();
  const evidenceId = uuidv7(); const receiptId = uuidv7(); const highlightId = uuidv7(); const photoId = uuidv7();
  const startsAt = new Date(Date.now() - 3_600_000); const dueAt = new Date(Date.now() + 3_600_000);
  await pool.query("INSERT INTO audit_campaigns (id,business_no,name,store_id,starts_at,due_at,questionnaire_deadline_at,status,created_by) VALUES ($1,'C-RBAC','证据任务',$2,$3,$4,$4,'draft',$5)", [campaignId, storeId, startsAt, dueAt, submittedBy]);
  await pool.query("INSERT INTO audit_assignments (id,business_no,campaign_id,inspector_id,questionnaire_version_id,task_type,starts_at,due_at,questionnaire_deadline_at,budget_limit_cents,status,created_by) VALUES ($1,'A-RBAC',$2,$3,$4,'secret',$5,$6,$6,0,'draft',$3)", [assignmentId, campaignId, submittedBy, versionId, startsAt, dueAt]);
  await pool.query("INSERT INTO survey_attempts (id,assignment_id,questionnaire_version_id,mode,status) VALUES ($1,$2,$3,'secret','draft')", [attemptId, assignmentId, versionId]);
  await pool.query(`INSERT INTO submission_versions (id,attempt_id,assignment_id,campaign_id,questionnaire_version_id,submitted_by,submitted_at,total_score,max_score,issue_count,answer_snapshot_json,dish_snapshot_json,other_snapshot_json,evidence_snapshot_json,receipt_snapshot_json,ocr_snapshot_json,integrity_hash)
    VALUES ($1,$2,$3,$4,$5,$6,now(),5,5,0,$7,'[]',$8,$9,$10,'[]',$11)`,
  [submissionId, attemptId, assignmentId, campaignId, versionId, submittedBy,
    JSON.stringify([{ question_id: questionId, answer: "scored", awarded_score: 5, issue_remark: "" }]),
    JSON.stringify({ highlight: "现场亮点", suggestion: "保持", highlights: [{ id: highlightId, sort_order: 1, text: "闪光点", photos: [{ id: photoId, storage_key: "attempts/highlight/photo-1.jpg", status: "ready" }] }] }),
    JSON.stringify([{ id: evidenceId, question_id: questionId, type: "image", storage_key: "attempts/evidence/photo-1.jpg", storage_version_id: "v1" }]),
    JSON.stringify([{ id: receiptId, display_order: 1, storage_key: "attempts/receipt/photo-1.jpg" }]),
    "d".repeat(64)]);
  return { submissionId, evidenceId, receiptId, highlightId, photoId };
}

describe.sequential("submission evidence RBAC and archive restore", () => {
  beforeEach(async () => {
    if (!pool) return;
    databaseLock = await pool.connect();
    await databaseLock.query("SELECT pg_advisory_lock(hashtext('junde-submission-evidence-rbac-tests'))");
    await pool.query("TRUNCATE archive_restore_jobs,export_jobs,audit_logs,submission_question_scores,submission_versions,survey_attempts,object_reconciliation_runs,retention_runs,legal_holds,object_cleanup_jobs,question_answer_edit_session_removals,question_evidence_attachments,question_answer_edit_sessions,question_answers,checkin_exemptions,audit_checkins,assignment_dish_requirements,audit_assignments,audit_campaigns,question_evidence_requirements,questions,questionnaire_versions,questionnaire_templates,question_categories,brands,stores,regions,auth_sessions,password_reset_tokens,phone_verification_challenges,rate_limit_buckets,inspector_registrations,user_roles,role_permissions,user_data_scopes,roles,permissions,users RESTART IDENTITY CASCADE");
    await seedRbac(pool);
    await pool.query("INSERT INTO question_categories (id,code,name,sort_order) VALUES ($1,'environment','环境卫生',1),($2,'service','为客服务',2),($3,'product','产品品质',3)", [uuidv7(), uuidv7(), uuidv7()]);
  });
  afterEach(async () => {
    if (!databaseLock) return;
    await databaseLock.query("SELECT pg_advisory_unlock(hashtext('junde-submission-evidence-rbac-tests'))");
    databaseLock.release();
    databaseLock = null;
  });
  afterAll(async () => { await pool?.end(); });

  test("无 evidence:read 角色详情 200 但所有预览链接为 null，授权后正常签发", async () => {
    const { app, superHeaders, restrictedHeaders, viewerRoleId, submission } = await createWorld();
    const cos = app.jundeCos;
    const url = `/api/admin/submissions/${submission.submissionId}`;

    const denied = await app.inject({ method: "GET", url, headers: { cookie: restrictedHeaders.cookie } });
    expect(denied.statusCode, denied.body).toBe(200);
    const deniedBody = denied.json();
    expect(deniedBody.questions[0].attachments[0].previewUrl).toBeNull();
    expect(deniedBody.receiptComparison.receipts[0]).toMatchObject({ previewUrl: null, thumbnailUrl: null });
    expect(deniedBody.highlights[0].photos[0].previewUrl).toBeNull();
    expect(deniedBody.questions[0].previewUrls).toEqual([]);
    expect(cos.previewCalls).toHaveLength(0);

    await pool.query("INSERT INTO role_permissions (role_id,permission_id) SELECT $1,id FROM permissions WHERE code='evidence:read' ON CONFLICT DO NOTHING", [viewerRoleId]);
    const allowed = await app.inject({ method: "GET", url, headers: { cookie: restrictedHeaders.cookie } });
    expect(allowed.statusCode, allowed.body).toBe(200);
    const allowedBody = allowed.json();
    expect(allowedBody.questions[0].attachments[0].previewUrl).toMatch(/^https:\/\/preview\.example\.test\//);
    expect(allowedBody.receiptComparison.receipts[0].previewUrl).toMatch(/^https:\/\/preview\.example\.test\//);
    expect(allowedBody.highlights[0].photos[0].previewUrl).toMatch(/^https:\/\/preview\.example\.test\//);
    expect(cos.previewCalls.length).toBeGreaterThanOrEqual(3);

    // 全范围管理员（super_admin）行为不变
    const unchanged = await app.inject({ method: "GET", url, headers: { cookie: superHeaders.cookie } });
    expect(unchanged.statusCode, unchanged.body).toBe(200);
    expect(unchanged.json().questions[0].attachments[0].previewUrl).toMatch(/^https:\/\/preview\.example\.test\//);
    await app.close();
  });

  test("restore 并发两次不裸 500、闪光点照片可恢复、详情回显 evidence 恢复状态", async () => {
    const { app, superHeaders, submission } = await createWorld();
    const cos = app.jundeCos;
    const restore = (attachmentId) => app.inject({
      method: "POST",
      url: `/api/admin/submissions/${submission.submissionId}/attachments/${attachmentId}/restore`,
      headers: { ...superHeaders, "idempotency-key": uuidv7() },
    });

    const concurrent = await Promise.all([restore(submission.evidenceId), restore(submission.evidenceId)]);
    for (const response of concurrent) expect([200, 202]).toContain(response.statusCode);
    const rows = await pool.query("SELECT status FROM archive_restore_jobs WHERE submission_id=$1 AND attachment_id=$2", [submission.submissionId, submission.evidenceId]);
    expect(rows.rows).toHaveLength(1);

    // 恢复中：详情回显 restoring 且不签发展示链接
    const restoring = await app.inject({ method: "GET", url: `/api/admin/submissions/${submission.submissionId}`, headers: { cookie: superHeaders.cookie } });
    expect(restoring.statusCode, restoring.body).toBe(200);
    expect(restoring.json().questions[0].attachments[0]).toMatchObject({ id: submission.evidenceId, previewUrl: null, previewStatus: "restoring" });

    expect(await runArchiveRestoreJobs({ pool, cos })).toMatchObject({ claimed: 1, ready: 1 });
    const ready = await app.inject({ method: "GET", url: `/api/admin/submissions/${submission.submissionId}`, headers: { cookie: superHeaders.cookie } });
    expect(ready.statusCode, ready.body).toBe(200);
    expect(ready.json().questions[0].attachments[0].previewUrl).toMatch(/^https:\/\/preview\.example\.test\//);
    expect(ready.json().questions[0].attachments[0].previewStatus).toBe("ready");

    // 闪光点照片恢复：目标可定位、202，恢复后详情可预签名
    const photoRestore = await restore(submission.photoId);
    expect(photoRestore.statusCode, photoRestore.body).toBe(202);
    const photoRestoring = await app.inject({ method: "GET", url: `/api/admin/submissions/${submission.submissionId}`, headers: { cookie: superHeaders.cookie } });
    expect(photoRestoring.statusCode, photoRestoring.body).toBe(200);
    expect(photoRestoring.json().highlights[0].photos[0]).toMatchObject({ id: submission.photoId, previewUrl: null, previewStatus: "restoring" });
    expect(await runArchiveRestoreJobs({ pool, cos })).toMatchObject({ claimed: 1, ready: 1 });
    const photoReady = await app.inject({ method: "GET", url: `/api/admin/submissions/${submission.submissionId}`, headers: { cookie: superHeaders.cookie } });
    expect(photoReady.json().highlights[0].photos[0].previewUrl).toMatch(/^https:\/\/preview\.example\.test\//);
    await app.close();
  });
});
