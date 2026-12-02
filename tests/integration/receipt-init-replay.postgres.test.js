import { createHash } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { buildApp } from "../../apps/api/src/app.js";
import { createPasswordService } from "../../apps/api/src/auth/passwords.js";
import { encrypt, hmac, normalizePhone } from "../../apps/api/src/auth/crypto.js";
import { seedRbac } from "../../db/seeds/rbac.mjs";
import { uuidv7 } from "../../apps/api/src/ids.js";
import { runObjectCleanupJobs } from "../../apps/worker/src/object-cleanup.js";
import { assertIntegrationTestDatabase } from "../helpers/test-database-guard.mjs";

// 小票 complete 并发/租约与 init 幂等重放回归（2026-12，真实 PostgreSQL junde_test_t5 + 存储替身）：
//   1) 并发校验中 complete 返回 202 { pending, attachment }（修复读 undefined 的 500）；
//   2) 阶段 3 落库失败（哈希不匹配）后在独立事务释放 60s 校验租约，下一次 complete 立即可重试；
//   3) init 重放：ready→409、校验中→409、uploading→重签同 key；
//   4) failed 复位轮换 storage_key/upload_nonce 并把旧对象入 object_cleanup_jobs；
//   5) 软删小票入队，worker 能按行真正删除对象。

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
// 存储替身：verifyObject 实测摘要=sha256(storage_key)（complete 必须携带同值），deleteObject 记录被删 key。
const keySha256 = (key) => createHash("sha256").update(String(key)).digest("hex");
const deletedKeys = [];
const storage = {
  newObjectSuffix: () => "test-object",
  createPostTarget: ({ key }) => ({ method: "POST", url: "https://private.example.test", fileFieldName: "file", formData: { key }, expiresAt: new Date(Date.now() + 60_000).toISOString() }),
  verifyObject: async ({ key, expectedSizeBytes }) => ({ sizeBytes: expectedSizeBytes, mimeType: "image/jpeg", sha256: keySha256(key), storageVersionId: "version-one", durationSeconds: null }),
  createPreviewUrl: async (key) => ({ url: `https://preview.example.test/${encodeURIComponent(key)}?sig=1`, expiresAt: new Date(Date.now() + 60_000).toISOString() }),
  deleteObject: async (key) => { deletedKeys.push(key); },
};

const attemptRevision = async (attemptId) => Number((await pool.query("SELECT revision FROM survey_attempts WHERE id=$1", [attemptId])).rows[0].revision);
const attachmentById = async (attachmentId) => (await pool.query("SELECT * FROM receipt_attachments WHERE id=$1", [attachmentId])).rows[0];

const makeApi = (app, headers, attemptId, clientFileId) => ({
  init: async (fileId = clientFileId, { revision } = {}) => app.inject({
    method: "POST", url: `/api/questionnaires/secret/drafts/${attemptId}/receipt-attachments/uploads`, headers,
    payload: { fileMeta: { clientFileId: fileId, fileName: "receipt.jpg", mimeType: "image/jpeg", sizeBytes: 2048, sha256: "a".repeat(64) }, revision: revision ?? (await attemptRevision(attemptId)) },
  }),
  complete: async (attachmentId, fileId = clientFileId, sha256) => app.inject({
    method: "POST", url: `/api/questionnaires/secret/drafts/${attemptId}/receipt-attachments/${attachmentId}/complete`, headers,
    payload: { fileMeta: { clientFileId: fileId, fileName: "receipt.jpg", mimeType: "image/jpeg", sizeBytes: 2048, sha256: sha256 ?? keySha256((await attachmentById(attachmentId)).storage_key) }, revision: await attemptRevision(attemptId) },
  }),
  remove: async (attachmentId) => app.inject({
    method: "DELETE", url: `/api/questionnaires/secret/drafts/${attemptId}/receipt-attachments/${attachmentId}`, headers,
    payload: { dishHandling: "keep_as_manual", revision: await attemptRevision(attemptId) },
  }),
});

const stageReady = async (api, fileId) => {
  const init = await api.init(fileId);
  expect(init.statusCode, init.body).toBe(201);
  const attachmentId = init.json().attachment.id;
  const complete = await api.complete(attachmentId, fileId);
  expect(complete.statusCode, complete.body).toBe(200);
  expect(complete.json().attachment.status).toBe("ready");
  return { attachmentId };
};

async function seedWorld() {
  const passwords = createPasswordService();
  const passwordHash = await passwords.hash("A-secure-pass");
  const encryptionKey = Buffer.from(config.PHONE_ENCRYPTION_KEY_BASE64, "base64");
  const inspectorId = uuidv7();
  await pool.query(`INSERT INTO users (id,username_display,username_normalized,display_name,phone_ciphertext,phone_lookup_hmac,phone_verified_at,password_hash,status)
    VALUES ($1,'InspectorOne','inspectorone','探员',$2,$3,now(),$4,'approved_active')`,
  [inspectorId, encrypt(encryptionKey, normalizePhone("13800000000")), hmac(config.AUTH_TOKEN_HMAC_KEY, normalizePhone("13800000000")), passwordHash]);
  const inspectorRole = await pool.query("SELECT id FROM roles WHERE code='inspector'");
  await pool.query("INSERT INTO user_roles (id,user_id,role_id) VALUES ($1,$2,$3)", [uuidv7(), inspectorId, inspectorRole.rows[0].id]);
  const regionId = uuidv7(); const storeId = uuidv7();
  await pool.query("INSERT INTO regions (id,name,code,level) VALUES ($1,'上海市','310000',1)", [regionId]);
  await pool.query("INSERT INTO stores (id,business_no,name,region_id,address,latitude_gcj02,longitude_gcj02,coordinate_source,location_verified_at,location_verified_by) VALUES ($1,'S-RI','小票重放回归门店',$2,'地址',31.2304,121.4737,'poi',now(),$3)", [storeId, regionId, inspectorId]);
  const templateId = uuidv7(); const versionId = uuidv7();
  await pool.query("INSERT INTO questionnaire_templates (id,name,mode,created_by) VALUES ($1,'小票重放回归问卷','secret',$2)", [templateId, inspectorId]);
  await pool.query("INSERT INTO questionnaire_versions (id,template_id,version_number,status,created_by,published_by,published_at) VALUES ($1,$2,1,'published',$3,$3,now())", [versionId, templateId, inspectorId]);
  const campaignId = uuidv7(); const assignmentId = uuidv7();
  const startsAt = new Date(Date.now() - 60_000); const dueAt = new Date(Date.now() + 3_600_000);
  await pool.query("INSERT INTO audit_campaigns (id,business_no,name,store_id,starts_at,due_at,status,created_by) VALUES ($1,$2,'小票重放回归任务',$3,$4,$5,'published',$6)", [campaignId, `C-RI-${campaignId.slice(24)}`, storeId, startsAt, dueAt, inspectorId]);
  await pool.query(`INSERT INTO audit_assignments (id,business_no,campaign_id,inspector_id,questionnaire_version_id,task_type,starts_at,due_at,budget_limit_cents,receipt_required,status,created_by)
    VALUES ($1,$2,$3,$4,$5,'secret',$6,$7,0,true,'in_progress',$8)`, [assignmentId, `A-RI-${assignmentId.slice(24)}`, campaignId, inspectorId, versionId, startsAt, dueAt, inspectorId]);
  const attemptId = uuidv7();
  await pool.query("INSERT INTO survey_attempts (id,assignment_id,questionnaire_version_id,mode,status) VALUES ($1,$2,$3,'secret','draft')", [attemptId, assignmentId, versionId]);
  return { inspectorId, assignmentId, attemptId };
}

describe.sequential("receipt complete lease and init replay", () => {
  beforeEach(async () => {
    if (!pool) return;
    deletedKeys.length = 0;
    databaseLock = await pool.connect();
    await databaseLock.query("SELECT pg_advisory_lock(hashtext('junde-receipt-init-replay-tests'))");
    await pool.query(`TRUNCATE submission_question_scores, submission_versions, receipt_ocr_candidates, receipt_ocr_jobs, receipt_ocr_job_attachments,
      receipt_ocr_applications, receipt_ocr_summaries, receipt_ocr_lines, receipt_attachments, object_cleanup_jobs, dish_records, other_record_highlight_photos,
      other_record_highlights, other_records, idempotency_keys, audit_logs, question_answer_edit_session_removals, question_evidence_attachments,
      question_answer_edit_sessions, question_answers, survey_attempts, checkin_exemptions, audit_checkins, assignment_dish_requirements,
      audit_assignments, audit_campaigns, question_evidence_requirements, questions, questionnaire_versions, questionnaire_templates,
      question_categories, brands, stores, regions, auth_sessions, password_reset_tokens, phone_verification_challenges, rate_limit_buckets,
      inspector_registrations, user_roles, role_permissions, user_data_scopes, roles, permissions, users RESTART IDENTITY CASCADE`);
    await seedRbac(pool);
    // 全套件约定：凡 TRUNCATE question_categories 的文件都回种规范三分类
    // （survey_attempts.current_category 外键依赖；新套件自治，不给后续套件留残缺状态）。
    await pool.query("INSERT INTO question_categories (id,code,name,sort_order) VALUES ($1,'environment','环境卫生',1),($2,'service','为客服务',2),($3,'product','产品品质',3)", [uuidv7(), uuidv7(), uuidv7()]);
  });
  afterEach(async () => {
    if (!databaseLock) return;
    await databaseLock.query("SELECT pg_advisory_unlock(hashtext('junde-receipt-init-replay-tests'))");
    databaseLock.release();
    databaseLock = null;
  });
  afterAll(async () => { await pool?.end(); });

  test("并发校验中 complete 返回 202 { pending, attachment }；阶段 3 失败释放租约后可再次 complete", async () => {
    const world = await seedWorld();
    const app = buildApp({ config, pool, logger: false, providers, storage });
    const headers = { authorization: `Bearer ${(await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "InspectorOne", password: "A-secure-pass" } })).json().accessToken}` };
    const clientFileId = uuidv7();
    const api = makeApi(app, headers, world.attemptId, clientFileId);
    const init = await api.init();
    expect(init.statusCode, init.body).toBe(201);
    const attachmentId = init.json().attachment.id;

    // 模拟另一请求已进入 verify 租约：当前 complete 必须 202 + 既有 attachment（修复前读 undefined → 500）。
    await pool.query("UPDATE receipt_attachments SET verification_locked_by=gen_random_uuid(),verification_lease_expires_at=now()+INTERVAL '60 seconds' WHERE id=$1", [attachmentId]);
    const pending = await api.complete(attachmentId);
    expect(pending.statusCode, pending.body).toBe(202);
    expect(pending.headers["retry-after"]).toBe("1");
    expect(pending.json().attachment).toMatchObject({ id: attachmentId, status: "uploading" });
    expect(typeof pending.json().revision).toBe("number");

    // 清租约后走阶段 3：哈希不匹配（确定性失败）→ 422，且租约在独立事务被释放。
    await pool.query("UPDATE receipt_attachments SET verification_locked_by=NULL,verification_lease_expires_at=NULL WHERE id=$1", [attachmentId]);
    const mismatch = await api.complete(attachmentId, clientFileId, "b".repeat(64));
    expect(mismatch.statusCode, mismatch.body).toBe(422);
    expect(mismatch.json().error.code).toBe("RECEIPT_HASH_MISMATCH");
    const afterMismatch = await attachmentById(attachmentId);
    expect(afterMismatch.status).toBe("uploading");
    expect(afterMismatch.verification_locked_by).toBeNull();
    expect(afterMismatch.verification_lease_expires_at).toBeNull();

    // 租约已释放：同一附件立即可重试并落 ready（无需等 60 秒，也不会被 202 拦）。
    const retried = await api.complete(attachmentId);
    expect(retried.statusCode, retried.body).toBe(200);
    expect(retried.json().attachment.status).toBe("ready");
    await app.close();
  });

  test("init 重放：ready→409、校验中→409、uploading→重签同 key、failed→换新 key/nonce 并入清理队列", async () => {
    const world = await seedWorld();
    const app = buildApp({ config, pool, logger: false, providers, storage });
    const headers = { authorization: `Bearer ${(await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "InspectorOne", password: "A-secure-pass" } })).json().accessToken}` };
    const readyFileId = uuidv7();
    const api = makeApi(app, headers, world.attemptId, readyFileId);
    const { attachmentId: readyId } = await stageReady(api, readyFileId);
    const readyRow = await attachmentById(readyId);

    // ready 重放：明确 409，绝不重发可写凭据（assertReceiptUploadInit 不再被 null uploadTarget 破坏）。
    const readyReplay = await api.init(readyFileId);
    expect(readyReplay.statusCode, readyReplay.body).toBe(409);
    expect(readyReplay.json().error.code).toBe("RECEIPT_ALREADY_UPLOADED");
    expect(readyReplay.json().uploadTarget).toBeUndefined();
    expect((await attachmentById(readyId)).storage_key).toBe(readyRow.storage_key);

    // 新小票停留在 uploading：无租约时保持重签同 key 的恢复语义。
    const uploadingFileId = uuidv7();
    const uploading = await api.init(uploadingFileId);
    expect(uploading.statusCode, uploading.body).toBe(201);
    const uploadingId = uploading.json().attachment.id;
    const uploadingRow = await attachmentById(uploadingId);
    const resigned = await api.init(uploadingFileId);
    expect(resigned.statusCode, resigned.body).toBe(200);
    expect(resigned.json().uploadTarget.formData.key).toBe(uploadingRow.storage_key);
    expect((await attachmentById(uploadingId)).upload_nonce).toBe(uploadingRow.upload_nonce);

    // 校验中（有效租约）：409 RECEIPT_UPLOAD_IN_PROGRESS，绝不给新的可写目标。
    await pool.query("UPDATE receipt_attachments SET verification_locked_by=gen_random_uuid(),verification_lease_expires_at=now()+INTERVAL '60 seconds' WHERE id=$1", [uploadingId]);
    const inProgress = await api.init(uploadingFileId);
    expect(inProgress.statusCode, inProgress.body).toBe(409);
    expect(inProgress.json().error.code).toBe("RECEIPT_UPLOAD_IN_PROGRESS");
    expect(inProgress.json().uploadTarget).toBeUndefined();

    // failed 复位：换新 storage_key/upload_nonce（旧对象入清理队列），按新 key 重新签发并走通 complete。
    await pool.query("UPDATE receipt_attachments SET status='failed',failure_code='RECEIPT_VERIFY_FAILED',verification_locked_by=NULL,verification_lease_expires_at=NULL WHERE id=$1", [uploadingId]);
    const revived = await api.init(uploadingFileId);
    expect(revived.statusCode, revived.body).toBe(200);
    expect(revived.json().attachment.status).toBe("uploading");
    const revivedRow = await attachmentById(uploadingId);
    expect(revivedRow.storage_key).not.toBe(uploadingRow.storage_key);
    expect(revivedRow.upload_nonce).not.toBe(uploadingRow.upload_nonce);
    expect(revived.json().uploadTarget.formData.key).toBe(revivedRow.storage_key);
    const cleanup = await pool.query("SELECT attachment_id,storage_key,status FROM object_cleanup_jobs WHERE attachment_id=$1", [uploadingId]);
    expect(cleanup.rows).toEqual([{ attachment_id: uploadingId, storage_key: uploadingRow.storage_key, status: "queued" }]);
    const completed = await api.complete(uploadingId, uploadingFileId);
    expect(completed.statusCode, completed.body).toBe(200);
    expect(completed.json().attachment.status).toBe("ready");
    await app.close();
  });

  test("软删小票入 object_cleanup_jobs，worker 按行删除对应对象", async () => {
    const world = await seedWorld();
    const app = buildApp({ config, pool, logger: false, providers, storage });
    const headers = { authorization: `Bearer ${(await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "InspectorOne", password: "A-secure-pass" } })).json().accessToken}` };
    const clientFileId = uuidv7();
    const api = makeApi(app, headers, world.attemptId, clientFileId);
    const { attachmentId } = await stageReady(api, clientFileId);
    const storageKey = (await attachmentById(attachmentId)).storage_key;

    const removed = await api.remove(attachmentId);
    expect(removed.statusCode, removed.body).toBe(200);
    const queued = await pool.query("SELECT attachment_id,storage_key,status FROM object_cleanup_jobs WHERE attachment_id=$1", [attachmentId]);
    expect(queued.rows).toEqual([{ attachment_id: attachmentId, storage_key: storageKey, status: "queued" }]);

    expect(await runObjectCleanupJobs({ pool, cos: storage })).toBe(1);
    expect(deletedKeys).toContain(storageKey);
    const succeeded = await pool.query("SELECT status FROM object_cleanup_jobs WHERE attachment_id=$1", [attachmentId]);
    expect(succeeded.rows[0].status).toBe("succeeded");
    await app.close();
  });

  test("failed 复位后再软删：清理任务行改指当前 key，worker 领取删除真实对象", async () => {
    const world = await seedWorld();
    const app = buildApp({ config, pool, logger: false, providers, storage });
    const headers = { authorization: `Bearer ${(await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "InspectorOne", password: "A-secure-pass" } })).json().accessToken}` };
    const clientFileId = uuidv7();
    const api = makeApi(app, headers, world.attemptId, clientFileId);
    const init = await api.init();
    expect(init.statusCode, init.body).toBe(201);
    const attachmentId = init.json().attachment.id;
    const firstKey = (await attachmentById(attachmentId)).storage_key;

    // failed 复位：旧 key 入队（queued，指向 firstKey）。
    await pool.query("UPDATE receipt_attachments SET status='failed',failure_code='RECEIPT_VERIFY_FAILED',verification_locked_by=NULL,verification_lease_expires_at=NULL WHERE id=$1", [attachmentId]);
    expect((await api.init()).statusCode).toBe(200);
    const secondKey = (await attachmentById(attachmentId)).storage_key;
    expect(secondKey).not.toBe(firstKey);
    expect((await pool.query("SELECT storage_key,status FROM object_cleanup_jobs WHERE attachment_id=$1", [attachmentId])).rows).toEqual([{ storage_key: firstKey, status: "queued" }]);

    // 重传 ready 后软删：第二次入队必须 upsert 指向当前 key（DO NOTHING 会把 secondKey 静默吞掉而永久泄漏）。
    expect((await api.complete(attachmentId, clientFileId)).statusCode).toBe(200);
    expect((await api.remove(attachmentId)).statusCode).toBe(200);
    expect((await pool.query("SELECT storage_key,status FROM object_cleanup_jobs WHERE attachment_id=$1", [attachmentId])).rows).toEqual([{ storage_key: secondKey, status: "queued" }]);

    // worker 领取并按当前 key 删除。
    expect(await runObjectCleanupJobs({ pool, cos: storage })).toBe(1);
    expect(deletedKeys).toEqual([secondKey]);
    expect((await pool.query("SELECT storage_key,status FROM object_cleanup_jobs WHERE attachment_id=$1", [attachmentId])).rows).toEqual([{ storage_key: secondKey, status: "succeeded" }]);
    await app.close();
  });
});
