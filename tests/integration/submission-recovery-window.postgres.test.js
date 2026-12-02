import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { uuidv7 } from "../../apps/api/src/ids.js";
import { recoverStaleSubmissions } from "../../apps/worker/src/submission-recovery.js";

import { assertIntegrationTestDatabase } from "../helpers/test-database-guard.mjs";

// 集成测试会清空业务表：误指向开发库时立即失败而不是清空数据。
assertIntegrationTestDatabase();

const connectionString = process.env.DATABASE_URL;
const test = connectionString ? it : it.skip;
const pool = connectionString ? new pg.Pool({ connectionString, max: 10 }) : null;
let databaseLock = null;

// 最小业务上游：用户 → 区域 → 门店 → 问卷版本 → 任务 → 指派 → 提交中的 attempt。
async function seedSubmittingAttempt() {
  const suffix = uuidv7();
  const userId = uuidv7();
  const provinceId = uuidv7();
  const cityId = uuidv7();
  const regionId = uuidv7();
  const storeId = uuidv7();
  const templateId = uuidv7();
  const versionId = uuidv7();
  const campaignId = uuidv7();
  const assignmentId = uuidv7();
  const attemptId = uuidv7();
  const token = uuidv7();
  await pool.query("INSERT INTO users (id,username_display,username_normalized,display_name,phone_ciphertext,phone_lookup_hmac,phone_verified_at,password_hash,status) VALUES ($1,'RecoveryUser',$2,'恢复测试用户','cipher',$3,now(),'hash','approved_active')", [userId, `recovery-${suffix}`, `recovery-hmac-${suffix}`]);
  await pool.query("INSERT INTO regions (id,name,code,level) VALUES ($1,'上海市',$2,1)", [provinceId, `310000-${suffix}`]);
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,'市辖区',$2,$3,2)", [cityId, `310100-${suffix}`, provinceId]);
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,'静安区',$2,$3,3)", [regionId, `310106-${suffix}`, cityId]);
  await pool.query("INSERT INTO stores (id,business_no,name,region_id,address,latitude_gcj02,longitude_gcj02,coordinate_source,location_verified_at,location_verified_by) VALUES ($1,$2,'恢复测试门店',$3,'测试地址',31.2304,121.4737,'poi',now(),$4)", [storeId, `S-REC-${suffix}`, regionId, userId]);
  await pool.query("INSERT INTO questionnaire_templates (id,name,mode,created_by) VALUES ($1,'恢复测试题库','secret',$2)", [templateId, userId]);
  await pool.query("INSERT INTO questionnaire_versions (id,template_id,version_number,status,created_by) VALUES ($1,$2,1,'draft',$3)", [versionId, templateId, userId]);
  await pool.query("INSERT INTO audit_campaigns (id,business_no,name,store_id,starts_at,due_at,questionnaire_deadline_at,status,created_by) VALUES ($1,$2,'恢复测试任务',$3,now()-interval '1 hour',now()+interval '1 hour',now()+interval '2 hours','draft',$4)", [campaignId, `C-REC-${suffix}`, storeId, userId]);
  await pool.query("INSERT INTO audit_assignments (id,business_no,campaign_id,inspector_id,questionnaire_version_id,task_type,starts_at,due_at,questionnaire_deadline_at,budget_limit_cents,status,created_by) VALUES ($1,$2,$3,$4,$5,'secret',now()-interval '1 hour',now()+interval '1 hour',now()+interval '2 hours',0,'draft',$6)", [assignmentId, `A-REC-${suffix}`, campaignId, userId, versionId, userId]);
  await pool.query("INSERT INTO survey_attempts (id,assignment_id,questionnaire_version_id,mode,status,submit_token,submitting_since) VALUES ($1,$2,$3,'secret','submitting',$4,now()-interval '30 seconds')", [attemptId, assignmentId, versionId, token]);
  return { userId, attemptId, token, assignmentId };
}

async function insertProcessingKey(userId, attemptId, token, leaseSecondsAgo) {
  const keyId = uuidv7();
  await pool.query(`INSERT INTO idempotency_keys (id,actor_id,scope,idempotency_key,request_hash,attempt_id,status,locked_by,locked_at,lease_expires_at)
    VALUES ($1,$2,'questionnaire_submit',$3,$4,$5,'processing',$6,now()-interval '31 seconds',now()-($7::text || ' seconds')::interval)`, [keyId, userId, token, "a".repeat(64), attemptId, uuidv7(), leaseSecondsAgo]);
  return keyId;
}

async function insertActiveProcessingKey(userId, attemptId, token) {
  const keyId = uuidv7();
  await pool.query(`INSERT INTO idempotency_keys (id,actor_id,scope,idempotency_key,request_hash,attempt_id,status,locked_by,locked_at,lease_expires_at)
    VALUES ($1,$2,'questionnaire_submit',$3,$4,$5,'processing',$6,now(),now()+interval '30 seconds')`, [keyId, userId, token, "b".repeat(64), attemptId, uuidv7()]);
  return keyId;
}

describe.sequential("submission recovery 30s/60s window", () => {
  beforeEach(async () => {
    if (!pool) return;
    databaseLock = await pool.connect();
    await databaseLock.query("SELECT pg_advisory_lock(hashtext('junde-submission-recovery-window-tests'))");
    await pool.query("TRUNCATE idempotency_keys,submission_versions,survey_attempts,audit_assignments,audit_campaigns,questionnaire_versions,questionnaire_templates,question_categories,stores,regions,users RESTART IDENTITY CASCADE");
    await pool.query("INSERT INTO question_categories (id,code,name,sort_order) VALUES ($1,'environment','环境卫生',1),($2,'service','为客服务',2),($3,'product','产品品质',3)", [uuidv7(), uuidv7(), uuidv7()]);
  });
  afterEach(async () => {
    if (!databaseLock) return;
    await databaseLock.query("SELECT pg_advisory_unlock(hashtext('junde-submission-recovery-window-tests'))");
    databaseLock.release();
    databaseLock = null;
  });
  afterAll(async () => { await pool?.end(); });

  test("keeps the processing key alive inside the 60s window and only fails it after the window", async () => {
    const { userId, attemptId, token } = await seedSubmittingAttempt();
    const keyId = await insertProcessingKey(userId, attemptId, token, 1);

    // key 租约（30s）已过期，但 attempt 的 submitting_since 只在 30 秒前：不得永久判死。
    expect(await recoverStaleSubmissions({ pool })).toBe(0);
    const windowKey = await pool.query("SELECT status,locked_by,lease_expires_at FROM idempotency_keys WHERE id=$1", [keyId]);
    expect(windowKey.rows[0].status).toBe("processing");
    expect(windowKey.rows[0].locked_by).not.toBeNull();
    expect(windowKey.rows[0].lease_expires_at).not.toBeNull();
    const lease = new Date(windowKey.rows[0].lease_expires_at).getTime();
    expect(lease).toBeGreaterThan(Date.now());
    expect(lease).toBeLessThanOrEqual(Date.now() + 60_000);
    expect((await pool.query("SELECT status FROM survey_attempts WHERE id=$1", [attemptId])).rows[0].status).toBe("submitting");

    // 时间推进到 60s 窗口之后：attempt 真正恢复为 failed，key 才进入可重试终态。
    await pool.query("UPDATE survey_attempts SET submitting_since=now()-interval '61 seconds' WHERE id=$1", [attemptId]);
    await pool.query("UPDATE idempotency_keys SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [keyId]);
    expect(await recoverStaleSubmissions({ pool })).toBe(1);
    expect((await pool.query("SELECT status,submit_token,submitting_since FROM survey_attempts WHERE id=$1", [attemptId])).rows[0]).toMatchObject({ status: "failed", submit_token: null, submitting_since: null });
    expect((await pool.query("SELECT status,failure_code,locked_by,lease_expires_at FROM idempotency_keys WHERE id=$1", [keyId])).rows[0]).toMatchObject({ status: "retryable_failed", failure_code: "SUBMIT_RECOVERY_REQUIRED", locked_by: null, lease_expires_at: null });
  });

  test("recovers orphaned submitting attempts that have no active processing key", async () => {
    const withoutKey = await seedSubmittingAttempt();
    const withStaleKey = await seedSubmittingAttempt();
    await pool.query("UPDATE survey_attempts SET submitting_since=now()-interval '2 minutes' WHERE id=ANY($1)", [[withoutKey.attemptId, withStaleKey.attemptId]]);
    // 非 processing 的旧 key 不算“活跃 processing key”，不得阻止兜底恢复。
    await pool.query(`INSERT INTO idempotency_keys (id,actor_id,scope,idempotency_key,request_hash,attempt_id,status,locked_by,lease_expires_at,failure_code)
      VALUES ($1,$2,'questionnaire_submit',$3,$4,$5,'retryable_failed',NULL,NULL,'SUBMIT_RECOVERY_REQUIRED')`, [uuidv7(), withStaleKey.userId, withStaleKey.token, "b".repeat(64), withStaleKey.attemptId]);

    expect(await recoverStaleSubmissions({ pool })).toBe(2);
    for (const attemptId of [withoutKey.attemptId, withStaleKey.attemptId]) {
      expect((await pool.query("SELECT status,submit_token,submitting_since FROM survey_attempts WHERE id=$1", [attemptId])).rows[0]).toMatchObject({ status: "failed", submit_token: null, submitting_since: null });
    }
  });

  test("does not reset an attempt that still has another active processing key", async () => {
    const { userId, attemptId, token } = await seedSubmittingAttempt();
    const staleKeyId = await insertProcessingKey(userId, attemptId, token, 1);
    await pool.query("UPDATE survey_attempts SET submitting_since=now()-interval '2 minutes' WHERE id=$1", [attemptId]);
    const activeKeyId = await insertActiveProcessingKey(userId, attemptId, uuidv7());

    expect(await recoverStaleSubmissions({ pool })).toBe(1);
    expect((await pool.query("SELECT status FROM survey_attempts WHERE id=$1", [attemptId])).rows[0].status).toBe("submitting");
    expect((await pool.query("SELECT status FROM idempotency_keys WHERE id=$1", [staleKeyId])).rows[0].status).toBe("retryable_failed");
    const active = await pool.query("SELECT status,locked_by,lease_expires_at FROM idempotency_keys WHERE id=$1", [activeKeyId]);
    expect(active.rows[0].status).toBe("processing");
    expect(active.rows[0].locked_by).not.toBeNull();
    expect(new Date(active.rows[0].lease_expires_at).getTime()).toBeGreaterThan(Date.now());
  });

  test("does not fail a key that was renewed between the unlocked scan and the row lock", async () => {
    const { userId, attemptId, token } = await seedSubmittingAttempt();
    const keyId = await insertProcessingKey(userId, attemptId, token, 1);
    await pool.query("UPDATE survey_attempts SET submitting_since=now()-interval '2 minutes' WHERE id=$1", [attemptId]);

    // 模拟 API 阶段 1：探员用同一 submitToken 重试，在 worker 扫描后、锁行前原地续租该 key。
    const blocker = await pool.connect();
    let recovering;
    let committed = false;
    try {
      await blocker.query("BEGIN");
      await blocker.query("UPDATE idempotency_keys SET locked_by=$2,locked_at=now(),lease_expires_at=now()+interval '30 seconds',updated_at=now() WHERE id=$1", [keyId, uuidv7()]);
      recovering = recoverStaleSubmissions({ pool });
      await new Promise((resolve) => setTimeout(resolve, 250));
      await blocker.query("COMMIT");
      committed = true;
    } finally {
      if (!committed) await blocker.query("ROLLBACK").catch(() => {});
      blocker.release();
    }

    expect(await recovering).toBe(0);
    const key = await pool.query("SELECT status,locked_by,lease_expires_at FROM idempotency_keys WHERE id=$1", [keyId]);
    expect(key.rows[0].status).toBe("processing");
    expect(key.rows[0].locked_by).not.toBeNull();
    expect(new Date(key.rows[0].lease_expires_at).getTime()).toBeGreaterThan(Date.now());
    expect((await pool.query("SELECT status FROM survey_attempts WHERE id=$1", [attemptId])).rows[0].status).toBe("submitting");
  });

  test("skips an attempt locked by an in-flight API transaction without blocking or advancing its key", async () => {
    const { userId, attemptId, token } = await seedSubmittingAttempt();
    const keyId = await insertProcessingKey(userId, attemptId, token, 1);
    await pool.query("UPDATE survey_attempts SET submitting_since=now()-interval '2 minutes' WHERE id=$1", [attemptId]);

    const blocker = await pool.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM survey_attempts WHERE id=$1 FOR UPDATE", [attemptId]);
      expect(await recoverStaleSubmissions({ pool })).toBe(0);
      expect((await pool.query("SELECT status FROM idempotency_keys WHERE id=$1", [keyId])).rows[0].status).toBe("processing");
      expect((await pool.query("SELECT status FROM survey_attempts WHERE id=$1", [attemptId])).rows[0].status).toBe("submitting");
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
    }
  });
});
