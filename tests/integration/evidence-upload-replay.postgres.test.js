import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { buildApp } from "../../apps/api/src/app.js";
import { createPasswordService } from "../../apps/api/src/auth/passwords.js";
import { encrypt, hmac, normalizePhone } from "../../apps/api/src/auth/crypto.js";
import { seedRbac } from "../../db/seeds/rbac.mjs";
import { uuidv7 } from "../../apps/api/src/ids.js";
import { runObjectCleanupJobs } from "../../apps/worker/src/object-cleanup.js";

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
let verifyObjectImpl = null;
let deletedKeys = [];
const storage = {
  newObjectSuffix: () => `suffix-${uuidv7()}`,
  // declared_size_bytes 是 bigint（pg 返回字符串）：路由必须显式 Number 后再交给存储层。
  createPostTarget: ({ key, sizeBytes }) => {
    expect(typeof sizeBytes).toBe("number");
    return { method: "POST", url: "https://private.example.test", fileFieldName: "file", formData: { key }, expiresAt: new Date(Date.now() + 60_000).toISOString() };
  },
  verifyObject: async (args) => {
    expect(typeof args.expectedSizeBytes).toBe("number");
    if (verifyObjectImpl) return verifyObjectImpl(args);
    return { sizeBytes: Number(args.expectedSizeBytes), mimeType: args.declaredContentType, sha256: "a".repeat(64), storageVersionId: "version-one", durationSeconds: null };
  },
  createPreviewUrl: async (key) => ({ url: `https://preview.example/${key}`, expiresAt: "2030-01-01T00:00:00.000Z" }),
  deleteObject: async (key) => { deletedKeys.push(key); },
};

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
  const templateId = uuidv7(); const versionId = uuidv7(); const questionId = uuidv7();
  await pool.query("INSERT INTO questionnaire_templates (id,name,mode,created_by) VALUES ($1,'测试问卷','secret',$2)", [templateId, adminId]);
  await pool.query("INSERT INTO questionnaire_versions (id,template_id,version_number,status,created_by,published_by,published_at) VALUES ($1,$2,1,'published',$3,$3,now())", [versionId, templateId, adminId]);
  await pool.query(`INSERT INTO questions (id,version_id,question_key,question_number,category,text,max_score,enabled,sort_order) VALUES ($1,$2,'q1',1,'environment','测试题',2,true,1)`, [questionId, versionId]);
  await pool.query(`INSERT INTO question_evidence_requirements (question_id,evidence_required,image_required,audio_required,image_min_count,audio_min_count,image_max_count,audio_max_duration_seconds)
    VALUES ($1,true,true,true,1,1,4,10)`, [questionId]);
  const campaignId = uuidv7(); const assignmentId = uuidv7();
  const startsAt = new Date(Date.now() - 60_000); const dueAt = new Date(Date.now() + 3_600_000);
  await pool.query("INSERT INTO audit_campaigns (id,business_no,name,store_id,starts_at,due_at,questionnaire_deadline_at,status,created_by) VALUES ($1,'C-001','测试任务',$2,$3,$4,$5,'published',$6)", [campaignId, storeId, startsAt, dueAt, new Date(Date.now() + 7_200_000), adminId]);
  await pool.query(`INSERT INTO audit_assignments (id,business_no,campaign_id,inspector_id,questionnaire_version_id,task_type,starts_at,due_at,budget_limit_cents,status,created_by)
    VALUES ($1,'A-001',$2,$3,$4,'secret',$5,$6,0,'assigned',$7)`, [assignmentId, campaignId, inspectorId, versionId, startsAt, dueAt, adminId]);
  return { adminId, inspectorId, questionId, assignmentId };
}

async function inspectorAttempt(app, assignmentId) {
  const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "InspectorOne", password: "A-secure-pass" } });
  const inspectorHeaders = { authorization: `Bearer ${login.json().accessToken}` };
  await app.inject({ method: "POST", url: `/api/assignments/${assignmentId}/check-in`, headers: inspectorHeaders, payload: { latitude: 31.2304, longitude: 121.4737, accuracy: 10, capturedAt: new Date().toISOString() } });
  const started = await app.inject({ method: "POST", url: `/api/assignments/${assignmentId}/start`, headers: inspectorHeaders });
  return { inspectorHeaders, attemptId: started.json().attempt.id };
}

const editSessionUrl = (attemptId, questionId) => `/api/questionnaires/secret/drafts/${attemptId}/questions/${questionId}/edit-sessions`;
const uploadUrl = (attemptId, questionId, editSessionId) => `${editSessionUrl(attemptId, questionId)}/${editSessionId}/evidence-uploads`;
const initPayload = (clientFileId, sizeBytes = 300) => ({ clientFileId, type: "audio", mimeType: "audio/webm;codecs=opus", sizeBytes, durationSeconds: 5 });

describe.sequential("evidence upload replay", () => {
  beforeEach(async () => {
    verifyObjectImpl = null;
    deletedKeys = [];
    if (!pool) return;
    databaseLock = await pool.connect();
    await databaseLock.query("SELECT pg_advisory_lock(hashtext('junde-evidence-upload-replay-tests'))");
    await pool.query("TRUNCATE object_cleanup_jobs, auth_sessions, password_reset_tokens, phone_verification_challenges, rate_limit_buckets, inspector_registrations, user_roles, role_permissions, user_data_scopes, roles, permissions, users, questionnaire_templates, questionnaire_versions, questions, question_evidence_requirements, regions, stores, audit_campaigns, audit_assignments, survey_attempts, question_evidence_attachments, question_answer_edit_sessions RESTART IDENTITY CASCADE");
    await seedRbac(pool);
  });
  afterEach(async () => {
    if (!databaseLock) return;
    await databaseLock.query("SELECT pg_advisory_unlock(hashtext('junde-evidence-upload-replay-tests'))");
    databaseLock.release();
    databaseLock = null;
  });
  afterAll(async () => { await pool?.end(); });

  test("init replay: terminal or verifying clientFileId → 409 without writable target; failed resets with fresh key/nonce", async () => {
    const world = await seedWorld(pool);
    const app = buildApp({ config, pool, logger: false, providers, storage });
    const { inspectorHeaders, attemptId } = await inspectorAttempt(app, world.assignmentId);
    const created = await app.inject({ method: "POST", url: editSessionUrl(attemptId, world.questionId), headers: inspectorHeaders, payload: { baseAnswerRevision: 0, targetAnswer: "unscored" } });
    expect(created.statusCode, created.body).toBe(200);
    const editSessionId = created.json().id;
    const url = uploadUrl(attemptId, world.questionId, editSessionId);
    const cleanRows = () => pool.query("UPDATE question_evidence_attachments SET status='deleted' WHERE edit_session_id=$1 AND status<>'deleted'", [editSessionId]);

    // 正常新建：响应结构不变（201 + uploadTarget 非空）
    const firstClientFileId = uuidv7();
    const first = await app.inject({ method: "POST", url, headers: inspectorHeaders, payload: initPayload(firstClientFileId) });
    expect(first.statusCode, first.body).toBe(201);
    expect(first.json()).toMatchObject({ attachmentId: expect.any(String), uploadToken: expect.any(String), status: "staged_uploading", uploadTarget: expect.objectContaining({ method: "POST" }) });
    // 未取校验租约的 staged_uploading 重放：仍是可写 200，凭据不变
    const replayUploading = await app.inject({ method: "POST", url, headers: inspectorHeaders, payload: initPayload(firstClientFileId) });
    expect(replayUploading.statusCode, replayUploading.body).toBe(200);
    expect(replayUploading.json()).toMatchObject({ attachmentId: first.json().attachmentId, uploadToken: first.json().uploadToken, uploadTarget: expect.objectContaining({ method: "POST" }) });
    // staged_ready 重放：409 且不得出现 uploadTarget（旧客户端 assertUploadInit 断言非空对象）
    const completed = await app.inject({ method: "POST", url: `${url}/${first.json().attachmentId}/complete`, headers: inspectorHeaders, payload: { uploadToken: first.json().uploadToken, sizeBytes: 300, durationSeconds: 5 } });
    expect(completed.statusCode, completed.body).toBe(200);
    expect(completed.json().status).toBe("staged_ready");
    const readyReplay = await app.inject({ method: "POST", url, headers: inspectorHeaders, payload: initPayload(firstClientFileId) });
    expect(readyReplay.statusCode).toBe(409);
    expect(readyReplay.json().error.code).toBe("EVIDENCE_UPLOAD_CONFLICT");
    expect(readyReplay.body).not.toContain("uploadTarget");
    // active / deleted 同样是终态冲突
    await pool.query("UPDATE question_evidence_attachments SET status='active' WHERE id=$1", [first.json().attachmentId]);
    const activeReplay = await app.inject({ method: "POST", url, headers: inspectorHeaders, payload: initPayload(firstClientFileId) });
    expect(activeReplay.statusCode).toBe(409);
    expect(activeReplay.json().error.code).toBe("EVIDENCE_UPLOAD_CONFLICT");
    expect(activeReplay.body).not.toContain("uploadTarget");
    await pool.query("UPDATE question_evidence_attachments SET status='deleted' WHERE id=$1", [first.json().attachmentId]);
    const deletedReplay = await app.inject({ method: "POST", url, headers: inspectorHeaders, payload: initPayload(firstClientFileId) });
    expect(deletedReplay.statusCode).toBe(409);
    expect(deletedReplay.json().error.code).toBe("EVIDENCE_UPLOAD_CONFLICT");
    await cleanRows();

    // failed → 复位为 staged_uploading，新 storage_key / upload_nonce
    const failedClientFileId = uuidv7();
    const failedInit = await app.inject({ method: "POST", url, headers: inspectorHeaders, payload: initPayload(failedClientFileId, 301) });
    expect(failedInit.statusCode, failedInit.body).toBe(201);
    const before = (await pool.query("SELECT storage_key,upload_nonce FROM question_evidence_attachments WHERE id=$1", [failedInit.json().attachmentId])).rows[0];
    await pool.query("UPDATE question_evidence_attachments SET status='failed',verification_locked_by=gen_random_uuid(),verification_lease_expires_at=now()+INTERVAL '60 seconds' WHERE id=$1", [failedInit.json().attachmentId]);
    const reset = await app.inject({ method: "POST", url, headers: inspectorHeaders, payload: initPayload(failedClientFileId, 301) });
    expect(reset.statusCode, reset.body).toBe(200);
    expect(reset.json()).toMatchObject({ attachmentId: failedInit.json().attachmentId, status: "staged_uploading", uploadTarget: expect.objectContaining({ method: "POST" }) });
    const after = (await pool.query("SELECT storage_key,upload_nonce,status,verification_locked_by,verification_lease_expires_at FROM question_evidence_attachments WHERE id=$1", [failedInit.json().attachmentId])).rows[0];
    expect(after.status).toBe("staged_uploading");
    expect(after.storage_key).not.toBe(before.storage_key);
    expect(after.upload_nonce).not.toBe(before.upload_nonce);
    expect(after.verification_locked_by).toBeNull();
    expect(after.verification_lease_expires_at).toBeNull();
    expect(reset.json().uploadToken).toBe(after.upload_nonce);
    await cleanRows();

    // 有效校验租约中的 staged_uploading → 409；租约过期后恢复可写 200
    const leasedClientFileId = uuidv7();
    const leased = await app.inject({ method: "POST", url, headers: inspectorHeaders, payload: initPayload(leasedClientFileId, 302) });
    expect(leased.statusCode, leased.body).toBe(201);
    await pool.query("UPDATE question_evidence_attachments SET verification_locked_by=gen_random_uuid(),verification_lease_expires_at=now()+INTERVAL '60 seconds' WHERE id=$1", [leased.json().attachmentId]);
    const verifying = await app.inject({ method: "POST", url, headers: inspectorHeaders, payload: initPayload(leasedClientFileId, 302) });
    expect(verifying.statusCode).toBe(409);
    expect(verifying.json().error.code).toBe("EVIDENCE_UPLOAD_CONFLICT");
    expect(verifying.body).not.toContain("uploadTarget");
    await pool.query("UPDATE question_evidence_attachments SET verification_lease_expires_at=now()-INTERVAL '1 second' WHERE id=$1", [leased.json().attachmentId]);
    const expiredLease = await app.inject({ method: "POST", url, headers: inspectorHeaders, payload: initPayload(leasedClientFileId, 302) });
    expect(expiredLease.statusCode, expiredLease.body).toBe(200);
    expect(expiredLease.json()).toMatchObject({ attachmentId: leased.json().attachmentId, uploadToken: leased.json().uploadToken, uploadTarget: expect.objectContaining({ method: "POST" }) });
    await app.close();
  });

  test("complete releases the verification lease when the edit session expires mid-verification", async () => {
    const world = await seedWorld(pool);
    const app = buildApp({ config, pool, logger: false, providers, storage });
    const { inspectorHeaders, attemptId } = await inspectorAttempt(app, world.assignmentId);
    const created = await app.inject({ method: "POST", url: editSessionUrl(attemptId, world.questionId), headers: inspectorHeaders, payload: { baseAnswerRevision: 0, targetAnswer: "unscored" } });
    expect(created.statusCode, created.body).toBe(200);
    const editSessionId = created.json().id;
    const url = uploadUrl(attemptId, world.questionId, editSessionId);
    const initialized = await app.inject({ method: "POST", url, headers: inspectorHeaders, payload: initPayload(uuidv7(), 303) });
    expect(initialized.statusCode, initialized.body).toBe(201);
    // 让校验（verifyObject，租约已提交）期间会话过期：最终事务回滚后失败态与租约必须独立落库。
    verifyObjectImpl = async (args) => {
      await pool.query("UPDATE question_answer_edit_sessions SET created_at=now()-INTERVAL '1 hour',expires_at=now()-INTERVAL '1 second' WHERE id=$1", [editSessionId]);
      return { sizeBytes: Number(args.expectedSizeBytes), mimeType: args.declaredContentType, sha256: "c".repeat(64), storageVersionId: null, durationSeconds: null };
    };
    const completed = await app.inject({ method: "POST", url: `${url}/${initialized.json().attachmentId}/complete`, headers: inspectorHeaders, payload: { uploadToken: initialized.json().uploadToken, sizeBytes: 303, durationSeconds: 5 } });
    expect(completed.statusCode, completed.body).toBe(409);
    expect(completed.json().error.code).toBe("EDIT_SESSION_EXPIRED");
    const row = (await pool.query("SELECT status,verification_locked_by,verification_lease_expires_at FROM question_evidence_attachments WHERE id=$1", [initialized.json().attachmentId])).rows[0];
    expect(row.status).toBe("failed");
    expect(row.verification_locked_by).toBeNull();
    expect(row.verification_lease_expires_at).toBeNull();
    await app.close();
  });

  test("failed reset enqueues the old storage key, and a later soft delete repoints the job to the new key", async () => {
    const world = await seedWorld(pool);
    const app = buildApp({ config, pool, logger: false, providers, storage });
    const { inspectorHeaders, attemptId } = await inspectorAttempt(app, world.assignmentId);
    const created = await app.inject({ method: "POST", url: editSessionUrl(attemptId, world.questionId), headers: inspectorHeaders, payload: { baseAnswerRevision: 0, targetAnswer: "unscored" } });
    expect(created.statusCode, created.body).toBe(200);
    const editSessionId = created.json().id;
    const url = uploadUrl(attemptId, world.questionId, editSessionId);
    const clientFileId = uuidv7();
    const initialized = await app.inject({ method: "POST", url, headers: inspectorHeaders, payload: initPayload(clientFileId, 401) });
    expect(initialized.statusCode, initialized.body).toBe(201);
    const attachmentId = initialized.json().attachmentId;
    const oldKey = (await pool.query("SELECT storage_key FROM question_evidence_attachments WHERE id=$1", [attachmentId])).rows[0].storage_key;
    // 校验失败 → failed；重试 init 会轮换 storage_key，旧对象可能已写入，必须入队回收。
    await pool.query("UPDATE question_evidence_attachments SET status='failed' WHERE id=$1", [attachmentId]);
    const reset = await app.inject({ method: "POST", url, headers: inspectorHeaders, payload: initPayload(clientFileId, 401) });
    expect(reset.statusCode, reset.body).toBe(200);
    expect(reset.json().attachmentId).toBe(attachmentId);
    const newKey = (await pool.query("SELECT storage_key,status FROM question_evidence_attachments WHERE id=$1", [attachmentId])).rows[0];
    expect(newKey.storage_key).not.toBe(oldKey);
    expect(newKey.status).toBe("staged_uploading");
    expect((await pool.query("SELECT storage_key,status FROM object_cleanup_jobs WHERE attachment_id=$1", [attachmentId])).rows[0]).toMatchObject({ storage_key: oldKey, status: "queued" });
    // worker 回收的是轮换前的旧对象，且不触碰仍在使用的附件行。
    expect(await runObjectCleanupJobs({ pool, cos: storage })).toBe(1);
    expect(deletedKeys).toEqual([oldKey]);
    expect((await pool.query("SELECT status FROM object_cleanup_jobs WHERE attachment_id=$1", [attachmentId])).rows[0].status).toBe("succeeded");
    expect((await pool.query("SELECT storage_key,status FROM question_evidence_attachments WHERE id=$1", [attachmentId])).rows[0]).toMatchObject({ storage_key: newKey.storage_key, status: "staged_uploading" });
    // 新 key 上传成功后再取消会话软删：清理任务行必须 upsert 重指向新 key（DO NOTHING 会把新 key 吞掉）。
    const completed = await app.inject({ method: "POST", url: `${url}/${attachmentId}/complete`, headers: inspectorHeaders, payload: { uploadToken: reset.json().uploadToken, sizeBytes: 401, durationSeconds: 5 } });
    expect(completed.statusCode, completed.body).toBe(200);
    expect((await app.inject({ method: "POST", url: `${editSessionUrl(attemptId, world.questionId)}/${editSessionId}/cancel`, headers: inspectorHeaders })).statusCode).toBe(200);
    expect((await pool.query("SELECT storage_key,status FROM object_cleanup_jobs WHERE attachment_id=$1", [attachmentId])).rows[0]).toMatchObject({ storage_key: newKey.storage_key, status: "queued" });
    deletedKeys = [];
    expect(await runObjectCleanupJobs({ pool, cos: storage })).toBe(1);
    expect(deletedKeys).toEqual([newKey.storage_key]);
    await app.close();
  });

  test("complete releases the verification lease when finalization fails with a non-lock error", async () => {
    const world = await seedWorld(pool);
    const app = buildApp({ config, pool, logger: false, providers, storage });
    const { inspectorHeaders, attemptId } = await inspectorAttempt(app, world.assignmentId);
    const created = await app.inject({ method: "POST", url: editSessionUrl(attemptId, world.questionId), headers: inspectorHeaders, payload: { baseAnswerRevision: 0, targetAnswer: "unscored" } });
    expect(created.statusCode, created.body).toBe(200);
    const editSessionId = created.json().id;
    const url = uploadUrl(attemptId, world.questionId, editSessionId);
    const initialized = await app.inject({ method: "POST", url, headers: inspectorHeaders, payload: initPayload(uuidv7(), 402) });
    expect(initialized.statusCode, initialized.body).toBe(201);
    const attachmentId = initialized.json().attachmentId;
    // 校验完成后落库撞 upload_nonce：抛 EVIDENCE_VERIFY_STALE（非锁定/过期类），租约必须立刻释放，否则重试只会一直 202。
    verifyObjectImpl = async (args) => {
      await pool.query("UPDATE question_evidence_attachments SET upload_nonce=gen_random_uuid() WHERE id=$1", [attachmentId]);
      return { sizeBytes: Number(args.expectedSizeBytes), mimeType: args.declaredContentType, sha256: "b".repeat(64), storageVersionId: null, durationSeconds: null };
    };
    const completed = await app.inject({ method: "POST", url: `${url}/${attachmentId}/complete`, headers: inspectorHeaders, payload: { uploadToken: initialized.json().uploadToken, sizeBytes: 402, durationSeconds: 5 } });
    expect(completed.statusCode, completed.body).toBe(409);
    expect(completed.json().error.code).toBe("EVIDENCE_VERIFY_STALE");
    const row = (await pool.query("SELECT status,verification_locked_by,verification_lease_expires_at FROM question_evidence_attachments WHERE id=$1", [attachmentId])).rows[0];
    // 非确定性失败不置 failed：保留 staged_uploading，客户端可用同一凭据重试。
    expect(row.status).toBe("staged_uploading");
    expect(row.verification_locked_by).toBeNull();
    expect(row.verification_lease_expires_at).toBeNull();
    await app.close();
  });

  test("complete still marks the attachment failed on a deterministic lock error while releasing the lease", async () => {
    const world = await seedWorld(pool);
    const app = buildApp({ config, pool, logger: false, providers, storage });
    const { inspectorHeaders, attemptId } = await inspectorAttempt(app, world.assignmentId);
    const created = await app.inject({ method: "POST", url: editSessionUrl(attemptId, world.questionId), headers: inspectorHeaders, payload: { baseAnswerRevision: 0, targetAnswer: "unscored" } });
    expect(created.statusCode, created.body).toBe(200);
    const editSessionId = created.json().id;
    const url = uploadUrl(attemptId, world.questionId, editSessionId);
    const initialized = await app.inject({ method: "POST", url, headers: inspectorHeaders, payload: initPayload(uuidv7(), 403) });
    expect(initialized.statusCode, initialized.body).toBe(201);
    const attachmentId = initialized.json().attachmentId;
    verifyObjectImpl = async (args) => {
      await pool.query("UPDATE audit_assignments SET status='overdue' WHERE id=$1", [world.assignmentId]);
      return { sizeBytes: Number(args.expectedSizeBytes), mimeType: args.declaredContentType, sha256: "d".repeat(64), storageVersionId: null, durationSeconds: null };
    };
    const completed = await app.inject({ method: "POST", url: `${url}/${attachmentId}/complete`, headers: inspectorHeaders, payload: { uploadToken: initialized.json().uploadToken, sizeBytes: 403, durationSeconds: 5 } });
    expect(completed.statusCode, completed.body).toBe(409);
    expect(completed.json().error.code).toBe("QUESTIONNAIRE_LOCKED");
    const row = (await pool.query("SELECT status,verification_locked_by,verification_lease_expires_at FROM question_evidence_attachments WHERE id=$1", [attachmentId])).rows[0];
    expect(row.status).toBe("failed");
    expect(row.verification_locked_by).toBeNull();
    expect(row.verification_lease_expires_at).toBeNull();
    await app.close();
  });
});
