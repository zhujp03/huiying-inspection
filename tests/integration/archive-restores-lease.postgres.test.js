import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { uuidv7 } from "../../apps/api/src/ids.js";
import { runArchiveRestoreJobs } from "../../apps/worker/src/archive-restores.js";

import { assertIntegrationTestDatabase } from "../helpers/test-database-guard.mjs";

// 集成测试会清空业务表：误指向开发库时立即失败而不是清空数据。
assertIntegrationTestDatabase();

const connectionString = process.env.DATABASE_URL;
const test = connectionString ? it : it.skip;
const pool = connectionString ? new pg.Pool({ connectionString, max: 10 }) : null;
let databaseLock = null;

async function seedArchiveJob() {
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
  const submissionId = uuidv7();
  const jobId = uuidv7();
  await pool.query("INSERT INTO users (id,username_display,username_normalized,display_name,phone_ciphertext,phone_lookup_hmac,phone_verified_at,password_hash,status) VALUES ($1,'ArchiveUser',$2,'归档测试用户','cipher',$3,now(),'hash','approved_active')", [userId, `archive-${suffix}`, `archive-hmac-${suffix}`]);
  await pool.query("INSERT INTO regions (id,name,code,level) VALUES ($1,'上海市',$2,1)", [provinceId, `310000-${suffix}`]);
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,'市辖区',$2,$3,2)", [cityId, `310100-${suffix}`, provinceId]);
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,'静安区',$2,$3,3)", [regionId, `310106-${suffix}`, cityId]);
  await pool.query("INSERT INTO stores (id,business_no,name,region_id,address,latitude_gcj02,longitude_gcj02,coordinate_source,location_verified_at,location_verified_by) VALUES ($1,$2,'归档测试门店',$3,'测试地址',31.2304,121.4737,'poi',now(),$4)", [storeId, `S-ARC-${suffix}`, regionId, userId]);
  await pool.query("INSERT INTO questionnaire_templates (id,name,mode,created_by) VALUES ($1,'归档测试题库','secret',$2)", [templateId, userId]);
  await pool.query("INSERT INTO questionnaire_versions (id,template_id,version_number,status,created_by) VALUES ($1,$2,1,'draft',$3)", [versionId, templateId, userId]);
  await pool.query("INSERT INTO audit_campaigns (id,business_no,name,store_id,starts_at,due_at,questionnaire_deadline_at,status,created_by) VALUES ($1,$2,'归档测试任务',$3,now()-interval '1 hour',now()+interval '1 hour',now()+interval '2 hours','in_progress',$4)", [campaignId, `C-ARC-${suffix}`, storeId, userId]);
  await pool.query("INSERT INTO audit_assignments (id,business_no,campaign_id,inspector_id,questionnaire_version_id,task_type,starts_at,due_at,questionnaire_deadline_at,budget_limit_cents,status,created_by) VALUES ($1,$2,$3,$4,$5,'secret',now()-interval '1 hour',now()+interval '1 hour',now()+interval '2 hours',0,'submitted',$6)", [assignmentId, `A-ARC-${suffix}`, campaignId, userId, versionId, userId]);
  await pool.query("INSERT INTO survey_attempts (id,assignment_id,questionnaire_version_id,mode,status,submitted_at) VALUES ($1,$2,$3,'secret','submitted',now())", [attemptId, assignmentId, versionId]);
  await pool.query(`INSERT INTO submission_versions (id,attempt_id,assignment_id,campaign_id,questionnaire_version_id,submitted_by,submitted_at,total_score,max_score,issue_count,answer_snapshot_json,dish_snapshot_json,other_snapshot_json,evidence_snapshot_json,receipt_snapshot_json,ocr_snapshot_json,integrity_hash)
    VALUES ($1,$2,$3,$4,$5,$6,now(),0,100,0,'[]','[]','{}','[]','[]','[]',$7)`, [submissionId, attemptId, assignmentId, campaignId, versionId, userId, "c".repeat(64)]);
  await pool.query(`INSERT INTO archive_restore_jobs (id,submission_id,attachment_type,attachment_id,requested_by,status,storage_key,storage_version_id)
    VALUES ($1,$2,'evidence',$3,$4,'queued','attempts/archive/evidence.jpg','version-1')`, [jobId, submissionId, uuidv7(), userId]);
  return { jobId };
}

describe.sequential("archive restore lease", () => {
  beforeEach(async () => {
    if (!pool) return;
    databaseLock = await pool.connect();
    await databaseLock.query("SELECT pg_advisory_lock(hashtext('junde-archive-restore-lease-tests'))");
    await pool.query("TRUNCATE archive_restore_jobs,submission_versions,survey_attempts,audit_assignments,audit_campaigns,questionnaire_versions,questionnaire_templates,question_categories,stores,regions,users RESTART IDENTITY CASCADE");
    await pool.query("INSERT INTO question_categories (id,code,name,sort_order) VALUES ($1,'environment','环境卫生',1),($2,'service','为客服务',2),($3,'product','产品品质',3)", [uuidv7(), uuidv7(), uuidv7()]);
  });
  afterEach(async () => {
    if (!databaseLock) return;
    await databaseLock.query("SELECT pg_advisory_unlock(hashtext('junde-archive-restore-lease-tests'))");
    databaseLock.release();
    databaseLock = null;
  });
  afterAll(async () => { await pool?.end(); });

  test("a restoring job receives a bounded next poll lease and can be claimed again", async () => {
    const { jobId } = await seedArchiveJob();
    const requested = [];
    let cosStatus = "restoring";
    const cos = {
      requestArchiveRestore: async ({ key }) => { requested.push(key); },
      archiveRestoreStatus: async () => ({ status: cosStatus, expiresAt: cosStatus === "ready" ? new Date(Date.now() + 60_000).toISOString() : null }),
    };

    expect(await runArchiveRestoreJobs({ pool, cos })).toMatchObject({ claimed: 1, restoring: 1 });
    const restoring = await pool.query("SELECT status,locked_by,locked_at,lease_expires_at FROM archive_restore_jobs WHERE id=$1", [jobId]);
    expect(restoring.rows[0].status).toBe("restoring");
    expect(restoring.rows[0].locked_by).toBeNull();
    expect(restoring.rows[0].locked_at).toBeNull();
    expect(restoring.rows[0].lease_expires_at).not.toBeNull();
    const lease = new Date(restoring.rows[0].lease_expires_at).getTime();
    expect(lease).toBeGreaterThan(Date.now());
    expect(lease).toBeLessThanOrEqual(Date.now() + 5 * 60_000 + 2_000);

    // 租约未到期前不会被立即重复领取。
    expect(await runArchiveRestoreJobs({ pool, cos })).toMatchObject({ claimed: 0 });

    // 模拟 5 分钟后的下一次轮询：恢复中任务可再次领取，且不会重复发起恢复请求。
    await pool.query("UPDATE archive_restore_jobs SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [jobId]);
    cosStatus = "ready";
    expect(await runArchiveRestoreJobs({ pool, cos })).toMatchObject({ claimed: 1, ready: 1 });
    expect(requested).toEqual(["attempts/archive/evidence.jpg"]);
    const ready = await pool.query("SELECT status,completed_at,lease_expires_at FROM archive_restore_jobs WHERE id=$1", [jobId]);
    expect(ready.rows[0].status).toBe("ready");
    expect(ready.rows[0].completed_at).not.toBeNull();
    expect(ready.rows[0].lease_expires_at).toBeNull();
  });
});
