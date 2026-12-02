import { createHash } from "node:crypto";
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

// T7b 回归：预览签名必须把附件行的声明类型与对象版本传给 createPreviewUrl，
// 否则 T7 的白名单响应头与版本绑定对任何调用方都不生效。用记录参数的 storage 替身
// 覆盖草稿、编辑会话（创建/恢复）、小票、闪光点照片与提交详情共 9 类调用。

const connectionString = process.env.DATABASE_URL;
const test = connectionString ? it.sequential : it.skip;
const pool = connectionString ? new pg.Pool({ connectionString, max: 10 }) : null;
let databaseLock = null;
const config = {
  NODE_ENV: "test", API_REQUEST_TIMEOUT_MS: 12000, AUTH_HASH_MAX_CONCURRENCY: 2, AUTH_HASH_MAX_QUEUE: 8,
  AUTH_TOKEN_HMAC_KEY: "auth-test-key-auth-test-key-auth-test-key", PHONE_ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 7).toString("base64"),
};
const providers = { verifyCaptcha: async () => true, sendSms: async () => ({ messageId: "test-message" }) };
const sha = (value) => createHash("sha256").update(String(value)).digest("hex");

function recordingStorage() {
  const previewCalls = [];
  return {
    previewCalls, exportConfigured: true,
    newObjectSuffix: () => "test-object",
    createPostTarget: ({ key }) => ({ method: "POST", url: "https://private.example.test", fileFieldName: "file", formData: { key }, expiresAt: new Date(Date.now() + 60_000).toISOString() }),
    verifyObject: async ({ key, expectedSizeBytes }) => ({ sizeBytes: expectedSizeBytes, mimeType: "image/jpeg", sha256: sha(key), storageVersionId: "verify-version", durationSeconds: null }),
    createPreviewUrl: async (key, options) => {
      previewCalls.push({ key, options });
      return { url: `https://preview.example.test/${encodeURIComponent(key)}?sig=1`, expiresAt: new Date(Date.now() + 60_000).toISOString() };
    },
  };
}

async function insertUser(username, displayName, roleCode, phoneSuffix) {
  const userId = uuidv7();
  const encryptionKey = Buffer.from(config.PHONE_ENCRYPTION_KEY_BASE64, "base64");
  const normalizedPhone = normalizePhone(`1380000${phoneSuffix}`);
  await pool.query("INSERT INTO users (id,username_display,username_normalized,display_name,phone_ciphertext,phone_lookup_hmac,phone_verified_at,password_hash,status) VALUES ($1,$2,$3,$4,$5,$6,now(),$7,'approved_active')",
    [userId, username, username, displayName, encrypt(encryptionKey, normalizedPhone), hmac(config.AUTH_TOKEN_HMAC_KEY, normalizedPhone), await createPasswordService().hash("A-secure-pass")]);
  if (roleCode) {
    const role = await pool.query("SELECT id FROM roles WHERE code=$1", [roleCode]);
    await pool.query("INSERT INTO user_roles (id,user_id,role_id) VALUES ($1,$2,$3)", [uuidv7(), userId, role.rows[0].id]);
  }
  return userId;
}

async function seedWorld() {
  const adminId = await insertUser("pvadmin", "预览超管", "super_admin", "1000");
  const inspectorId = await insertUser("pvinspector", "预览探员", "inspector", "2000");
  await pool.query("INSERT INTO user_data_scopes (id,user_id,scope_type) VALUES ($1,$2,'all')", [uuidv7(), adminId]);
  const provinceId = uuidv7(); const cityId = uuidv7(); const regionId = uuidv7(); const storeId = uuidv7();
  await pool.query("INSERT INTO regions (id,name,code,level) VALUES ($1,'上海市','310000',1)", [provinceId]);
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,'市辖区','310100',$2,2)", [cityId, provinceId]);
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,'预览区','310106',$2,3)", [regionId, cityId]);
  await pool.query("INSERT INTO stores (id,business_no,name,region_id,address,latitude_gcj02,longitude_gcj02,coordinate_source,location_verified_at,location_verified_by) VALUES ($1,'S-PV','预览门店',$2,'地址',31.2304,121.4737,'poi',now(),$3)", [storeId, regionId, adminId]);
  const templateId = uuidv7(); const versionId = uuidv7(); const questionImage = uuidv7(); const questionAudio = uuidv7();
  await pool.query("INSERT INTO questionnaire_templates (id,name,mode,created_by) VALUES ($1,'预览上下文问卷','secret',$2)", [templateId, adminId]);
  await pool.query("INSERT INTO questionnaire_versions (id,template_id,version_number,status,created_by,published_by,published_at) VALUES ($1,$2,1,'published',$3,$3,now())", [versionId, templateId, adminId]);
  await pool.query(`INSERT INTO questions (id,version_id,question_key,question_number,category,text,max_score,enabled,sort_order) VALUES
    ($1,$2,'q1',1,'environment','证据图片题',5,true,1),($3,$2,'q2',2,'service','证据音频题',5,true,2)`, [questionImage, versionId, questionAudio]);
  const campaignId = uuidv7(); const assignmentId = uuidv7(); const attemptId = uuidv7();
  const startsAt = new Date(Date.now() - 60_000); const dueAt = new Date(Date.now() + 3_600_000);
  await pool.query("INSERT INTO audit_campaigns (id,business_no,name,store_id,starts_at,due_at,questionnaire_deadline_at,status,created_by) VALUES ($1,'C-PV','预览任务',$2,$3,$4,$5,'in_progress',$6)", [campaignId, storeId, startsAt, dueAt, new Date(Date.now() + 7_200_000), adminId]);
  await pool.query("INSERT INTO audit_assignments (id,business_no,campaign_id,inspector_id,questionnaire_version_id,task_type,starts_at,due_at,budget_limit_cents,status,created_by,started_at) VALUES ($1,'A-PV',$2,$3,$4,'secret',$5,$6,0,'in_progress',$7,now())", [assignmentId, campaignId, inspectorId, versionId, startsAt, dueAt, adminId]);
  await pool.query("INSERT INTO survey_attempts (id,assignment_id,questionnaire_version_id,mode,status) VALUES ($1,$2,$3,'secret','draft')", [attemptId, assignmentId, versionId]);
  return { adminId, inspectorId, storeId, versionId, questionImage, questionAudio, campaignId, assignmentId, attemptId };
}

const receiptMeta = (clientFileId) => ({ clientFileId, fileName: "photo.jpg", mimeType: "image/jpeg", sizeBytes: 2048 });

describe.sequential("preview URL context (T7b)", () => {
  beforeEach(async () => {
    if (!pool) return;
    databaseLock = await pool.connect();
    await databaseLock.query("SELECT pg_advisory_lock(hashtext('junde-preview-url-context-tests'))");
    await pool.query(`TRUNCATE export_jobs,archive_restore_jobs,audit_logs,submission_question_scores,submission_versions,survey_attempts,object_reconciliation_runs,retention_runs,legal_holds,object_cleanup_jobs,question_answer_edit_session_removals,question_evidence_attachments,question_answer_edit_sessions,question_answers,other_record_highlight_photos,other_record_highlights,other_records,receipt_ocr_candidates,receipt_ocr_jobs,receipt_ocr_job_attachments,receipt_attachments,dish_records,checkin_exemptions,audit_checkins,assignment_dish_requirements,audit_assignments,audit_campaigns,question_evidence_requirements,questions,questionnaire_versions,questionnaire_templates,question_categories,brands,stores,regions,auth_sessions,password_reset_tokens,phone_verification_challenges,rate_limit_buckets,inspector_registrations,user_roles,role_permissions,user_data_scopes,roles,permissions,users RESTART IDENTITY CASCADE`);
    await seedRbac(pool);
    // 共享库卫生：本文件 TRUNCATE 了 question_categories，必须回种三分类。
    await pool.query("INSERT INTO question_categories (id,code,name,sort_order) VALUES ($1,'environment','环境卫生',1),($2,'service','为客服务',2),($3,'product','产品品质',3)", [uuidv7(), uuidv7(), uuidv7()]);
  });
  afterEach(async () => {
    if (!databaseLock) return;
    await databaseLock.query("SELECT pg_advisory_unlock(hashtext('junde-preview-url-context-tests'))");
    databaseLock.release();
    databaseLock = null;
  });
  afterAll(async () => { await pool?.end(); });

  test("9 类预览调用都透传声明类型与对象版本", async () => {
    const world = await seedWorld();
    const storage = recordingStorage();
    const app = buildApp({ config, pool, storage, logger: false, providers });
    const inspectorLogin = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "pvinspector", password: "A-secure-pass" } });
    expect(inspectorLogin.statusCode, inspectorLogin.body).toBe(200);
    const inspectorHeaders = { authorization: `Bearer ${inspectorLogin.json().accessToken}` };

    const closedSessionImage = uuidv7();
    await pool.query("INSERT INTO question_answer_edit_sessions (id,attempt_id,question_id,base_answer_revision,status,draft_issue_remark,created_at,expires_at,confirmed_at) VALUES ($1,$2,$3,0,'confirmed','',now()-INTERVAL '1 hour',now()+INTERVAL '30 minutes',now()-INTERVAL '30 minutes')", [closedSessionImage, world.attemptId, world.questionImage]);
    const closedSessionAudio = uuidv7();
    await pool.query("INSERT INTO question_answer_edit_sessions (id,attempt_id,question_id,base_answer_revision,status,draft_issue_remark,created_at,expires_at,confirmed_at) VALUES ($1,$2,$3,0,'confirmed','',now()-INTERVAL '1 hour',now()+INTERVAL '30 minutes',now()-INTERVAL '30 minutes')", [closedSessionAudio, world.attemptId, world.questionAudio]);

    const evidenceImage = uuidv7(); const evidenceAudio = uuidv7();
    await pool.query(`INSERT INTO question_evidence_attachments (id,attempt_id,question_id,type,storage_key,storage_version_id,edit_session_id,status,mime_type,size_bytes,declared_content_type,declared_size_bytes)
      VALUES ($1,$2,$3,'image','evidence/preview-image',$4,$5,'active','image/png',2048,'image/png',2048),
        ($6,$2,$7,'audio','evidence/preview-audio',$8,$9,'active','audio/mpeg',4096,'audio/mpeg',4096)`,
    [evidenceImage, world.attemptId, world.questionImage, "ver-evidence-image", closedSessionImage, evidenceAudio, world.questionAudio, "ver-evidence-audio", closedSessionAudio]);

    const highlightId = uuidv7(); const highlightPhoto = uuidv7(); const highlightClientFileId = uuidv7();
    await pool.query("INSERT INTO other_record_highlights (id,attempt_id,assignment_id,sort_order,text) VALUES ($1,$2,$3,1,'预览闪光点')", [highlightId, world.attemptId, world.assignmentId]);
    await pool.query(`INSERT INTO other_record_highlight_photos (id,attempt_id,assignment_id,highlight_id,client_file_id,display_order,storage_key,storage_version_id,upload_nonce,declared_content_type,declared_size_bytes,original_file_name,mime_type,size_bytes,sha256,status,created_by,verified_at)
      VALUES ($1,$2,$3,$4,$5,1,'highlight/preview-photo','ver-highlight-draft',$6,'image/jpeg',2048,'photo.jpg','image/jpeg',2048,$7,'ready',$8,now())`,
    [highlightPhoto, world.attemptId, world.assignmentId, highlightId, highlightClientFileId, uuidv7(), sha("highlight/preview-photo"), world.inspectorId]);

    const receiptId = uuidv7();
    await pool.query(`INSERT INTO receipt_attachments (id,attempt_id,client_file_id,display_order,storage_key,storage_version_id,upload_nonce,declared_content_type,declared_size_bytes,original_file_name,mime_type,size_bytes,sha256,status,created_by,verified_at)
      VALUES ($1,$2,$3,1,'receipt/preview-photo','ver-receipt-draft',$4,'image/png',2048,'receipt.png','image/png',2048,$5,'ready',$6,now())`,
    [receiptId, world.attemptId, uuidv7(), uuidv7(), sha("receipt/preview-photo"), world.inspectorId]);

    // 1-3：草稿 DTO（题目图片/音频证据 + 闪光点照片）
    const draft = await app.inject({ method: "GET", url: `/api/questionnaires/secret/drafts/${world.attemptId}`, headers: inspectorHeaders });
    expect(draft.statusCode, draft.body).toBe(200);

    // 4-5：编辑会话创建视图与恢复视图（同一激活证据）
    const created = await app.inject({ method: "POST", url: `/api/questionnaires/secret/drafts/${world.attemptId}/questions/${world.questionImage}/edit-sessions`, headers: inspectorHeaders, payload: { baseAnswerRevision: 0, targetAnswer: "scored" } });
    expect(created.statusCode, created.body).toBe(200);
    expect(created.json().activeAttachments).toHaveLength(1);
    const recovered = await app.inject({ method: "POST", url: `/api/questionnaires/secret/drafts/${world.attemptId}/questions/${world.questionImage}/edit-sessions`, headers: inspectorHeaders, payload: { baseAnswerRevision: 0, targetAnswer: "scored" } });
    expect(recovered.statusCode, recovered.body).toBe(200);
    expect(recovered.json().activeAttachments).toHaveLength(1);

    // 6：小票附件列表
    const receipts = await app.inject({ method: "GET", url: `/api/questionnaires/secret/drafts/${world.attemptId}/receipt-attachments`, headers: inspectorHeaders });
    expect(receipts.statusCode, receipts.body).toBe(200);
    expect(receipts.json().items).toHaveLength(1);

    // 7：闪光点照片 complete 的 ready 幂等视图
    const completed = await app.inject({ method: "POST", url: `/api/questionnaires/secret/drafts/${world.attemptId}/highlights/${highlightId}/photo-uploads/${highlightPhoto}/complete`, headers: inspectorHeaders, payload: { fileMeta: receiptMeta(highlightClientFileId), revision: 0 } });
    expect(completed.statusCode, completed.body).toBe(200);

    // 8-10：管理端提交详情（小票 / 题目证据 / 闪光点照片三类快照预览）
    const submissionId = uuidv7();
    const snapshotReceiptId = uuidv7(); const snapshotEvidenceId = uuidv7(); const snapshotPhotoId = uuidv7();
    await pool.query(`INSERT INTO submission_versions (id,attempt_id,assignment_id,campaign_id,questionnaire_version_id,submitted_by,submitted_at,total_score,max_score,issue_count,answer_snapshot_json,dish_snapshot_json,other_snapshot_json,evidence_snapshot_json,receipt_snapshot_json,ocr_snapshot_json,integrity_hash)
      VALUES ($1,$2,$3,$4,$5,$6,now(),5,5,0,$7,'[]',$8,$9,$10,'[]',$11)`, [
      submissionId, world.attemptId, world.assignmentId, world.campaignId, world.versionId, world.inspectorId,
      JSON.stringify([{ question_id: world.questionImage, answer: "scored", awarded_score: 5, issue_remark: "" }]),
      JSON.stringify({ highlight: "", suggestion: "", highlights: [{ id: uuidv7(), text: "快照闪光点", photos: [{ id: snapshotPhotoId, storage_key: "submission/highlight-photo", storage_version_id: "ver-submission-highlight", declared_content_type: "image/jpeg" }] }] }),
      JSON.stringify([{ id: snapshotEvidenceId, question_id: world.questionImage, type: "image", storage_key: "submission/evidence-photo", storage_version_id: "ver-submission-evidence", declared_content_type: "image/png", duration_seconds: null }]),
      JSON.stringify([{ id: snapshotReceiptId, display_order: 1, storage_key: "submission/receipt-photo", storage_version_id: "ver-submission-receipt", declared_content_type: "image/jpeg" }]),
      sha("submission-preview-context"),
    ]);
    const adminLogin = await app.inject({ method: "POST", url: "/api/admin/auth/login", payload: { username: "pvadmin", password: "A-secure-pass" } });
    expect(adminLogin.statusCode, adminLogin.body).toBe(200);
    const adminHeaders = { cookie: adminLogin.headers["set-cookie"], "x-csrf-token": adminLogin.json().csrfToken };
    const detail = await app.inject({ method: "GET", url: `/api/admin/submissions/${submissionId}`, headers: adminHeaders });
    expect(detail.statusCode, detail.body).toBe(200);

    const optionsOf = (key) => storage.previewCalls.filter((call) => call.key === key).map((call) => call.options);
    const expectContext = (key, versionId, contentType) => {
      const calls = optionsOf(key);
      expect(calls.length, `${key} 未签发预览`).toBeGreaterThan(0);
      for (const options of calls) expect(options, key).toEqual({ versionId, contentType });
    };
    expectContext("evidence/preview-image", "ver-evidence-image", "image/png");
    expectContext("evidence/preview-audio", "ver-evidence-audio", "audio/mpeg");
    expectContext("highlight/preview-photo", "ver-highlight-draft", "image/jpeg");
    expectContext("receipt/preview-photo", "ver-receipt-draft", "image/png");
    expectContext("submission/receipt-photo", "ver-submission-receipt", "image/jpeg");
    expectContext("submission/evidence-photo", "ver-submission-evidence", "image/png");
    expectContext("submission/highlight-photo", "ver-submission-highlight", "image/jpeg");
    // 编辑会话创建与恢复各签发一次同一证据预览
    expect(optionsOf("evidence/preview-image")).toHaveLength(3);
    await app.close();
  });

  test("历史快照缺列时不传对应字段（回落到基线预览）", async () => {
    const world = await seedWorld();
    const storage = recordingStorage();
    const app = buildApp({ config, pool, storage, logger: false, providers });
    const adminLogin = await app.inject({ method: "POST", url: "/api/admin/auth/login", payload: { username: "pvadmin", password: "A-secure-pass" } });
    expect(adminLogin.statusCode, adminLogin.body).toBe(200);
    const adminHeaders = { cookie: adminLogin.headers["set-cookie"], "x-csrf-token": adminLogin.json().csrfToken };
    const submissionId = uuidv7();
    await pool.query(`INSERT INTO submission_versions (id,attempt_id,assignment_id,campaign_id,questionnaire_version_id,submitted_by,submitted_at,total_score,max_score,issue_count,answer_snapshot_json,dish_snapshot_json,other_snapshot_json,evidence_snapshot_json,receipt_snapshot_json,ocr_snapshot_json,integrity_hash)
      VALUES ($1,$2,$3,$4,$5,$6,now(),5,5,0,'[]','[]',$7,$8,$9,'[]',$10)`, [
      submissionId, world.attemptId, world.assignmentId, world.campaignId, world.versionId, world.inspectorId,
      JSON.stringify({ highlight: "", suggestion: "", highlights: [{ id: uuidv7(), text: "历史闪光点", photos: [{ id: uuidv7(), storage_key: "legacy/highlight-photo", declared_content_type: "image/jpeg" }] }] }),
      JSON.stringify([{ id: uuidv7(), question_id: world.questionImage, type: "image", storage_key: "legacy/evidence-photo", storage_version_id: "ver-legacy-evidence", duration_seconds: null }]),
      JSON.stringify([{ id: uuidv7(), display_order: 1, storage_key: "legacy/receipt-photo" }]),
      sha("legacy-preview-context"),
    ]);
    const detail = await app.inject({ method: "GET", url: `/api/admin/submissions/${submissionId}`, headers: adminHeaders });
    expect(detail.statusCode, detail.body).toBe(200);
    const optionsOf = (key) => storage.previewCalls.filter((call) => call.key === key).map((call) => call.options);
    expect(optionsOf("legacy/receipt-photo")).toEqual([{}]);
    expect(optionsOf("legacy/evidence-photo")).toEqual([{ versionId: "ver-legacy-evidence" }]);
    expect(optionsOf("legacy/highlight-photo")).toEqual([{ contentType: "image/jpeg" }]);
    await app.close();
  });
});
