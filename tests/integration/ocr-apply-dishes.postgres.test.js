import { createHash } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { buildApp } from "../../apps/api/src/app.js";
import { createPasswordService } from "../../apps/api/src/auth/passwords.js";
import { encrypt, hmac, normalizePhone } from "../../apps/api/src/auth/crypto.js";
import { seedRbac } from "../../db/seeds/rbac.mjs";
import { uuidv7 } from "../../apps/api/src/ids.js";
import { runReceiptOcrJobs } from "../../apps/worker/src/receipt-ocr.js";
import { assertIntegrationTestDatabase } from "../helpers/test-database-guard.mjs";

// OCR 去重/应用与菜品保存守卫回归（2026-12，真实 PostgreSQL junde_test_t5 + 存储/OCR 替身）：
//   1) 同图同任务命中 failed/cancelled 任务时可重排并被 worker 重新识别（不被 input_hash 唯一槽锁死）；
//   2) apply 换幂等键重复调用按已应用幂等成功返回（不撞 UNIQUE(attempt_id,job_id) 裸 500）；
//   3) manually_modified=true 的必点菜不被 OCR 结果覆盖；
//   4) PUT /dishes：重复 ID / 跨尝试 ID 非 500；未变更字段不置 manually_modified；source='ocr' 保留。

assertIntegrationTestDatabase();

const connectionString = process.env.DATABASE_URL;
const test = connectionString ? it : it.skip;
const pool = connectionString ? new pg.Pool({ connectionString, max: 10 }) : null;
let databaseLock = null;
const config = {
  NODE_ENV: "test", AUTH_HASH_MAX_CONCURRENCY: 2, AUTH_HASH_MAX_QUEUE: 8,
  AUTH_TOKEN_HMAC_KEY: "auth-test-key-auth-test-key-auth-test-key", PHONE_ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 7).toString("base64"),
  OCR_PROVIDER: "paddle", OCR_MODEL_VERSION: "PP-OCRv6_small", OCR_PARSER_VERSION: "receipt-parser-v1",
};
const providers = { verifyCaptcha: async () => true, sendSms: async () => ({ messageId: "test-message" }) };
const keySha256 = (key) => createHash("sha256").update(String(key)).digest("hex");
const storage = {
  newObjectSuffix: () => "ocr-object",
  createPostTarget: ({ key }) => ({ method: "POST", url: "https://private.example.test", fileFieldName: "file", formData: { key }, expiresAt: new Date(Date.now() + 60_000).toISOString() }),
  verifyObject: async ({ key, expectedSizeBytes }) => ({ sizeBytes: expectedSizeBytes, mimeType: "image/jpeg", sha256: keySha256(key), storageVersionId: "version-one", durationSeconds: null }),
  createPreviewUrl: async (key) => ({ url: `https://preview.example.test/${encodeURIComponent(key)}?sig=1`, expiresAt: new Date(Date.now() + 60_000).toISOString() }),
  readObject: async () => Buffer.from("receipt-bytes"),
};
const ocrLines = [{ text: "招牌菜 1x12.34 12.34", confidence: 0.91, boundingBox: [[0, 0], [1, 1]] }];

const attemptRevision = async (attemptId) => Number((await pool.query("SELECT revision FROM survey_attempts WHERE id=$1", [attemptId])).rows[0].revision);
const dishRow = async (attemptId, dishId) => (await pool.query("SELECT * FROM dish_records WHERE attempt_id=$1 AND id=$2", [attemptId, dishId])).rows[0];
// 请求体按服务端行还原（未改动的保存必须逐字段相等，PUT 才会判定「无实际变更」）。
const dishPayload = (row, overrides = {}) => ({
  id: row.id, requirementId: row.requirement_id, plannedName: row.planned_name, actualName: row.actual_name,
  quantity: Number(row.quantity || row.planned_quantity || 1), unitPriceCents: row.unit_price_cents, lineTotalCents: row.line_total_cents,
  fulfillmentStatus: row.fulfillment_status, substitutionReason: row.substitution_reason, unavailableReason: row.unavailable_reason,
  evaluation: row.evaluation, fullySatisfied: row.fully_satisfied, source: row.source, manuallyModified: row.manually_modified,
  priceDerived: row.price_derived, reviewFields: row.review_fields || [], ...overrides,
});

async function addAttempt(inspectorId, versionId, storeId, tag) {
  const campaignId = uuidv7(); const assignmentId = uuidv7();
  const startsAt = new Date(Date.now() - 60_000); const dueAt = new Date(Date.now() + 3_600_000);
  await pool.query("INSERT INTO audit_campaigns (id,business_no,name,store_id,starts_at,due_at,status,created_by) VALUES ($1,$2,$3,$4,$5,$6,'published',$7)", [campaignId, `C-OC-${tag}-${campaignId.slice(24)}`, `OCR 回归任务 ${tag}`, storeId, startsAt, dueAt, inspectorId]);
  await pool.query(`INSERT INTO audit_assignments (id,business_no,campaign_id,inspector_id,questionnaire_version_id,task_type,starts_at,due_at,budget_limit_cents,status,created_by)
    VALUES ($1,$2,$3,$4,$5,'secret',$6,$7,0,'in_progress',$8)`, [assignmentId, `A-OC-${tag}-${assignmentId.slice(24)}`, campaignId, inspectorId, versionId, startsAt, dueAt, inspectorId]);
  const attemptId = uuidv7();
  await pool.query("INSERT INTO survey_attempts (id,assignment_id,questionnaire_version_id,mode,status) VALUES ($1,$2,$3,'secret','draft')", [attemptId, assignmentId, versionId]);
  return { assignmentId, attemptId };
}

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
  await pool.query("INSERT INTO stores (id,business_no,name,region_id,address,latitude_gcj02,longitude_gcj02,coordinate_source,location_verified_at,location_verified_by) VALUES ($1,'S-OC','OCR 回归门店',$2,'地址',31.2304,121.4737,'poi',now(),$3)", [storeId, regionId, inspectorId]);
  const templateId = uuidv7(); const versionId = uuidv7();
  await pool.query("INSERT INTO questionnaire_templates (id,name,mode,created_by) VALUES ($1,'OCR 回归问卷','secret',$2)", [templateId, inspectorId]);
  await pool.query("INSERT INTO questionnaire_versions (id,template_id,version_number,status,created_by,published_by,published_at) VALUES ($1,$2,1,'published',$3,$3,now())", [versionId, templateId, inspectorId]);
  const { assignmentId, attemptId } = await addAttempt(inspectorId, versionId, storeId, "main");
  // 必点菜要求 + 已被人工改过的行（apply 绝不允许覆盖）。
  const requirementId = uuidv7(); const requiredDishId = uuidv7();
  await pool.query("INSERT INTO assignment_dish_requirements (id,assignment_id,planned_name,quantity,required,allow_substitution,sort_order) VALUES ($1,$2,'招牌菜',1,true,false,1)", [requirementId, assignmentId]);
  await pool.query(`INSERT INTO dish_records (id,attempt_id,assignment_id,requirement_id,sort_order,planned_name,planned_quantity,actual_name,quantity,required_snapshot,fulfillment_status,fully_satisfied,source,manually_modified,evaluation)
    VALUES ($1,$2,$3,$4,1,'招牌菜',1,'人工改名',2,true,'ordered',false,'manual',true,'不错')`, [requiredDishId, attemptId, assignmentId, requirementId]);
  return { inspectorId, assignmentId, attemptId, versionId, storeId, requirementId, requiredDishId };
}

const makeReceiptApi = (app, headers, attemptId) => ({
  init: async (clientFileId) => app.inject({
    method: "POST", url: `/api/questionnaires/secret/drafts/${attemptId}/receipt-attachments/uploads`, headers,
    payload: { fileMeta: { clientFileId, fileName: "receipt.jpg", mimeType: "image/jpeg", sizeBytes: 2048, sha256: "a".repeat(64) }, revision: await attemptRevision(attemptId) },
  }),
  complete: async (attachmentId, clientFileId, storageKey) => app.inject({
    method: "POST", url: `/api/questionnaires/secret/drafts/${attemptId}/receipt-attachments/${attachmentId}/complete`, headers,
    payload: { fileMeta: { clientFileId, fileName: "receipt.jpg", mimeType: "image/jpeg", sizeBytes: 2048, sha256: keySha256(storageKey) }, revision: await attemptRevision(attemptId) },
  }),
  createOcrJob: async (attachmentIds, idempotencyKey) => app.inject({
    method: "POST", url: `/api/questionnaires/secret/drafts/${attemptId}/receipt-ocr-jobs`, headers,
    payload: { attachmentIds, idempotencyKey, revision: await attemptRevision(attemptId) },
  }),
  apply: async (jobId, idempotencyKey) => app.inject({
    method: "POST", url: `/api/questionnaires/secret/drafts/${attemptId}/receipt-ocr-jobs/${jobId}/apply`, headers,
    payload: { idempotencyKey, revision: await attemptRevision(attemptId) },
  }),
  saveDishes: async (dishes) => app.inject({
    method: "PUT", url: `/api/questionnaires/secret/drafts/${attemptId}/dishes`, headers,
    payload: { dishes, revision: await attemptRevision(attemptId) },
  }),
});

async function stageReadyReceipt(api) {
  const clientFileId = uuidv7();
  const init = await api.init(clientFileId);
  expect(init.statusCode, init.body).toBe(201);
  const attachmentId = init.json().attachment.id;
  const storageKey = (await pool.query("SELECT storage_key FROM receipt_attachments WHERE id=$1", [attachmentId])).rows[0].storage_key;
  const complete = await api.complete(attachmentId, clientFileId, storageKey);
  expect(complete.statusCode, complete.body).toBe(200);
  return { attachmentId, storageKey };
}

describe.sequential("receipt OCR dedupe/apply and dish save guards", () => {
  beforeEach(async () => {
    if (!pool) return;
    databaseLock = await pool.connect();
    await databaseLock.query("SELECT pg_advisory_lock(hashtext('junde-ocr-apply-dishes-tests'))");
    await pool.query(`TRUNCATE submission_question_scores, submission_versions, receipt_ocr_candidates, receipt_ocr_jobs, receipt_ocr_job_attachments,
      receipt_ocr_applications, receipt_ocr_summaries, receipt_ocr_lines, receipt_attachments, object_cleanup_jobs, dish_records, other_record_highlight_photos,
      other_record_highlights, other_records, idempotency_keys, audit_logs, question_answer_edit_session_removals, question_evidence_attachments,
      question_answer_edit_sessions, question_answers, survey_attempts, checkin_exemptions, audit_checkins, assignment_dish_requirements,
      audit_assignments, audit_campaigns, question_evidence_requirements, questions, questionnaire_versions, questionnaire_templates,
      question_categories, brands, stores, regions, auth_sessions, password_reset_tokens, phone_verification_challenges, rate_limit_buckets,
      inspector_registrations, user_roles, role_permissions, user_data_scopes, roles, permissions, users RESTART IDENTITY CASCADE`);
    await seedRbac(pool);
    // survey_attempts.current_category 有 FK：环境/服务/产品三分类是问卷基线。
    await pool.query("INSERT INTO question_categories (id,code,name,sort_order) VALUES ($1,'environment','环境卫生',1),($2,'service','为客服务',2),($3,'product','产品品质',3)", [uuidv7(), uuidv7(), uuidv7()]);
  });
  afterEach(async () => {
    if (!databaseLock) return;
    await databaseLock.query("SELECT pg_advisory_unlock(hashtext('junde-ocr-apply-dishes-tests'))");
    databaseLock.release();
    databaseLock = null;
  });
  afterAll(async () => { await pool?.end(); });

  test("同图命中 failed/cancelled 任务可重排并被 worker 重新识别；queued 命中去重不变", async () => {
    const world = await seedWorld();
    const app = buildApp({ config, pool, logger: false, providers, storage });
    const headers = { authorization: `Bearer ${(await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "InspectorOne", password: "A-secure-pass" } })).json().accessToken}` };
    const api = makeReceiptApi(app, headers, world.attemptId);
    const { attachmentId } = await stageReadyReceipt(api);

    const created = await api.createOcrJob([attachmentId], uuidv7());
    expect(created.statusCode, created.body).toBe(201);
    const jobId = created.json().id;
    expect(created.json().status).toBe("queued");
    // 同图同任务仍处 queued：维持既有幂等去重（同 job、200）。
    const dedupe = await api.createOcrJob([attachmentId], uuidv7());
    expect(dedupe.statusCode, dedupe.body).toBe(200);
    expect(dedupe.json().id).toBe(jobId);

    // worker 失败后的任务：不再被 input_hash 唯一槽永久锁死——清掉残留行并重排同一任务。
    await pool.query("UPDATE receipt_ocr_jobs SET status='failed',completed_at=now(),failure_code='OCR_FAILED' WHERE id=$1", [jobId]);
    await pool.query(`INSERT INTO receipt_ocr_lines (id,job_id,attachment_id,page_order,line_order,text,confidence) VALUES ($1,$2,$3,1,1,'stale',0.5)`, [uuidv7(), jobId, attachmentId]);
    const requeued = await api.createOcrJob([attachmentId], uuidv7());
    expect(requeued.statusCode, requeued.body).toBe(200);
    expect(requeued.json()).toMatchObject({ id: jobId, status: "queued" });
    expect((await pool.query("SELECT attempt_count,completed_at,failure_code FROM receipt_ocr_jobs WHERE id=$1", [jobId])).rows[0]).toMatchObject({ attempt_count: 0, completed_at: null, failure_code: null });
    expect((await pool.query("SELECT count(*)::int n FROM receipt_ocr_lines WHERE job_id=$1", [jobId])).rows[0].n).toBe(0);

    // worker 真实领取并重新识别（残留行未清会撞 UNIQUE(job_id,attachment_id,page_order,line_order)）。
    expect(await runReceiptOcrJobs({ pool, cos: storage, ocr: { recognize: async () => ocrLines } })).toMatchObject({ claimed: 1, completed: 1 });
    expect((await pool.query("SELECT status FROM receipt_ocr_jobs WHERE id=$1", [jobId])).rows[0].status).toBe("succeeded");
    expect((await pool.query("SELECT count(*)::int n FROM receipt_ocr_candidates WHERE job_id=$1", [jobId])).rows[0].n).toBe(1);

    // cancelled 命中同样可重排（重置 completed_at/locked 等状态后可再次领取）。
    await pool.query("UPDATE receipt_ocr_jobs SET status='cancelled',completed_at=now() WHERE id=$1", [jobId]);
    const requeuedAgain = await api.createOcrJob([attachmentId], uuidv7());
    expect(requeuedAgain.statusCode, requeuedAgain.body).toBe(200);
    expect(requeuedAgain.json()).toMatchObject({ id: jobId, status: "queued" });
    expect(await runReceiptOcrJobs({ pool, cos: storage, ocr: { recognize: async () => ocrLines } })).toMatchObject({ claimed: 1, completed: 1 });
    await app.close();
  });

  test("apply 换幂等键重复调用不 500；manually_modified 必点菜不被 OCR 覆盖", async () => {
    const world = await seedWorld();
    const app = buildApp({ config, pool, logger: false, providers, storage });
    const headers = { authorization: `Bearer ${(await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "InspectorOne", password: "A-secure-pass" } })).json().accessToken}` };
    const api = makeReceiptApi(app, headers, world.attemptId);
    const { attachmentId } = await stageReadyReceipt(api);
    const created = await api.createOcrJob([attachmentId], uuidv7());
    expect(created.statusCode, created.body).toBe(201);
    const jobId = created.json().id;
    // 直接落「识别完成 + 候选」状态（worker 识别链路由上一用例覆盖）。
    await pool.query("UPDATE receipt_ocr_jobs SET status='succeeded',completed_at=now() WHERE id=$1", [jobId]);
    await pool.query(`INSERT INTO receipt_ocr_candidates (id,job_id,attachment_id,raw_name,normalized_name,quantity,unit_price_cents,line_total_cents,name_confidence,source_text,sort_order,status) VALUES
      ($1,$2,$3,'招牌菜','招牌菜',1,1234,1234,0.9,'招牌菜 1x12.34 12.34',1,'proposed'),
      ($4,$2,$3,'赠饮','赠饮',1,0,0,0.9,'赠饮 1x0 0',2,'proposed')`, [uuidv7(), jobId, attachmentId, uuidv7()]);

    const applied = await api.apply(jobId, uuidv7());
    expect(applied.statusCode, applied.body).toBe(200);
    // 人工改过的必点菜原样保留（OCR 不覆盖 actual/quantity/manually_modified）。
    const protectedRow = await dishRow(world.attemptId, world.requiredDishId);
    expect(protectedRow).toMatchObject({ actual_name: "人工改名", quantity: 2, manually_modified: true, source: "manual" });
    // 额外菜品按 OCR 候选新建。
    const extras = (await pool.query("SELECT actual_name,source,fulfillment_status FROM dish_records WHERE attempt_id=$1 AND requirement_id IS NULL", [world.attemptId])).rows;
    expect(extras).toEqual([{ actual_name: "赠饮", source: "ocr", fulfillment_status: "extra" }]);
    const firstRevision = Number(applied.json().revision);

    // 换幂等键重复 apply：命中 (attempt_id,job_id) 唯一行之前先按「已应用」幂等成功，绝不 23505 裸 500。
    const replay = await api.apply(jobId, uuidv7());
    expect(replay.statusCode, replay.body).toBe(200);
    expect(Number(replay.json().revision)).toBe(firstRevision);
    expect((await pool.query("SELECT count(*)::int n FROM dish_records WHERE attempt_id=$1 AND requirement_id IS NULL", [world.attemptId])).rows[0].n).toBe(1);
    await app.close();
  });

  test("PUT /dishes：重复/跨尝试 ID 非 500；未变更不置 manually_modified；source='ocr' 保留", async () => {
    const world = await seedWorld();
    const app = buildApp({ config, pool, logger: false, providers, storage });
    const headers = { authorization: `Bearer ${(await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "InspectorOne", password: "A-secure-pass" } })).json().accessToken}` };
    const api = makeReceiptApi(app, headers, world.attemptId);
    const assignmentId = (await pool.query("SELECT assignment_id FROM survey_attempts WHERE id=$1", [world.attemptId])).rows[0].assignment_id;
    const extraId = uuidv7();
    await pool.query(`INSERT INTO dish_records (id,attempt_id,assignment_id,sort_order,actual_name,quantity,unit_price_cents,line_total_cents,fulfillment_status,fully_satisfied,source,manually_modified,evaluation,review_fields)
      VALUES ($1,$2,$3,2,'赠饮',1,0,0,'extra',false,'ocr',false,'好','[]'::jsonb)`, [extraId, world.attemptId, assignmentId]);
    const requiredRow = await dishRow(world.attemptId, world.requiredDishId);
    const extraRow = await dishRow(world.attemptId, extraId);

    // 原样回放：无字段实际变化 → 不置 manually_modified，source='ocr' 保留（删小票联动仍可识别）。
    const unchanged = await api.saveDishes([dishPayload(requiredRow), dishPayload(extraRow)]);
    expect(unchanged.statusCode, unchanged.body).toBe(200);
    expect(await dishRow(world.attemptId, extraId)).toMatchObject({ actual_name: "赠饮", manually_modified: false, source: "ocr" });

    // 真实变更 → manually_modified=true，source 仍保留 ocr。
    const changed = await api.saveDishes([dishPayload(requiredRow), dishPayload(extraRow, { actualName: "赠饮（大）" })]);
    expect(changed.statusCode, changed.body).toBe(200);
    expect(await dishRow(world.attemptId, extraId)).toMatchObject({ actual_name: "赠饮（大）", manually_modified: true, source: "ocr" });

    // 重复 ID：先校验 → 422，绝不撞主键 500。
    const duplicated = await api.saveDishes([dishPayload(requiredRow), dishPayload(requiredRow)]);
    expect(duplicated.statusCode, duplicated.body).toBe(422);
    expect(duplicated.json().error.code).toBe("DISH_INVALID");

    // 跨尝试 ID：先校验 → 409，绝不撞主键 500。
    const other = await addAttempt(world.inspectorId, world.versionId, world.storeId, "other");
    const foreignId = uuidv7();
    await pool.query(`INSERT INTO dish_records (id,attempt_id,assignment_id,sort_order,actual_name,quantity,unit_price_cents,line_total_cents,fulfillment_status,fully_satisfied,source,manually_modified,evaluation,review_fields)
      VALUES ($1,$2,$3,1,'外人菜',1,0,0,'extra',false,'manual',true,'好','[]'::jsonb)`, [foreignId, other.attemptId, other.assignmentId]);
    const crossAttempt = await api.saveDishes([dishPayload(requiredRow), dishPayload(extraRow, { actualName: "赠饮（大）" }), dishPayload({ id: foreignId, requirement_id: null, planned_name: null, actual_name: "外人菜", quantity: 1, unit_price_cents: 0, line_total_cents: 0, fulfillment_status: "extra", fully_satisfied: false, source: "manual", manually_modified: true, price_derived: false, evaluation: "好", review_fields: [] })]);
    expect(crossAttempt.statusCode, crossAttempt.body).toBe(409);
    expect(crossAttempt.json().error.code).toBe("DISH_SNAPSHOT_CONFLICT");
    expect((await pool.query("SELECT actual_name FROM dish_records WHERE id=$1", [foreignId])).rows[0].actual_name).toBe("外人菜");
    await app.close();
  });
});
