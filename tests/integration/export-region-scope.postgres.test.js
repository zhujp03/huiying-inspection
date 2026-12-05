import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { uuidv7 } from "../../apps/api/src/ids.js";
import { seedRbac } from "../../db/seeds/rbac.mjs";
import { EXPORT_SCOPE_EMPTY, runExportJobs } from "../../apps/worker/src/export-jobs.js";
import { workbookOf } from "../helpers/export-workbook.mjs";

import { assertIntegrationTestDatabase } from "../helpers/test-database-guard.mjs";

// 集成测试会清空业务表：误指向开发库时立即失败而不是清空数据。
assertIntegrationTestDatabase();

// 导出数据边界：区域三层层级范围（省/市/区）命中同构于 API storeScopeFilter，
// 以及 dashboard 导出按 scope_snapshot_json ∩ 当前有效 user_data_scopes 取交集（空交集显式失败）。
const connectionString = process.env.DATABASE_URL;
const test = connectionString ? it.sequential : it.skip;
const pool = connectionString ? new pg.Pool({ connectionString, max: 10 }) : null;
let databaseLock = null;

async function insertUser(username) {
  const id = uuidv7();
  await pool.query("INSERT INTO users (id,username_display,username_normalized,display_name,phone_ciphertext,phone_lookup_hmac,phone_verified_at,password_hash,status) VALUES ($1,$2,$3,$4,'cipher',$3,now(),'x','approved_active')",
    [id, username, username.toLowerCase(), username]);
  return id;
}

async function insertRegion(name, code, parentId, level) {
  const id = uuidv7();
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,$2,$3,$4,$5)", [id, name, code, parentId, level]);
  return id;
}

async function insertStore({ name, businessNo, regionId, createdBy }) {
  const id = uuidv7();
  await pool.query("INSERT INTO stores (id,business_no,name,region_id,address,latitude_gcj02,longitude_gcj02,coordinate_source,location_verified_at,location_verified_by) VALUES ($1,$2,$3,$4,'测试地址',31.2304,121.4737,'poi',now(),$5)",
    [id, businessNo, name, regionId, createdBy]);
  return id;
}

// 省 → 市 → 区 → 门店（导出区域范围匹配用的三级链路）
async function insertRegionTree(prefix, createdBy, { storeName, businessNo }) {
  const provinceId = await insertRegion(`${prefix}省`, `${prefix}-P`, null, 1);
  const cityId = await insertRegion(`${prefix}市`, `${prefix}-C`, provinceId, 2);
  const districtId = await insertRegion(`${prefix}区`, `${prefix}-D`, cityId, 3);
  const storeId = await insertStore({ name: storeName, businessNo, regionId: districtId, createdBy });
  return { provinceId, cityId, districtId, storeId };
}

async function insertQuestionnaire(createdBy) {
  const templateId = uuidv7();
  const versionId = uuidv7();
  await pool.query("INSERT INTO questionnaire_templates (id,name,mode,created_by) VALUES ($1,'边界题库','secret',$2)", [templateId, createdBy]);
  await pool.query("INSERT INTO questionnaire_versions (id,template_id,version_number,status,created_by) VALUES ($1,$2,1,'draft',$3)", [versionId, templateId, createdBy]);
  return versionId;
}

// 一条最小提交（导出 CSV / 看板统计的行来源）；submitted_at 可指定（看板按月分组）
async function insertSubmission({ storeId, versionId, userId, businessNo, totalScore = 80, maxScore = 100, issueCount = 1, submittedAt = new Date() }) {
  const campaignId = uuidv7();
  const assignmentId = uuidv7();
  const attemptId = uuidv7();
  const submissionId = uuidv7();
  await pool.query("INSERT INTO audit_campaigns (id,business_no,name,store_id,starts_at,due_at,questionnaire_deadline_at,status,created_by) VALUES ($1,$2,'边界任务',$3,$4,$5,$5,'draft',$6)",
    [campaignId, `C-${businessNo}`, storeId, new Date(Date.now() - 3_600_000), new Date(Date.now() + 3_600_000), userId]);
  await pool.query("INSERT INTO audit_assignments (id,business_no,campaign_id,inspector_id,questionnaire_version_id,task_type,starts_at,due_at,questionnaire_deadline_at,budget_limit_cents,status,created_by) VALUES ($1,$2,$3,$4,$5,'secret',$6,$7,$7,0,'draft',$8)",
    [assignmentId, `A-${businessNo}`, campaignId, userId, versionId, new Date(Date.now() - 3_600_000), new Date(Date.now() + 3_600_000), userId]);
  await pool.query("INSERT INTO survey_attempts (id,assignment_id,questionnaire_version_id,mode,status) VALUES ($1,$2,$3,'secret','draft')", [attemptId, assignmentId, versionId]);
  await pool.query(`INSERT INTO submission_versions (id,attempt_id,assignment_id,campaign_id,questionnaire_version_id,submitted_by,submitted_at,total_score,max_score,issue_count,answer_snapshot_json,dish_snapshot_json,other_snapshot_json,evidence_snapshot_json,receipt_snapshot_json,ocr_snapshot_json,integrity_hash)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'[]','[]','{}','[]','[]','[]',$11)`,
  [submissionId, attemptId, assignmentId, campaignId, versionId, userId, submittedAt, totalScore, maxScore, issueCount, "a".repeat(64)]);
  return submissionId;
}

async function insertJob({ userId, snapshot, filters = {}, dashboardFilters = null, jobKind = "submissions" }) {
  const id = uuidv7();
  const filtersJson = dashboardFilters ? { kind: "dashboard", dashboardFilters } : { kind: "submissions", filters };
  await pool.query(`INSERT INTO export_jobs (id,requested_by,scope_snapshot_json,filters_json,job_kind,status,expires_at)
    VALUES ($1,$2,$3,$4,$5,'queued',now()+INTERVAL '7 days')`,
  [id, userId, JSON.stringify(snapshot), JSON.stringify(filtersJson), jobKind]);
  return id;
}

const fakeCos = () => {
  const uploaded = [];
  return {
    uploaded,
    putExportObject: async (object) => uploaded.push(object),
    deleteExportObject: async () => {},
  };
};

const csvText = (body) => body.toString("utf8");

describe.sequential("PostgreSQL export region scope and dashboard intersection", () => {
  beforeEach(async () => {
    if (!pool) return;
    databaseLock = await pool.connect();
    await databaseLock.query("SELECT pg_advisory_lock(hashtext('junde-postgres-integration-tests'))");
    await pool.query("TRUNCATE export_jobs,audit_logs,submission_question_scores,submission_versions,survey_attempts,object_reconciliation_runs,retention_runs,legal_holds,object_cleanup_jobs,question_answer_edit_session_removals,question_evidence_attachments,question_answer_edit_sessions,question_answers,checkin_exemptions,audit_checkins,assignment_dish_requirements,audit_assignments,audit_campaigns,question_evidence_requirements,questions,questionnaire_versions,questionnaire_templates,question_categories,brands,stores,regions,auth_sessions,password_reset_tokens,phone_verification_challenges,rate_limit_buckets,inspector_registrations,user_roles,role_permissions,user_data_scopes,roles,permissions,users RESTART IDENTITY CASCADE");
    await seedRbac(pool);
    // 分类种子（survey_attempts.current_category 默认 'environment' 有 FK 依赖；TRUNCATE 后必须回种）
    await pool.query("INSERT INTO question_categories (id,code,name,sort_order) VALUES ($1,'environment','环境卫生',1),($2,'service','为客服务',2),($3,'product','产品品质',3)", [uuidv7(), uuidv7(), uuidv7()]);
  });
  afterEach(async () => {
    if (!databaseLock) return;
    await databaseLock.query("SELECT pg_advisory_unlock(hashtext('junde-postgres-integration-tests'))");
    databaseLock.release();
    databaseLock = null;
  });
  afterAll(async () => { await pool?.end(); });

  test("省/市/区三级区域范围导出的 CSV 均含范围内门店提交（不再恒为空）", async () => {
    const cos = fakeCos();
    const requester = await insertUser("ScopeExport");
    const versionId = await insertQuestionnaire(requester);
    const treeA = await insertRegionTree("甲", requester, { storeName: "甲省门店", businessNo: "S-SCOPE-A" });
    const treeB = await insertRegionTree("乙", requester, { storeName: "乙省门店", businessNo: "S-SCOPE-B" });
    await insertSubmission({ storeId: treeA.storeId, versionId, userId: requester, businessNo: "SUB-A" });
    await insertSubmission({ storeId: treeB.storeId, versionId, userId: requester, businessNo: "SUB-B" });

    // 同一份提交分别按省（父的父）、市（父）、区（本级）、store 精确创建导出任务
    const jobs = {
      province: await insertJob({ userId: requester, snapshot: [{ scope_type: "region", region_id: treeA.provinceId }] }),
      city: await insertJob({ userId: requester, snapshot: [{ scope_type: "region", region_id: treeA.cityId }] }),
      district: await insertJob({ userId: requester, snapshot: [{ scope_type: "region", region_id: treeA.districtId }] }),
      store: await insertJob({ userId: requester, snapshot: [{ scope_type: "store", store_id: treeB.storeId }] }),
    };
    const outcome = await runExportJobs({ pool, cos, limit: 10 });
    expect(outcome).toMatchObject({ claimed: 4, completed: 4, failed: 0 });
    expect(cos.uploaded).toHaveLength(4);
    // 逐份按 job 的 storage_key 找到上传体，核对范围内/外门店
    const jobRows = await pool.query("SELECT id,storage_key FROM export_jobs WHERE id=ANY($1)", [Object.values(jobs)]);
    const keysByJob = Object.fromEntries(jobRows.rows.map((row) => [row.id, row.storage_key]));
    const bodyOf = (jobId) => csvText(cos.uploaded.find((upload) => upload.key === keysByJob[jobId]).body);
    for (const [name, jobId] of Object.entries({ province: jobs.province, city: jobs.city, district: jobs.district })) {
      const body = bodyOf(jobId);
      expect(body, `${name} 导出不应为空`).toContain("甲省门店");
      expect(body, `${name} 导出不应含异地门店`).not.toContain("乙省门店");
      // 表头契约不变（保留既有 UTF-8 BOM 前缀）
      expect(body.replace(/^\ufeff/, "").split("\r\n")[0]).toBe('"提交时间","任务","门店编号","门店","区域","探店员","总分","满分","得分率","不得分数"');
    }
    const storeBody = bodyOf(jobs.store);
    expect(storeBody).toContain("乙省门店");
    expect(storeBody).not.toContain("甲省门店");
  });

  test("dashboard 导出取快照 ∩ 当前范围：范围收窄后只导出交集门店，交集为空显式失败", async () => {
    const cos = fakeCos();
    const requester = await insertUser("DashIntersect");
    const versionId = await insertQuestionnaire(requester);
    const treeA = await insertRegionTree("丙", requester, { storeName: "交集门店", businessNo: "S-DASH-A" });
    const treeB = await insertRegionTree("丁", requester, { storeName: "范围外门店", businessNo: "S-DASH-B" });
    await insertSubmission({ storeId: treeA.storeId, versionId, userId: requester, businessNo: "DASH-A", submittedAt: new Date("2026-07-15T10:00:00+08:00") });
    await insertSubmission({ storeId: treeB.storeId, versionId, userId: requester, businessNo: "DASH-B", submittedAt: new Date("2026-07-16T10:00:00+08:00") });
    // 任务创建时快照 = 两家门店；执行前当前范围已收窄为只剩交集门店
    await pool.query("INSERT INTO user_data_scopes (id,user_id,scope_type,store_id) VALUES ($1,$2,'store',$3)", [uuidv7(), requester, treeA.storeId]);
    await insertJob({
      userId: requester, jobKind: "dashboard",
      snapshot: [{ scope_type: "store", store_id: treeA.storeId }, { scope_type: "store", store_id: treeB.storeId }],
      dashboardFilters: { from: "2026-07-01", to: "2026-08-31" },
    });
    expect(await runExportJobs({ pool, cos })).toMatchObject({ claimed: 1, completed: 1 });
    const workbook = await workbookOf(cos.uploaded[0]);
    const storeSheet = workbook.getWorksheet("门店月度得分");
    const values = [];
    for (let row = 1; row <= storeSheet.rowCount; row += 1) for (let column = 1; column <= storeSheet.columnCount; column += 1) values.push(String(storeSheet.getRow(row).getCell(column).value ?? ""));
    const text = values.join("\n");
    expect(text).toContain("交集门店");
    expect(text).not.toContain("范围外门店"); // 快照 ∩ 当前范围 = 当前范围（已收窄）
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(["得分趋势", "门店月度得分", "门店大项得分率", "考核点得分率"]);

    // 交集为空（快照门店已不在当前范围）：显式失败、不产出文件
    const uploadsBefore = cos.uploaded.length;
    const emptyJob = await insertJob({
      userId: requester, jobKind: "dashboard",
      snapshot: [{ scope_type: "store", store_id: treeB.storeId }],
      dashboardFilters: { from: "2026-07-01", to: "2026-08-31" },
    });
    expect(await runExportJobs({ pool, cos })).toMatchObject({ claimed: 1, completed: 0, failed: 1 });
    const failed = await pool.query("SELECT status,failure_code,storage_key FROM export_jobs WHERE id=$1", [emptyJob]);
    expect(failed.rows[0]).toMatchObject({ status: "failed", failure_code: EXPORT_SCOPE_EMPTY, storage_key: null });
    expect(cos.uploaded).toHaveLength(uploadsBefore);
  });

  test("看板导出任务排队后管理员扩权：仍受创建时快照范围约束", async () => {
    const cos = fakeCos();
    const requester = await insertUser("DashExpand");
    const versionId = await insertQuestionnaire(requester);
    const treeA = await insertRegionTree("戊", requester, { storeName: "原范围门店", businessNo: "S-EXP-A" });
    const treeB = await insertRegionTree("己", requester, { storeName: "扩权门店", businessNo: "S-EXP-B" });
    await insertSubmission({ storeId: treeA.storeId, versionId, userId: requester, businessNo: "EXP-A", submittedAt: new Date("2026-07-15T10:00:00+08:00") });
    await insertSubmission({ storeId: treeB.storeId, versionId, userId: requester, businessNo: "EXP-B", submittedAt: new Date("2026-07-16T10:00:00+08:00") });
    // 创建任务时管理员只有区域 A，快照只含 A 的门店
    await pool.query("INSERT INTO user_data_scopes (id,user_id,scope_type,region_id) VALUES ($1,$2,'region',$3)", [uuidv7(), requester, treeA.districtId]);
    await insertJob({
      userId: requester, jobKind: "dashboard",
      snapshot: [{ scope_type: "store", store_id: treeA.storeId }],
      dashboardFilters: { from: "2026-07-01", to: "2026-08-31" },
    });
    // 任务排队后管理员被扩权到区域 B（上传前范围已放大，导出绝不能因此多导出门店）
    await pool.query("INSERT INTO user_data_scopes (id,user_id,scope_type,region_id) VALUES ($1,$2,'region',$3)", [uuidv7(), requester, treeB.districtId]);
    expect(await runExportJobs({ pool, cos })).toMatchObject({ claimed: 1, completed: 1, failed: 0 });
    const workbook = await workbookOf(cos.uploaded[0]);
    const storeSheet = workbook.getWorksheet("门店月度得分");
    const values = [];
    for (let row = 1; row <= storeSheet.rowCount; row += 1) for (let column = 1; column <= storeSheet.columnCount; column += 1) values.push(String(storeSheet.getRow(row).getCell(column).value ?? ""));
    const text = values.join("\n");
    expect(text).toContain("原范围门店");
    expect(text).not.toContain("扩权门店"); // 快照 ∩ 当前范围 = 原快照（扩权不回溯放大已排队任务）
  });
});
