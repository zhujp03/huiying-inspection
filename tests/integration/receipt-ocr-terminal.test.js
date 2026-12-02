// OCR 队列边界与终态回归（2026-12，真实 PostgreSQL junde_test_w3 + worker 真实代码路径）：
//   1) oldestQueuedAgeSeconds 必须是数字（对 PostgresInterval 直接 Number 恒为 NaN）；
//   2) 处理中被取消（cancellation_requested_at）不得计入 lostLease；
//   3) 数据库校验（SQLSTATE 22/23）属永久错误：job 直接 failed，不再消耗付费 OCR 重试；
//   4) 可重试错误仍回到 queued 并保留 completed_at=NULL 的既有语义。
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { seedRbac } from "../../db/seeds/rbac.mjs";
import { uuidv7 } from "../../apps/api/src/ids.js";
import { runReceiptOcrJobs } from "../../apps/worker/src/receipt-ocr.js";

import { assertIntegrationTestDatabase } from "../helpers/test-database-guard.mjs";

// 集成测试会清空业务表：误指向开发库时立即失败而不是清空数据。
assertIntegrationTestDatabase();

const connectionString = process.env.DATABASE_URL;
const test = connectionString ? it : it.skip;
const pool = connectionString ? new pg.Pool({ connectionString, max: 10 }) : null;
let databaseLock = null;

const SHA = "c".repeat(64);
const ocrLines = [{ text: "宫保鸡丁 x1 38.00", confidence: 0.95, boundingBox: [[0, 0], [1, 1]] }];
const cos = { readObject: async () => Buffer.from("receipt-bytes") };

async function seedAttempt() {
  const userId = uuidv7();
  await pool.query("INSERT INTO users (id,username_display,username_normalized,display_name,phone_ciphertext,phone_lookup_hmac,password_hash,status) VALUES ($1,'OcrWorker','ocrworker','OCR 边界用户','cipher','lookup','hash','pending_approval')", [userId]);
  const regionId = uuidv7(); const storeId = uuidv7();
  await pool.query("INSERT INTO regions (id,name,code,level) VALUES ($1,'上海市','310000',1)", [regionId]);
  await pool.query("INSERT INTO stores (id,business_no,name,region_id,address,latitude_gcj02,longitude_gcj02,coordinate_source,location_verified_at,location_verified_by) VALUES ($1,'S-OW3','OCR 边界门店',$2,'地址',31.2304,121.4737,'poi',now(),$3)", [storeId, regionId, userId]);
  const templateId = uuidv7(); const versionId = uuidv7();
  await pool.query("INSERT INTO questionnaire_templates (id,name,mode,created_by) VALUES ($1,'OCR 边界问卷','secret',$2)", [templateId, userId]);
  await pool.query("INSERT INTO questionnaire_versions (id,template_id,version_number,status,created_by,published_by,published_at) VALUES ($1,$2,1,'published',$3,$3,now())", [versionId, templateId, userId]);
  const campaignId = uuidv7(); const assignmentId = uuidv7();
  await pool.query("INSERT INTO audit_campaigns (id,business_no,name,store_id,starts_at,due_at,status,created_by) VALUES ($1,$2,'OCR 边界任务',$3,now()-interval '2 hours',now()+interval '1 hour','published',$4)", [campaignId, `C-OW3-${campaignId.slice(24)}`, storeId, userId]);
  await pool.query("INSERT INTO audit_assignments (id,business_no,campaign_id,inspector_id,questionnaire_version_id,task_type,starts_at,due_at,budget_limit_cents,status,created_by) VALUES ($1,$2,$3,$4,$5,'secret',now()-interval '2 hours',now()+interval '1 hour',0,'in_progress',$4)", [assignmentId, `A-OW3-${assignmentId.slice(24)}`, campaignId, userId, versionId]);
  const attemptId = uuidv7();
  await pool.query("INSERT INTO survey_attempts (id,assignment_id,questionnaire_version_id,mode,status) VALUES ($1,$2,$3,'secret','draft')", [attemptId, assignmentId, versionId]);
  return { userId, attemptId };
}

async function seedReadyAttachment(attemptId, userId) {
  const attachmentId = uuidv7();
  await pool.query(`INSERT INTO receipt_attachments (id,attempt_id,client_file_id,display_order,storage_key,upload_nonce,declared_content_type,declared_size_bytes,original_file_name,mime_type,size_bytes,sha256,status,created_by,verified_at)
    VALUES ($1,$2,$3,1,$4,$5,'image/jpeg',2048,'receipt.jpg','image/jpeg',2048,$6,'ready',$7,now())`,
  [attachmentId, attemptId, uuidv7(), `attempts/${attemptId}/receipts/${uuidv7()}/receipt.jpg`, uuidv7(), SHA, userId]);
  return attachmentId;
}

async function seedJob(attemptId, { attachmentIds = [], createdAt = null, nextAttemptAt = null, maxAttempts = 3 } = {}) {
  const jobId = uuidv7();
  await pool.query(`INSERT INTO receipt_ocr_jobs (id,attempt_id,status,provider,model_version,parser_version,input_hash,request_idempotency_key,request_hash,max_attempts,next_attempt_at,created_at)
    VALUES ($1,$2,'queued','paddleocr','PP-OCRv6_small','receipt-parser-v1',$3,$4,$5,$6,COALESCE($7::timestamptz,now()),COALESCE($8::timestamptz,now()))`,
  [jobId, attemptId, "a".repeat(64), uuidv7(), "b".repeat(64), maxAttempts, nextAttemptAt, createdAt]);
  for (const [index, attachmentId] of attachmentIds.entries()) {
    await pool.query("INSERT INTO receipt_ocr_job_attachments (job_id,attachment_id,attempt_id,display_order,sha256_snapshot) VALUES ($1,$2,$3,$4,$5)", [jobId, attachmentId, attemptId, index + 1, SHA]);
  }
  return jobId;
}

const jobRow = async (jobId) => (await pool.query("SELECT * FROM receipt_ocr_jobs WHERE id=$1", [jobId])).rows[0];

// 只在候选落库处注入一次真实 SQLSTATE（CHECK/数值越界）：其余 SQL 全部走真实连接。
const failingCandidateInsertPool = () => {
  let injected = false;
  return {
    connect: async () => {
      const client = await pool.connect();
      return {
        query: async (text, params) => {
          if (!injected && typeof text === "string" && text.includes("INSERT INTO receipt_ocr_candidates")) {
            injected = true;
            throw Object.assign(new Error("new row for relation \"receipt_ocr_candidates\" violates check constraint"), { code: "23514" });
          }
          return client.query(text, params);
        },
        release: () => client.release(),
      };
    },
    query: (text, params) => pool.query(text, params),
  };
};

describe.sequential("receipt OCR job terminal boundaries", () => {
  beforeEach(async () => {
    if (!pool) return;
    databaseLock = await pool.connect();
    await databaseLock.query("SELECT pg_advisory_lock(hashtext('junde-receipt-ocr-terminal-tests'))");
    // question_categories 不在清理范围：保留共享库的三分类基线给其他套件。
    await pool.query(`TRUNCATE submission_question_scores, submission_versions, receipt_ocr_candidates, receipt_ocr_jobs, receipt_ocr_job_attachments,
      receipt_ocr_applications, receipt_ocr_summaries, receipt_ocr_lines, receipt_attachments, object_cleanup_jobs, dish_records, other_record_highlight_photos,
      other_record_highlights, other_records, idempotency_keys, audit_logs, question_answer_edit_session_removals, question_evidence_attachments,
      question_answer_edit_sessions, question_answers, survey_attempts, checkin_exemptions, audit_checkins, assignment_dish_requirements,
      audit_assignments, audit_campaigns, question_evidence_requirements, questions, questionnaire_versions, questionnaire_templates,
      brands, stores, regions, auth_sessions, password_reset_tokens, phone_verification_challenges, rate_limit_buckets,
      inspector_registrations, user_roles, role_permissions, user_data_scopes, roles, permissions, users RESTART IDENTITY CASCADE`);
    await seedRbac(pool);
  });
  afterEach(async () => {
    if (!databaseLock) return;
    await databaseLock.query("SELECT pg_advisory_unlock(hashtext('junde-receipt-ocr-terminal-tests'))");
    databaseLock.release();
    databaseLock = null;
  });
  afterAll(async () => { await pool?.end(); });

  test("reports oldestQueuedAgeSeconds as a finite number: 0 when idle and positive with a queued job", async () => {
    const idle = await runReceiptOcrJobs({ pool, cos, ocr: { recognize: async () => ocrLines } });
    expect(idle.queuedCount).toBe(0);
    expect(idle.oldestQueuedAgeSeconds).toBe(0);

    const { attemptId } = await seedAttempt();
    await seedJob(attemptId, { createdAt: new Date(Date.now() - 90_000), nextAttemptAt: new Date(Date.now() + 3_600_000) });
    const queued = await runReceiptOcrJobs({ pool, cos, ocr: { recognize: async () => ocrLines } });
    expect(queued.claimed).toBe(0);
    expect(queued.queuedCount).toBe(1);
    expect(Number.isFinite(queued.oldestQueuedAgeSeconds)).toBe(true);
    expect(queued.oldestQueuedAgeSeconds).toBeGreaterThan(0);
    expect(queued.oldestQueuedAgeSeconds).toBeLessThan(600);
  });

  test("a job cancelled while processing counts as cancelled, never as a lost lease", async () => {
    const { userId, attemptId } = await seedAttempt();
    const attachmentId = await seedReadyAttachment(attemptId, userId);
    const jobId = await seedJob(attemptId, { attachmentIds: [attachmentId] });
    const ocr = {
      recognize: async () => {
        // 用户在处理中取消：persistResult 会看到 cancellation_requested_at。
        await pool.query("UPDATE receipt_ocr_jobs SET cancellation_requested_at=now() WHERE id=$1", [jobId]);
        return ocrLines;
      },
    };
    const outcome = await runReceiptOcrJobs({ pool, cos, ocr });
    expect(outcome).toMatchObject({ claimed: 1, cancelled: 1, lostLease: 0 });
    expect(await jobRow(jobId)).toMatchObject({ status: "cancelled", locked_by: null });
  });

  test("a database validation error is terminal: failed at once and never retried with a fresh attempt", async () => {
    const { userId, attemptId } = await seedAttempt();
    const attachmentId = await seedReadyAttachment(attemptId, userId);
    const jobId = await seedJob(attemptId, { attachmentIds: [attachmentId] });
    const first = await runReceiptOcrJobs({ pool: failingCandidateInsertPool(), cos, ocr: { recognize: async () => ocrLines } });
    expect(first).toMatchObject({ claimed: 1, failed: 1, retried: 0 });

    const failedRow = await jobRow(jobId);
    expect(failedRow).toMatchObject({ status: "failed", failure_code: "23514", max_attempts: 3 });
    expect(failedRow.completed_at).not.toBeNull();
    expect(failedRow.locked_by).toBeNull();

    const second = await runReceiptOcrJobs({ pool, cos, ocr: { recognize: async () => ocrLines } });
    expect(second.claimed).toBe(0);
    expect(Number((await jobRow(jobId)).attempt_count)).toBe(Number(failedRow.attempt_count));
  });

  test("retryable OCR errors keep the queue and attempt semantics unchanged", async () => {
    const { userId, attemptId } = await seedAttempt();
    const attachmentId = await seedReadyAttachment(attemptId, userId);
    const jobId = await seedJob(attemptId, { attachmentIds: [attachmentId] });
    const ocr = { recognize: async () => { throw Object.assign(new Error("sidecar down"), { code: "OCR_UNAVAILABLE" }); } };
    const outcome = await runReceiptOcrJobs({ pool, cos, ocr });
    expect(outcome).toMatchObject({ claimed: 1, retried: 1, failed: 0 });
    const row = await jobRow(jobId);
    expect(row.status).toBe("queued");
    expect(row.completed_at).toBeNull();
    expect(Number(row.attempt_count)).toBe(1);
  });
});
