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
const storage = {
  newObjectSuffix: () => `suffix-${uuidv7()}`,
  createPostTarget: ({ key }) => ({ method: "POST", url: "https://private.example.test", fileFieldName: "file", formData: { key }, expiresAt: new Date(Date.now() + 60_000).toISOString() }),
  verifyObject: async ({ expectedSizeBytes, declaredContentType }) => ({ sizeBytes: Number(expectedSizeBytes), mimeType: declaredContentType, sha256: "b".repeat(64), storageVersionId: "version-one", durationSeconds: null }),
  createPreviewUrl: async (key) => ({ url: `https://preview.example/${key}`, expiresAt: "2030-01-01T00:00:00.000Z" }),
};

// 两题：qEnabled 启用（带图片证据要求），qDisabled 已停用（题目停用后不可作答/不计分）。
async function seedWorld(pool) {
  const passwords = createPasswordService();
  const passwordHash = await passwords.hash("A-secure-pass");
  const encryptionKey = Buffer.from(config.PHONE_ENCRYPTION_KEY_BASE64, "base64");
  const adminId = uuidv7();
  const inspectorId = uuidv7();
  await pool.query(`INSERT INTO users (id,username_display,username_normalized,display_name,phone_ciphertext,phone_lookup_hmac,phone_verified_at,password_hash,status)
    VALUES ($1,'AdminOne','adminone','管理员',$2,$3,now(),$4,'approved_active'),($5,'InspectorOne','inspectorone','探员',$6,$7,now(),$4,'approved_active')`,
    [adminId, encrypt(encryptionKey, normalizePhone("13600000000")), hmac(config.AUTH_TOKEN_HMAC_KEY, normalizePhone("13600000000")), passwordHash, inspectorId, encrypt(encryptionKey, normalizePhone("13800000000")), hmac(config.AUTH_TOKEN_HMAC_KEY, normalizePhone("13800000000"))]);
  const adminRole = await pool.query("SELECT id FROM roles WHERE code = 'admin'");
  const inspectorRole = await pool.query("SELECT id FROM roles WHERE code = 'inspector'");
  await pool.query("INSERT INTO user_roles (id,user_id,role_id) VALUES ($1,$2,$3)", [uuidv7(), adminId, adminRole.rows[0].id]);
  await pool.query("INSERT INTO user_roles (id,user_id,role_id) VALUES ($1,$2,$3)", [uuidv7(), inspectorId, inspectorRole.rows[0].id]);
  await pool.query("INSERT INTO user_data_scopes (id,user_id,scope_type) VALUES ($1,$2,'all')", [uuidv7(), adminId]);
  const provinceId = uuidv7(); const cityId = uuidv7(); const regionId = uuidv7(); const storeId = uuidv7();
  await pool.query("INSERT INTO regions (id,name,code,level) VALUES ($1,'上海市','310000',1)", [provinceId]);
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,'市辖区','310100',$2,2)", [cityId, provinceId]);
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,'静安区','310106',$2,3)", [regionId, cityId]);
  await pool.query("INSERT INTO stores (id,business_no,name,region_id,address,latitude_gcj02,longitude_gcj02,coordinate_source,location_verified_at,location_verified_by) VALUES ($1,'S-001','测试门店',$2,'地址',31.2304,121.4737,'poi',now(),$3)", [storeId, regionId, adminId]);
  const templateId = uuidv7(); const versionId = uuidv7(); const enabledQuestionId = uuidv7(); const disabledQuestionId = uuidv7();
  await pool.query("INSERT INTO questionnaire_templates (id,name,mode,created_by) VALUES ($1,'测试问卷','secret',$2)", [templateId, adminId]);
  await pool.query("INSERT INTO questionnaire_versions (id,template_id,version_number,status,created_by,published_by,published_at) VALUES ($1,$2,1,'published',$3,$3,now())", [versionId, templateId, adminId]);
  await pool.query(`INSERT INTO questions (id,version_id,question_key,question_number,category,text,max_score,enabled,sort_order) VALUES
    ($1,$2,'q1',1,'environment','启用题',2,true,1),($3,$2,'q2',2,'environment','停用题',5,false,2)`, [enabledQuestionId, versionId, disabledQuestionId]);
  await pool.query(`INSERT INTO question_evidence_requirements (question_id,evidence_required,image_required,audio_required,image_min_count,audio_min_count,image_max_count,audio_max_duration_seconds)
    VALUES ($1,true,true,false,1,0,4,10),($2,false,false,false,0,0,4,10)`, [enabledQuestionId, disabledQuestionId]);
  const campaignId = uuidv7(); const assignmentId = uuidv7();
  const startsAt = new Date(Date.now() - 60_000); const dueAt = new Date(Date.now() + 3_600_000);
  await pool.query("INSERT INTO audit_campaigns (id,business_no,name,store_id,starts_at,due_at,questionnaire_deadline_at,status,created_by) VALUES ($1,'C-001','测试任务',$2,$3,$4,$5,'published',$6)", [campaignId, storeId, startsAt, dueAt, new Date(Date.now() + 7_200_000), adminId]);
  await pool.query(`INSERT INTO audit_assignments (id,business_no,campaign_id,inspector_id,questionnaire_version_id,task_type,starts_at,due_at,questionnaire_deadline_at,budget_limit_cents,status,created_by)
    VALUES ($1,'A-001',$2,$3,$4,'secret',$5,$6,$7,0,'assigned',$8)`, [assignmentId, campaignId, inspectorId, versionId, startsAt, dueAt, new Date(Date.now() + 7_200_000), adminId]);
  return { adminId, inspectorId, enabledQuestionId, disabledQuestionId, assignmentId };
}

async function inspectorAttempt(app, assignmentId) {
  const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "InspectorOne", password: "A-secure-pass" } });
  const inspectorHeaders = { authorization: `Bearer ${login.json().accessToken}` };
  await app.inject({ method: "POST", url: `/api/assignments/${assignmentId}/check-in`, headers: inspectorHeaders, payload: { latitude: 31.2304, longitude: 121.4737, accuracy: 10, capturedAt: new Date().toISOString() } });
  const started = await app.inject({ method: "POST", url: `/api/assignments/${assignmentId}/start`, headers: inspectorHeaders });
  return { inspectorHeaders, attemptId: started.json().attempt.id };
}

const attemptRevision = async (attemptId) => Number((await pool.query("SELECT revision FROM survey_attempts WHERE id=$1", [attemptId])).rows[0].revision);
const answerRevision = async (attemptId, questionId) => Number((await pool.query("SELECT revision FROM question_answers WHERE attempt_id=$1 AND question_id=$2", [attemptId, questionId])).rows[0].revision);

const editSessionUrl = (attemptId, questionId) => `/api/questionnaires/secret/drafts/${attemptId}/questions/${questionId}/edit-sessions`;

// 确认 unscored + 一张 active 图片（完整上传链），返回 editSessionId/attachmentId。
async function confirmUnscoredWithImage(app, { attemptId, questionId, headers }) {
  const created = await app.inject({ method: "POST", url: editSessionUrl(attemptId, questionId), headers, payload: { baseAnswerRevision: 0, targetAnswer: "unscored" } });
  expect(created.statusCode, created.body).toBe(200);
  const editSessionId = created.json().id;
  const uploadBase = `${editSessionUrl(attemptId, questionId)}/${editSessionId}/evidence-uploads`;
  const init = await app.inject({ method: "POST", url: uploadBase, headers, payload: { clientFileId: uuidv7(), type: "image", mimeType: "image/jpeg", sizeBytes: 120 } });
  expect(init.statusCode, init.body).toBe(201);
  const complete = await app.inject({ method: "POST", url: `${uploadBase}/${init.json().attachmentId}/complete`, headers, payload: { uploadToken: init.json().uploadToken, sizeBytes: 120 } });
  expect(complete.statusCode, complete.body).toBe(200);
  const revision = await attemptRevision(attemptId);
  expect((await app.inject({ method: "PATCH", url: `${editSessionUrl(attemptId, questionId)}/${editSessionId}`, headers, payload: { draftIssueRemark: "地面有水渍", revision } })).statusCode).toBe(200);
  const confirmed = await app.inject({ method: "POST", url: `${editSessionUrl(attemptId, questionId)}/${editSessionId}/confirm`, headers, payload: { answer: "unscored", revision } });
  expect(confirmed.statusCode, confirmed.body).toBe(200);
  return { editSessionId, attachmentId: init.json().attachmentId };
}

// 提交阶段 3 的竞态模拟：阶段 2 把 attempt 置为 submitting 的同一事务内，触发器改任务状态/截止。
async function installPhaseThreeTrigger(kind) {
  const fn = `t4_phase3_${kind}`;
  const mutation = kind === "overdue"
    ? "UPDATE audit_assignments SET questionnaire_deadline_at=now()-INTERVAL '1 minute' WHERE id=NEW.assignment_id"
    : "UPDATE audit_assignments SET status='cancelled',cancelled_at=now(),cancelled_by=created_by,cancel_reason='T4 测试取消',revision=revision+1,updated_at=now() WHERE id=NEW.assignment_id";
  await pool.query(`CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger AS $$
BEGIN
  IF NEW.status='submitting' AND OLD.status IS DISTINCT FROM 'submitting' THEN
    ${mutation};
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql`);
  await pool.query(`CREATE TRIGGER ${fn}_trg AFTER UPDATE ON survey_attempts FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
  return async () => {
    await pool.query(`DROP TRIGGER IF EXISTS ${fn}_trg ON survey_attempts`);
    await pool.query(`DROP FUNCTION IF EXISTS ${fn}()`);
  };
}

describe.sequential("answer enabled guard", () => {
  beforeEach(async () => {
    if (!pool) return;
    databaseLock = await pool.connect();
    await databaseLock.query("SELECT pg_advisory_lock(hashtext('junde-answer-enabled-guard-tests'))");
    await pool.query("TRUNCATE submission_question_scores, submission_versions, receipt_ocr_candidates, receipt_ocr_jobs, receipt_attachments, dish_records, other_records, idempotency_keys, audit_logs, question_answer_edit_session_removals, question_evidence_attachments, question_answer_edit_sessions, question_answers, survey_attempts, checkin_exemptions, audit_checkins, assignment_dish_requirements, audit_assignments, audit_campaigns, question_evidence_requirements, questions, questionnaire_versions, questionnaire_templates, question_categories, brands, stores, regions, auth_sessions, password_reset_tokens, phone_verification_challenges, rate_limit_buckets, inspector_registrations, user_roles, role_permissions, user_data_scopes, roles, permissions, users RESTART IDENTITY CASCADE");
    await seedRbac(pool);
    await pool.query("INSERT INTO question_categories (id,code,name,sort_order) VALUES ($1,'environment','环境卫生',1),($2,'service','为客服务',2),($3,'product','产品品质',3)", [uuidv7(), uuidv7(), uuidv7()]);
  });
  afterEach(async () => {
    if (!databaseLock) return;
    await databaseLock.query("SELECT pg_advisory_unlock(hashtext('junde-answer-enabled-guard-tests'))");
    databaseLock.release();
    databaseLock = null;
  });
  afterAll(async () => { await pool?.end(); });

  test("disabled question rejects saves, switching back to scored wipes active evidence and cancels open sessions, submit scores enabled questions only", async () => {
    const world = await seedWorld(pool);
    const app = buildApp({ config, pool, logger: false, providers, storage });
    const { inspectorHeaders, attemptId } = await inspectorAttempt(app, world.assignmentId);

    // 停用题不可作答
    const disabledSave = await app.inject({ method: "PUT", url: `/api/questionnaires/secret/drafts/${attemptId}/answers/${world.disabledQuestionId}`, headers: inspectorHeaders, payload: { answer: "scored", revision: 0 } });
    expect(disabledSave.statusCode).toBe(404);
    expect(disabledSave.json().error.code).toBe("QUESTION_NOT_FOUND");
    // 停用题也不能开编辑会话
    const disabledSession = await app.inject({ method: "POST", url: editSessionUrl(attemptId, world.disabledQuestionId), headers: inspectorHeaders, payload: { baseAnswerRevision: 0, targetAnswer: "unscored" } });
    expect(disabledSession.statusCode).toBe(404);

    // 启用题：unscored + active 图片 → 再开一个 open 会话 → 切回 scored 时必须清理
    const confirmed = await confirmUnscoredWithImage(app, { attemptId, questionId: world.enabledQuestionId, headers: inspectorHeaders });
    const reopened = await app.inject({ method: "POST", url: editSessionUrl(attemptId, world.enabledQuestionId), headers: inspectorHeaders, payload: { baseAnswerRevision: await answerRevision(attemptId, world.enabledQuestionId), targetAnswer: "unscored" } });
    expect(reopened.statusCode, reopened.body).toBe(200);
    const switched = await app.inject({ method: "PUT", url: `/api/questionnaires/secret/drafts/${attemptId}/answers/${world.enabledQuestionId}`, headers: inspectorHeaders, payload: { answer: "scored", revision: await attemptRevision(attemptId) } });
    expect(switched.statusCode, switched.body).toBe(200);
    const attachment = (await pool.query("SELECT status FROM question_evidence_attachments WHERE id=$1", [confirmed.attachmentId])).rows[0];
    expect(attachment.status).toBe("deleted");
    expect(Number((await pool.query("SELECT count(*)::int count FROM object_cleanup_jobs WHERE attachment_id=$1", [confirmed.attachmentId])).rows[0].count)).toBe(1);
    expect((await pool.query("SELECT status FROM question_answer_edit_sessions WHERE id=$1", [reopened.json().id])).rows[0].status).toBe("cancelled");
    expect(Number((await pool.query("SELECT count(*)::int count FROM question_answer_edit_sessions WHERE attempt_id=$1 AND question_id=$2 AND status='open'", [attemptId, world.enabledQuestionId])).rows[0].count)).toBe(0);
    // 切回 scored 后答案行是 scored 且计满分
    const saved = (await pool.query("SELECT answer,awarded_score FROM question_answers WHERE attempt_id=$1 AND question_id=$2", [attemptId, world.enabledQuestionId])).rows[0];
    expect(saved).toMatchObject({ answer: "scored", awarded_score: 2 });

    // 停用题的残留作答（历史数据）不得计入提交分数
    await pool.query("INSERT INTO question_answers (attempt_id,question_id,answer,awarded_score,issue_remark) VALUES ($1,$2,'scored',5,'')", [attemptId, world.disabledQuestionId]);
    const assignmentRevision = Number((await pool.query("SELECT revision FROM audit_assignments WHERE id=$1", [world.assignmentId])).rows[0].revision);
    const submitted = await app.inject({ method: "POST", url: `/api/questionnaires/secret/${attemptId}/submit`, headers: inspectorHeaders, payload: { submitToken: uuidv7(), assignmentRevision, confirmation: true } });
    expect(submitted.statusCode, submitted.body).toBe(200);
    expect(submitted.json()).toMatchObject({ status: "submitted" });
    const submission = (await pool.query("SELECT id,total_score,max_score,issue_count FROM submission_versions WHERE attempt_id=$1", [attemptId])).rows[0];
    expect(submission).toMatchObject({ total_score: 2, max_score: 2, issue_count: 0 });
    const scores = await pool.query("SELECT question_id,awarded_score FROM submission_question_scores WHERE submission_id=$1", [submission.id]);
    expect(scores.rows).toHaveLength(1);
    expect(scores.rows[0]).toMatchObject({ question_id: world.enabledQuestionId, awarded_score: 2 });
    await app.close();
  });

  test("submit phase 3 rechecks the deadline and reports TASK_OVERDUE for a racing overdue", async () => {
    const world = await seedWorld(pool);
    const app = buildApp({ config, pool, logger: false, providers, storage });
    const { inspectorHeaders, attemptId } = await inspectorAttempt(app, world.assignmentId);
    expect((await app.inject({ method: "PUT", url: `/api/questionnaires/secret/drafts/${attemptId}/answers/${world.enabledQuestionId}`, headers: inspectorHeaders, payload: { answer: "scored", revision: 0 } })).statusCode).toBe(200);
    const assignmentRevision = Number((await pool.query("SELECT revision FROM audit_assignments WHERE id=$1", [world.assignmentId])).rows[0].revision);
    const dropTrigger = await installPhaseThreeTrigger("overdue");
    try {
      const submitted = await app.inject({ method: "POST", url: `/api/questionnaires/secret/${attemptId}/submit`, headers: inspectorHeaders, payload: { submitToken: uuidv7(), assignmentRevision, confirmation: true } });
      expect(submitted.statusCode, submitted.body).toBe(409);
      expect(submitted.json().error.code).toBe("TASK_OVERDUE");
    } finally {
      await dropTrigger();
    }
    expect((await pool.query("SELECT status FROM audit_assignments WHERE id=$1", [world.assignmentId])).rows[0].status).toBe("overdue");
    // 终态拒绝不产生提交版本；逾期任务由 catch 落 overdue，attempt 保持未提交（不置 submitted）。
    expect(Number((await pool.query("SELECT count(*)::int count FROM submission_versions WHERE attempt_id=$1", [attemptId])).rows[0].count)).toBe(0);
    expect((await pool.query("SELECT status FROM survey_attempts WHERE id=$1", [attemptId])).rows[0].status).not.toBe("submitted");
    expect((await pool.query("SELECT status,failure_code FROM idempotency_keys WHERE attempt_id=$1", [attemptId])).rows[0]).toMatchObject({ status: "terminal_failed", failure_code: "TASK_OVERDUE" });
    await app.close();
  });

  test("submit phase 3 reports the cancellation code when the assignment is cancelled mid-submit", async () => {
    const world = await seedWorld(pool);
    const app = buildApp({ config, pool, logger: false, providers, storage });
    const { inspectorHeaders, attemptId } = await inspectorAttempt(app, world.assignmentId);
    expect((await app.inject({ method: "PUT", url: `/api/questionnaires/secret/drafts/${attemptId}/answers/${world.enabledQuestionId}`, headers: inspectorHeaders, payload: { answer: "scored", revision: 0 } })).statusCode).toBe(200);
    const assignmentRevision = Number((await pool.query("SELECT revision FROM audit_assignments WHERE id=$1", [world.assignmentId])).rows[0].revision);
    const dropTrigger = await installPhaseThreeTrigger("cancelled");
    try {
      const submitted = await app.inject({ method: "POST", url: `/api/questionnaires/secret/${attemptId}/submit`, headers: inspectorHeaders, payload: { submitToken: uuidv7(), assignmentRevision, confirmation: true } });
      expect(submitted.statusCode, submitted.body).toBe(409);
      expect(submitted.json().error.code).toBe("ASSIGNMENT_CANCELLED");
    } finally {
      await dropTrigger();
    }
    expect((await pool.query("SELECT status FROM audit_assignments WHERE id=$1", [world.assignmentId])).rows[0].status).toBe("cancelled");
    expect((await pool.query("SELECT status,submit_token FROM survey_attempts WHERE id=$1", [attemptId])).rows[0]).toMatchObject({ status: "draft", submit_token: null });
    expect((await pool.query("SELECT status,failure_code FROM idempotency_keys WHERE attempt_id=$1", [attemptId])).rows[0]).toMatchObject({ status: "retryable_failed", failure_code: "ASSIGNMENT_CANCELLED" });
    await app.close();
  });
});
