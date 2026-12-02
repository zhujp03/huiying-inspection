import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { createPasswordService } from "../../apps/api/src/auth/passwords.js";
import { encrypt, hmac, normalizePhone } from "../../apps/api/src/auth/crypto.js";
import { seedRbac } from "../../db/seeds/rbac.mjs";
import { uuidv7 } from "../../apps/api/src/ids.js";
import { advanceCampaignOverdue, selectOverdueCampaigns } from "../../apps/api/src/campaign-state.js";
import { runRetention } from "../../apps/worker/src/retention.js";
import { runObjectReconciliation } from "../../apps/worker/src/object-reconciliation.js";

import { assertIntegrationTestDatabase } from "../helpers/test-database-guard.mjs";

// 集成测试会清空业务表：误指向开发库时立即失败而不是清空数据。
assertIntegrationTestDatabase();

const connectionString = process.env.DATABASE_URL;
const test = connectionString ? it : it.skip;
const pool = connectionString ? new pg.Pool({ connectionString, max: 10 }) : null;
let databaseLock = null;

const HOUR = 3_600_000;

async function seedSelectionWorld() {
  // audit_campaigns / audit_assignments 的 FK 最小上游：用户、regions、store、问卷模板+版本。
  const passwords = createPasswordService();
  const passwordHash = await passwords.hash("A-secure-pass");
  const encryptionKey = Buffer.from(Buffer.alloc(32, 7).toString("base64"), "base64");
  const userId = uuidv7();
  const userId2 = uuidv7();
  await pool.query(`INSERT INTO users (id,username_display,username_normalized,display_name,phone_ciphertext,phone_lookup_hmac,phone_verified_at,password_hash,status)
    VALUES ($1,'WorkerBot','workerbot','测试用户',$2,$3,now(),$4,'approved_active'),($5,'WorkerBotTwo','workerbottwo','测试用户二',$6,$7,now(),$4,'approved_active')`,
    [userId, encrypt(encryptionKey, normalizePhone("13700000000")), hmac(Buffer.alloc(32, 7).toString("base64"), normalizePhone("13700000000")), passwordHash, userId2, encrypt(encryptionKey, normalizePhone("13700000001")), hmac(Buffer.alloc(32, 7).toString("base64"), normalizePhone("13700000001"))]);
  const provinceId = uuidv7(); const cityId = uuidv7(); const regionId = uuidv7(); const storeId = uuidv7();
  await pool.query("INSERT INTO regions (id,name,code,level) VALUES ($1,'上海市','310000',1)", [provinceId]);
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,'市辖区','310100',$2,2)", [cityId, provinceId]);
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,'静安区','310106',$2,3)", [regionId, cityId]);
  await pool.query("INSERT INTO stores (id,business_no,name,region_id,address,latitude_gcj02,longitude_gcj02,coordinate_source,location_verified_at,location_verified_by) VALUES ($1,'S-WORKER','选择测试门店',$2,'地址',31.2304,121.4737,'poi',now(),$3)", [storeId, regionId, userId]);
  const templateId = uuidv7(); const versionId = uuidv7();
  await pool.query("INSERT INTO questionnaire_templates (id,name,mode,created_by) VALUES ($1,'选择测试问卷','secret',$2)", [templateId, userId]);
  await pool.query("INSERT INTO questionnaire_versions (id,template_id,version_number,status,created_by,published_by,published_at) VALUES ($1,$2,1,'published',$3,$3,now())", [versionId, templateId, userId]);
  return { userId, userId2, storeId, versionId };
}

async function seedCampaignWithAssignment(world, { index, createdAtMs, campaignStatus, assignmentStatus, questionnaireDeadlineAt, inspectorId = world.userId }) {
  // uuidv7 时间有序：createdAtMs 各差 1ms 保证 id 全序确定，占位组在前、需推进者在最后。
  const campaignId = uuidv7(createdAtMs);
  const assignmentId = uuidv7(createdAtMs);
  await pool.query(`INSERT INTO audit_campaigns (id,business_no,name,store_id,starts_at,due_at,status,created_by)
    VALUES ($1,$2,'选择场景任务',$3,now()-interval '2 hours',now()-interval '1 hour',$4,$5)`,
    [campaignId, `WC-C-${index}`, world.storeId, campaignStatus, world.userId]);
  await pool.query(`INSERT INTO audit_assignments (id,business_no,campaign_id,inspector_id,questionnaire_version_id,task_type,starts_at,due_at,budget_limit_cents,status,created_by,questionnaire_deadline_at,started_at)
    VALUES ($1,$2,$3,$4,$5,'secret',now()-interval '2 hours',now()-interval '1 hour',0,$6,$7,$8,$9)`,
    [assignmentId, `WC-A-${index}`, campaignId, inspectorId, world.versionId, assignmentStatus, world.userId,
      questionnaireDeadlineAt, assignmentStatus === "in_progress" ? new Date() : null]);
  return campaignId;
}

// 占位组：探店已超 due_at 但问卷窗口未关（in_progress + questionnaire_deadline_at 在未来）——
// worker 选择 SQL 会命中它们，advanceCampaignOverdue 却对它们无任何状态变更（空转）。
async function seedSelectionScenario({ placeholders }) {
  const world = await seedSelectionWorld();
  const baseMs = Date.now() - 600_000;
  const placeholderIds = [];
  for (let i = 0; i < placeholders; i++) {
    placeholderIds.push(await seedCampaignWithAssignment(world, {
      index: i, createdAtMs: baseMs + i, campaignStatus: "in_progress", assignmentStatus: "in_progress",
      questionnaireDeadlineAt: new Date(Date.now() + HOUR),
    }));
  }
  // 需推进者：assigned + due_at 已过，id 时间戳最晚（排序垫底）。
  const needyId = await seedCampaignWithAssignment(world, {
    index: 900_000, createdAtMs: Date.now(), campaignStatus: "published", assignmentStatus: "assigned",
    questionnaireDeadlineAt: null,
  });
  return { ...world, placeholderIds, needyId };
}

async function runWorkerSelectionSql(limit = 100) {
  const client = await pool.connect();
  try { return await selectOverdueCampaigns(client, limit); }
  finally { client.release(); }
}

// 聚合规则用例：直接构造 terminal 指派状态（cancelled 必须带齐 cancelled_* 列以满足 CHECK）。
async function seedTerminalCampaign(world, { campaignStatus, assignments }) {
  const campaignId = uuidv7();
  await pool.query(`INSERT INTO audit_campaigns (id,business_no,name,store_id,starts_at,due_at,status,created_by)
    VALUES ($1,$2,'聚合场景任务',$3,now()-interval '2 hours',now()+interval '1 hour',$4,$5)`,
    [campaignId, `AGG-C-${randomUUID().slice(0, 8)}`, world.storeId, campaignStatus, world.userId]);
  for (const [index, item] of assignments.entries()) {
    const assignmentId = uuidv7();
    await pool.query(`INSERT INTO audit_assignments (id,business_no,campaign_id,inspector_id,questionnaire_version_id,task_type,starts_at,due_at,budget_limit_cents,status,created_by,cancelled_at,cancelled_by,cancel_reason)
      VALUES ($1,$2,$3,$4,$5,'secret',now()-interval '2 hours',now()+interval '1 hour',0,$6,$7,CASE WHEN $6='cancelled' THEN now() ELSE NULL END,CASE WHEN $6='cancelled' THEN $7::uuid ELSE NULL END,CASE WHEN $6='cancelled' THEN '测试取消' ELSE NULL END)`,
      [assignmentId, `AGG-A-${index}-${randomUUID().slice(0, 8)}`, campaignId, item.inspectorId, world.versionId, item.status, world.userId]);
  }
  return campaignId;
}

describe.sequential("worker overdue selection", () => {
  beforeEach(async () => {
    if (!pool) return;
    databaseLock = await pool.connect();
    await databaseLock.query("SELECT pg_advisory_lock(hashtext('junde-worker-overdue-selection-tests'))");
    await pool.query("TRUNCATE auth_sessions, password_reset_tokens, phone_verification_challenges, rate_limit_buckets, inspector_registrations, user_roles, role_permissions, user_data_scopes, roles, permissions, users, questionnaire_templates, questionnaire_versions, questions, question_evidence_requirements, regions, stores, audit_campaigns, audit_assignments, survey_attempts, question_evidence_attachments, question_answer_edit_sessions, receipt_attachments, retention_runs, object_reconciliation_runs, system_job_runs RESTART IDENTITY CASCADE");
    await seedRbac(pool);
  });
  afterEach(async () => {
    if (!databaseLock) return;
    await databaseLock.query("SELECT pg_advisory_unlock(hashtext('junde-worker-overdue-selection-tests'))");
    databaseLock.release();
    databaseLock = null;
  });
  afterAll(async () => { await pool?.end(); });

  test("large batch: a due assigned campaign must be selected despite 100 in-flight placeholder campaigns ahead of it", async () => {
    const { needyId } = await seedSelectionScenario({ placeholders: 100 });
    const selectedIds = await runWorkerSelectionSql();
    expect(selectedIds).toContain(needyId);
  });

  test("修复取证：问卷窗口未关的占位组不得霸占选中名额，选中集合恰好只含需推进者", async () => {
    const { needyId, placeholderIds } = await seedSelectionScenario({ placeholders: 100 });
    const selectedIds = await runWorkerSelectionSql();
    // 占位组（in_progress + 问卷窗口未关）一个都不允许命中；名额归还给真正需推进的 campaign。
    expect(selectedIds.some((id) => placeholderIds.includes(id))).toBe(false);
    expect(selectedIds).toEqual([needyId]);
  });

  test("small batch: with only 2 placeholder campaigns, the due assigned campaign is selected", async () => {
    const { needyId } = await seedSelectionScenario({ placeholders: 2 });
    const selectedIds = await runWorkerSelectionSql();
    expect(selectedIds).toContain(needyId);
  });

  test("the starved campaign would advance if selected: advanceCampaignOverdue marks assignment overdue and campaign in_progress", async () => {
    const { needyId } = await seedSelectionScenario({ placeholders: 2 });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await advanceCampaignOverdue(client, needyId);
      await client.query("COMMIT");
      expect(result.assignments).toHaveLength(1);
      expect(result.assignments[0].status).toBe("overdue");
      expect(result.assignments[0].overdueAdvanced).toBe(true);
      expect(result.campaign.status).toBe("in_progress");
      const persisted = await pool.query("SELECT a.status AS assignment_status, c.status AS campaign_status FROM audit_assignments a JOIN audit_campaigns c ON c.id=a.campaign_id WHERE c.id=$1", [needyId]);
      expect(persisted.rows[0].assignment_status).toBe("overdue");
      expect(persisted.rows[0].campaign_status).toBe("in_progress");
    } finally { client.release(); }
  });

  test("all assignments cancelled with none submitted aggregates the campaign to cancelled", async () => {
    const world = await seedSelectionWorld();
    const campaignId = await seedTerminalCampaign(world, { campaignStatus: "in_progress", assignments: [{ inspectorId: world.userId, status: "cancelled" }] });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await advanceCampaignOverdue(client, campaignId);
      await client.query("COMMIT");
      expect(result.campaign.status).toBe("cancelled");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
    expect((await pool.query("SELECT status FROM audit_campaigns WHERE id=$1", [campaignId])).rows[0].status).toBe("cancelled");
  });

  test("a submitted assignment keeps the all-terminal campaign completed", async () => {
    const world = await seedSelectionWorld();
    const campaignId = await seedTerminalCampaign(world, { campaignStatus: "in_progress", assignments: [{ inspectorId: world.userId, status: "submitted" }, { inspectorId: world.userId2, status: "cancelled" }] });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await advanceCampaignOverdue(client, campaignId);
      await client.query("COMMIT");
      expect(result.campaign.status).toBe("completed");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
    expect((await pool.query("SELECT status FROM audit_campaigns WHERE id=$1", [campaignId])).rows[0].status).toBe("completed");
  });

  test("judges overdue by the database clock instead of the node clock", async () => {
    const world = await seedSelectionWorld();
    const campaignId = await seedTerminalCampaign(world, { campaignStatus: "published", assignments: [{ inspectorId: world.userId, status: "assigned" }] });
    // 指派 due_at 取“库时钟 10 分钟后”：Node 时钟前拨 1 小时后，旧实现会误判逾期。
    await pool.query("UPDATE audit_assignments SET due_at=now()+interval '10 minutes' WHERE campaign_id=$1", [campaignId]);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(Date.now() + 3_600_000));
    try {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await advanceCampaignOverdue(client, campaignId);
        await client.query("COMMIT");
        expect(result.assignments[0].status).toBe("assigned");
        expect(result.campaign.status).toBe("published");
      } finally { client.release(); }
    } finally {
      vi.useRealTimers();
    }
    const persisted = await pool.query("SELECT a.status AS assignment_status,c.status AS campaign_status FROM audit_assignments a JOIN audit_campaigns c ON c.id=a.campaign_id WHERE c.id=$1", [campaignId]);
    expect(persisted.rows[0]).toMatchObject({ assignment_status: "assigned", campaign_status: "published" });
  });

  test("retention takeover refreshes policy_version and records system_job_runs for metrics", async () => {
    const staleId = uuidv7();
    await pool.query("INSERT INTO retention_runs (id,policy_version,status,locked_by,lease_expires_at,started_at) VALUES ($1,'old-policy','running',$2,now()-interval '1 hour',now()-interval '2 hours')", [staleId, uuidv7()]);
    expect(await runRetention({ pool, policyVersion: "new-policy" })).toMatchObject({ completed: true });
    expect((await pool.query("SELECT policy_version,status FROM retention_runs WHERE id=$1", [staleId])).rows[0]).toMatchObject({ policy_version: "new-policy", status: "succeeded" });
    expect((await pool.query("SELECT status FROM system_job_runs WHERE job='retention'")).rows).toHaveLength(1);
  });

  test("retention prunes stale worker heartbeats without deleting job completion records", async () => {
    const oldHeartbeat = uuidv7();
    const freshHeartbeat = uuidv7();
    const oldRetention = uuidv7();
    const oldBackup = uuidv7();
    await pool.query(`INSERT INTO system_job_runs (id,job,status,completed_at,heartbeat_at) VALUES
      ($1,'worker_heartbeat','completed',now()-interval '31 days',now()-interval '31 days'),
      ($2,'worker_heartbeat','completed',now(),now()),
      ($3,'retention','completed',now()-interval '31 days',now()-interval '31 days'),
      ($4,'database_backup','completed',now()-interval '31 days',now()-interval '31 days')`, [oldHeartbeat, freshHeartbeat, oldRetention, oldBackup]);
    expect(await runRetention({ pool, policyVersion: "cleanup-policy" })).toMatchObject({ completed: true });
    expect((await pool.query("SELECT 1 FROM system_job_runs WHERE id=$1", [oldHeartbeat])).rows).toHaveLength(0);
    expect((await pool.query("SELECT 1 FROM system_job_runs WHERE id=$1", [freshHeartbeat])).rows).toHaveLength(1);
    // 只清心跳；retention / 备份的完成记录不得被误删。
    expect((await pool.query("SELECT 1 FROM system_job_runs WHERE id=$1", [oldRetention])).rows).toHaveLength(1);
    expect((await pool.query("SELECT 1 FROM system_job_runs WHERE id=$1", [oldBackup])).rows).toHaveLength(1);
  });

  test("retention releases its advisory lock and destroys the client when the job body throws", async () => {
    const failing = failingPool({ failOn: (sql) => sql.includes("DELETE FROM auth_sessions") });
    await expect(runRetention({ pool: failing.pool, policyVersion: "fail-policy" })).rejects.toMatchObject({ code: "INJECTED_BODY_FAILURE" });
    expect(failing.releases).toContain(true);
    expect(await advisoryLockFree("junde-retention-run")).toBe(true);
    expect((await pool.query("SELECT status,error_code FROM retention_runs WHERE policy_version='fail-policy'")).rows[0]).toMatchObject({ status: "failed", error_code: "INJECTED_BODY_FAILURE" });
    // 锁未泄漏：后续真实调用可以重新获取并完成。
    expect(await runRetention({ pool, policyVersion: "fail-policy" })).toMatchObject({ completed: true });
  });

  test("object reconciliation releases its advisory lock and destroys the client when the job body throws", async () => {
    const failing = failingPool({ failOn: (sql) => sql.includes("FROM question_evidence_attachments") });
    await expect(runObjectReconciliation({ pool: failing.pool, cos: { verifyStoredObject: async () => ({}) }, policyVersion: "rec-fail", sampleSize: 10 })).rejects.toMatchObject({ code: "INJECTED_BODY_FAILURE" });
    expect(failing.releases).toContain(true);
    expect(await advisoryLockFree("junde-object-reconciliation-run")).toBe(true);
    expect((await pool.query("SELECT status,error_code FROM object_reconciliation_runs WHERE policy_version='rec-fail'")).rows[0]).toMatchObject({ status: "failed", error_code: "INJECTED_BODY_FAILURE" });
  });

  test("object reconciliation skips cold archives, does not flag transient errors as damage, and cools down for an hour", async () => {
    const { attachmentId } = await seedReceiptForReconciliation();
    const cold = await runObjectReconciliation({ pool, cos: { verifyStoredObject: async () => { throw Object.assign(new Error("cold"), { code: "InvalidObjectState" }); } }, policyVersion: "rec-cold", sampleSize: 10 });
    expect(cold).toMatchObject({ status: "succeeded", sampled: 1, matched: 0, mismatches: 0 });
    expect((await pool.query("SELECT status,mismatch_count FROM object_reconciliation_runs WHERE policy_version='rec-cold'")).rows[0]).toMatchObject({ status: "succeeded", mismatch_count: 0 });

    const transientCos = { verifyStoredObject: async () => { throw Object.assign(new Error("network"), { code: "ETIMEDOUT" }); } };
    expect(await runObjectReconciliation({ pool, cos: transientCos, policyVersion: "rec-transient", sampleSize: 10 })).toMatchObject({ status: "failed", sampled: 1, matched: 0, mismatches: 0 });
    expect((await pool.query("SELECT status,error_code,mismatch_count FROM object_reconciliation_runs WHERE policy_version='rec-transient'")).rows[0]).toMatchObject({ status: "failed", error_code: "OBJECT_RECONCILIATION_TRANSIENT_ERROR", mismatch_count: 0 });

    // 当日失败进入冷却：一小时内不再重复下载同一批对象。
    expect(await runObjectReconciliation({ pool, cos: transientCos, policyVersion: "rec-transient", sampleSize: 10 })).toEqual({ skipped: "cooldown" });
    await pool.query("UPDATE object_reconciliation_runs SET completed_at=now()-interval '2 hours' WHERE policy_version='rec-transient'");
    expect((await runObjectReconciliation({ pool, cos: transientCos, policyVersion: "rec-transient", sampleSize: 10 })).status).toBe("failed");

    // cos-nodejs-sdk-v5 的服务端错误码在 error.error.Code：SlowDown 同样按瞬时错误处理，不计损坏。
    const sdkCos = { verifyStoredObject: async () => { throw Object.assign(new Error("slow down"), { error: { Code: "SlowDown" } }); } };
    expect(await runObjectReconciliation({ pool, cos: sdkCos, policyVersion: "rec-slowdown", sampleSize: 10 })).toMatchObject({ status: "failed", sampled: 1, matched: 0, mismatches: 0, transientErrors: 1 });
    expect((await pool.query("SELECT error_code,mismatch_count FROM object_reconciliation_runs WHERE policy_version='rec-slowdown'")).rows[0]).toMatchObject({ error_code: "OBJECT_RECONCILIATION_TRANSIENT_ERROR", mismatch_count: 0 });
    expect((await pool.query("SELECT status FROM receipt_attachments WHERE id=$1", [attachmentId])).rows[0].status).toBe("ready");
  });
});

async function advisoryLockFree(lockName) {
  const client = await pool.connect();
  try {
    const acquired = await client.query("SELECT pg_try_advisory_lock(hashtext($1)) acquired", [lockName]);
    if (acquired.rows[0].acquired) await client.query("SELECT pg_advisory_unlock(hashtext($1))", [lockName]);
    return acquired.rows[0].acquired;
  } finally { client.release(); }
}

// 模拟任务体在取得会话级 advisory lock 之后抛错：连接必须被 release(true) 销毁，锁随连接释放。
function failingPool({ failOn }) {
  const releases = [];
  return {
    releases,
    pool: {
      connect: async () => {
        const client = await pool.connect();
        return {
          query: async (sql, params) => {
            if (failOn(String(sql))) throw Object.assign(new Error("injected body failure"), { code: "INJECTED_BODY_FAILURE" });
            return client.query(sql, params);
          },
          release: (destroy) => { releases.push(destroy === true); client.release(destroy); },
        };
      },
      query: async (sql, params) => {
        if (failOn(String(sql))) throw Object.assign(new Error("injected body failure"), { code: "INJECTED_BODY_FAILURE" });
        return pool.query(sql, params);
      },
    },
  };
}

async function seedReceiptForReconciliation() {
  const world = await seedSelectionWorld();
  const suffix = randomUUID().slice(0, 8);
  const campaignId = uuidv7();
  await pool.query(`INSERT INTO audit_campaigns (id,business_no,name,store_id,starts_at,due_at,status,created_by)
    VALUES ($1,$2,'对账任务',$3,now()-interval '1 hour',now()+interval '1 hour','in_progress',$4)`, [campaignId, `REC-C-${suffix}`, world.storeId, world.userId]);
  const assignmentId = uuidv7();
  await pool.query(`INSERT INTO audit_assignments (id,business_no,campaign_id,inspector_id,questionnaire_version_id,task_type,starts_at,due_at,budget_limit_cents,status,created_by)
    VALUES ($1,$2,$3,$4,$5,'secret',now()-interval '1 hour',now()+interval '1 hour',0,'submitted',$6)`, [assignmentId, `REC-A-${suffix}`, campaignId, world.userId, world.versionId, world.userId]);
  const attemptId = uuidv7();
  await pool.query("INSERT INTO survey_attempts (id,assignment_id,questionnaire_version_id,mode,status,submitted_at) VALUES ($1,$2,$3,'secret','submitted',now())", [attemptId, assignmentId, world.versionId]);
  const attachmentId = uuidv7();
  await pool.query(`INSERT INTO receipt_attachments (id,attempt_id,client_file_id,display_order,storage_key,storage_version_id,upload_nonce,declared_content_type,declared_size_bytes,original_file_name,mime_type,size_bytes,sha256,status,verified_at,created_by)
    VALUES ($1,$2,$3,1,'attempts/reconcile-w1.jpg','version-w1',$4,'image/jpeg',12,'reconcile-w1.jpg','image/jpeg',12,$5,'ready',now(),$6)`, [attachmentId, attemptId, uuidv7(), uuidv7(), "e".repeat(64), world.userId]);
  return { attachmentId };
}
