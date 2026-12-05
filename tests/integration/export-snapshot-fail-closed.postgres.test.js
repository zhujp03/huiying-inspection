import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { buildApp } from "../../apps/api/src/app.js";
import { createPasswordService } from "../../apps/api/src/auth/passwords.js";
import { uuidv7 } from "../../apps/api/src/ids.js";
import { seedRbac } from "../../db/seeds/rbac.mjs";

import { assertIntegrationTestDatabase } from "../helpers/test-database-guard.mjs";

// 集成测试会清空业务表：误指向开发库时立即失败而不是清空数据。
assertIntegrationTestDatabase();

// 导出任务的范围快照复核必须 fail-closed：非全范围管理员的任务若快照缺失/为空（列 NOT NULL，
// 缺失形态为 JSON null）就无法证明仍在范围内——列表映射 failed + SCOPE_FORBIDDEN、详情 403，
// 不再按「没有条目要检查」放行。快照仍覆盖当前范围的照常签发下载链接；全范围管理员不受影响。

const connectionString = process.env.DATABASE_URL;
const test = connectionString ? it.sequential : it.skip;
const pool = connectionString ? new pg.Pool({ connectionString, max: 10 }) : null;
let databaseLock = null;
const config = {
  NODE_ENV: "test", API_REQUEST_TIMEOUT_MS: 12000, AUTH_HASH_MAX_CONCURRENCY: 2, AUTH_HASH_MAX_QUEUE: 8,
  AUTH_TOKEN_HMAC_KEY: "auth-test-key-auth-test-key-auth-test-key", PHONE_ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 7).toString("base64"),
};

let phoneSequence = 300;
async function insertUser(username, displayName) {
  const userId = uuidv7();
  const { encrypt, hmac: phoneHmac, normalizePhone } = await import("../../apps/api/src/auth/crypto.js");
  const phoneKey = Buffer.from(config.PHONE_ENCRYPTION_KEY_BASE64, "base64");
  phoneSequence += 1;
  const normalizedPhone = normalizePhone(`138000${String(phoneSequence).padStart(5, "0")}`);
  await pool.query("INSERT INTO users (id,username_display,username_normalized,display_name,phone_ciphertext,phone_lookup_hmac,phone_verified_at,password_hash,status) VALUES ($1,$2,$3,$4,$5,$6,now(),$7,'approved_active')",
    [userId, username, username, displayName, encrypt(phoneKey, normalizedPhone), phoneHmac(config.AUTH_TOKEN_HMAC_KEY, normalizedPhone), await createPasswordService().hash("a-secure-password")]);
  return userId;
}

// 省 → 市 → 区：区域管理员的范围取市级，快照可用市级（三层祖先链覆盖）表达
async function createWorld() {
  const superAdminId = await insertUser("snapadmin", "快照超管");
  const regionAdminId = await insertUser("snapregion", "快照区域管理员");
  const superAdminRole = await pool.query("SELECT id FROM roles WHERE code = 'super_admin'");
  await pool.query("INSERT INTO user_roles (id,user_id,role_id) VALUES ($1,$2,$3)", [uuidv7(), superAdminId, superAdminRole.rows[0].id]);
  await pool.query("INSERT INTO user_data_scopes (id,user_id,scope_type) VALUES ($1,$2,'all')", [uuidv7(), superAdminId]);
  const adminRole = await pool.query("SELECT id FROM roles WHERE code = 'admin'");
  await pool.query("INSERT INTO user_roles (id,user_id,role_id) VALUES ($1,$2,$3)", [uuidv7(), regionAdminId, adminRole.rows[0].id]);
  const provinceId = uuidv7(); const cityId = uuidv7(); const regionId = uuidv7();
  await pool.query("INSERT INTO regions (id,name,code,level) VALUES ($1,'上海市','310000',1)", [provinceId]);
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,'市辖区','310100',$2,2)", [cityId, provinceId]);
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,'静安区','310106',$2,3)", [regionId, cityId]);
  const storeId = uuidv7();
  await pool.query("INSERT INTO stores (id,business_no,name,region_id,address,latitude_gcj02,longitude_gcj02,coordinate_source,location_verified_at,location_verified_by) VALUES ($1,'S-SNAP','快照门店',$2,'测试地址',31.2304,121.4737,'poi',now(),$3)", [storeId, regionId, superAdminId]);
  await pool.query("INSERT INTO user_data_scopes (id,user_id,scope_type,region_id) VALUES ($1,$2,'region',$3)", [uuidv7(), regionAdminId, cityId]);

  const cos = {
    exportConfigured: true,
    createExportDownloadUrl: async (key) => ({ url: `https://private.example.test/${key}`, expiresAt: new Date(Date.now() + 60_000).toISOString() }),
  };
  const app = buildApp({ config, pool, storage: cos, logger: false, providers: { verifyCaptcha: async () => true, sendSms: async () => ({ messageId: "test" }) } });
  const login = async (username) => {
    const response = await app.inject({ method: "POST", url: "/api/admin/auth/login", payload: { username, password: "a-secure-password" } });
    expect(response.statusCode, response.body).toBe(200);
    return { cookie: response.headers["set-cookie"], "x-csrf-token": response.json().csrfToken };
  };
  return { app, superAdminId, regionAdminId, cityId, storeId, superHeaders: await login("snapadmin"), regionHeaders: await login("snapregion") };
}

// 直插一条 succeeded 任务（满足「succeeded 必有文件三元组」约束）。
// scope_snapshot_json 为 NOT NULL 列：缺失快照用 JSON null（'null'::jsonb，node-pg 解码为 JS null）表达。
async function insertSucceededJob({ userId, snapshot, storageKey }) {
  const id = uuidv7();
  await pool.query(`INSERT INTO export_jobs (id,requested_by,scope_snapshot_json,filters_json,job_kind,status,storage_key,file_name,completed_at,expires_at)
    VALUES ($1,$2,$3::jsonb,$4,'submissions','succeeded',$5,'提交记录导出.csv',now(),now()+INTERVAL '7 days')`,
  [id, userId, snapshot === undefined ? "null" : JSON.stringify(snapshot), JSON.stringify({ kind: "submissions", filters: {} }), storageKey]);
  return id;
}

const itemOf = (body, id) => body.items.find((item) => item.id === id);

describe.sequential("PostgreSQL export scope snapshot fail-closed", () => {
  beforeEach(async () => {
    if (!pool) return;
    databaseLock = await pool.connect();
    await databaseLock.query("SELECT pg_advisory_lock(hashtext('junde-postgres-integration-tests'))");
    await pool.query("TRUNCATE export_jobs,audit_logs,submission_question_scores,submission_versions,survey_attempts,object_reconciliation_runs,retention_runs,legal_holds,object_cleanup_jobs,question_answer_edit_session_removals,question_evidence_attachments,question_answer_edit_sessions,question_answers,checkin_exemptions,audit_checkins,assignment_dish_requirements,audit_assignments,audit_campaigns,question_evidence_requirements,questions,questionnaire_versions,questionnaire_templates,question_categories,brands,stores,regions,auth_sessions,password_reset_tokens,phone_verification_challenges,rate_limit_buckets,inspector_registrations,user_roles,role_permissions,user_data_scopes,roles,permissions,users RESTART IDENTITY CASCADE");
    await seedRbac(pool);
    await pool.query("INSERT INTO question_categories (id,code,name,sort_order) VALUES ($1,'environment','环境卫生',1),($2,'service','为客服务',2),($3,'product','产品品质',3)", [uuidv7(), uuidv7(), uuidv7()]);
  });
  afterEach(async () => {
    if (!databaseLock) return;
    await databaseLock.query("SELECT pg_advisory_unlock(hashtext('junde-postgres-integration-tests'))");
    databaseLock.release();
    databaseLock = null;
  });
  afterAll(async () => { await pool?.end(); });

  test("区域管理员：快照为空数组或缺失时列表映射 failed + SCOPE_FORBIDDEN、详情 403；快照覆盖当前范围时照常可用", async () => {
    const { app, regionAdminId, cityId, regionHeaders } = await createWorld();
    const emptyKey = `exports/${uuidv7()}/empty-snapshot.csv`;
    const nullKey = `exports/${uuidv7()}/null-snapshot.csv`;
    const coveredKey = `exports/${uuidv7()}/covered-snapshot.csv`;
    const emptyJob = await insertSucceededJob({ userId: regionAdminId, snapshot: [], storageKey: emptyKey });
    const nullJob = await insertSucceededJob({ userId: regionAdminId, snapshot: undefined, storageKey: nullKey });
    const coveredJob = await insertSucceededJob({ userId: regionAdminId, snapshot: [{ scope_type: "region", region_id: cityId }], storageKey: coveredKey });
    // 缺失快照在 DB 里是 JSON null（列 NOT NULL），node-pg 解码为 JS null：确认测试前提成立
    const stored = await pool.query("SELECT scope_snapshot_json FROM export_jobs WHERE id=$1", [nullJob]);
    expect(stored.rows[0].scope_snapshot_json).toBeNull();

    const list = await app.inject({ method: "GET", url: "/api/admin/exports", headers: { cookie: regionHeaders.cookie } });
    expect(list.statusCode, list.body).toBe(200);
    for (const id of [emptyJob, nullJob]) {
      expect(itemOf(list.json(), id), id).toMatchObject({ status: "failed", failureCode: "SCOPE_FORBIDDEN", downloadUrl: null });
    }
    expect(itemOf(list.json(), coveredJob)).toMatchObject({ status: "succeeded", failureCode: null, downloadUrl: `https://private.example.test/${coveredKey}` });
    // 视图映射不写库：快照为空的成功任务 DB 行仍是 succeeded
    const rows = await pool.query("SELECT id,status FROM export_jobs WHERE id=ANY($1)", [[emptyJob, nullJob, coveredJob]]);
    expect(Object.fromEntries(rows.rows.map((row) => [row.id, row.status]))).toEqual({ [emptyJob]: "succeeded", [nullJob]: "succeeded", [coveredJob]: "succeeded" });

    for (const id of [emptyJob, nullJob]) {
      const detail = await app.inject({ method: "GET", url: `/api/admin/exports/${id}`, headers: { cookie: regionHeaders.cookie } });
      expect(detail.statusCode, `${id}: ${detail.body}`).toBe(403);
      expect(detail.json().error.code).toBe("SCOPE_FORBIDDEN");
    }
    const covered = await app.inject({ method: "GET", url: `/api/admin/exports/${coveredJob}`, headers: { cookie: regionHeaders.cookie } });
    expect(covered.statusCode, covered.body).toBe(200);
    expect(covered.json()).toMatchObject({ status: "succeeded", downloadUrl: `https://private.example.test/${coveredKey}` });
    await app.close();
  });

  test("全范围管理员：空数组或缺失快照不被拒绝（列表可下载、详情 200）", async () => {
    const { app, superAdminId, superHeaders } = await createWorld();
    const emptyKey = `exports/${uuidv7()}/super-empty.csv`;
    const nullKey = `exports/${uuidv7()}/super-null.csv`;
    const emptyJob = await insertSucceededJob({ userId: superAdminId, snapshot: [], storageKey: emptyKey });
    const nullJob = await insertSucceededJob({ userId: superAdminId, snapshot: undefined, storageKey: nullKey });

    const list = await app.inject({ method: "GET", url: "/api/admin/exports", headers: { cookie: superHeaders.cookie } });
    expect(list.statusCode, list.body).toBe(200);
    expect(itemOf(list.json(), emptyJob)).toMatchObject({ status: "succeeded", failureCode: null, downloadUrl: `https://private.example.test/${emptyKey}` });
    expect(itemOf(list.json(), nullJob)).toMatchObject({ status: "succeeded", failureCode: null, downloadUrl: `https://private.example.test/${nullKey}` });

    for (const [id, key] of [[emptyJob, emptyKey], [nullJob, nullKey]]) {
      const detail = await app.inject({ method: "GET", url: `/api/admin/exports/${id}`, headers: { cookie: superHeaders.cookie } });
      expect(detail.statusCode, `${id}: ${detail.body}`).toBe(200);
      expect(detail.json()).toMatchObject({ status: "succeeded", downloadUrl: `https://private.example.test/${key}` });
    }
    await app.close();
  });
});
