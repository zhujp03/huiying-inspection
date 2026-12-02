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
const PASSWORD = "A-secure-pass";
const TRUNCATE = `object_reconciliation_runs,retention_runs,legal_holds,object_cleanup_jobs,question_answer_edit_session_removals,question_evidence_attachments,question_answer_edit_sessions,question_answers,survey_attempts,checkin_exemptions,audit_checkins,assignment_dish_requirements,audit_assignments,audit_campaigns,question_evidence_requirements,questions,questionnaire_versions,questionnaire_templates,question_categories,brands,stores,regions,auth_sessions,password_reset_tokens,phone_verification_challenges,rate_limit_buckets,inspector_registrations,user_roles,role_permissions,user_data_scopes,roles,permissions,users RESTART IDENTITY CASCADE`;

async function seedUser({ role = "super_admin", username, phone, scope = "all", regionId = null, storeId = null }) {
  const passwordHash = await createPasswordService().hash(PASSWORD);
  const encryptionKey = Buffer.from(config.PHONE_ENCRYPTION_KEY_BASE64, "base64");
  const userId = uuidv7();
  await pool.query(`INSERT INTO users (id,username_display,username_normalized,display_name,phone_ciphertext,phone_lookup_hmac,phone_verified_at,password_hash,status)
    VALUES ($1,$2,$3,'范围测试用户',$4,$5,now(),$6,'approved_active')`,
    [userId, username, username.toLowerCase(), encrypt(encryptionKey, normalizePhone(phone)), hmac(config.AUTH_TOKEN_HMAC_KEY, normalizePhone(phone)), passwordHash]);
  const roleRow = await pool.query("SELECT id FROM roles WHERE code = $1", [role]);
  await pool.query("INSERT INTO user_roles (id,user_id,role_id) VALUES ($1,$2,$3)", [uuidv7(), userId, roleRow.rows[0].id]);
  if (scope === "all") await pool.query("INSERT INTO user_data_scopes (id,user_id,scope_type) VALUES ($1,$2,'all')", [uuidv7(), userId]);
  else if (scope === "region") await pool.query("INSERT INTO user_data_scopes (id,user_id,scope_type,region_id) VALUES ($1,$2,'region',$3)", [uuidv7(), userId, regionId]);
  else if (scope === "store") await pool.query("INSERT INTO user_data_scopes (id,user_id,scope_type,store_id) VALUES ($1,$2,'store',$3)", [uuidv7(), userId, storeId]);
  return { userId, username };
}

async function seedRegion(code, name, level, parentId = null) {
  const id = uuidv7();
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,$2,$3,$4,$5)", [id, name, code, parentId, level]);
  return id;
}

async function seedHierarchy(prefix) {
  const provinceId = await seedRegion(`${prefix}0000`, `${prefix}省`, 1);
  const cityId = await seedRegion(`${prefix}0100`, `${prefix}市`, 2, provinceId);
  const districtAId = await seedRegion(`${prefix}0106`, `${prefix}区甲`, 3, cityId);
  const districtBId = await seedRegion(`${prefix}0107`, `${prefix}区乙`, 3, cityId);
  return { provinceId, cityId, districtAId, districtBId };
}

async function seedStore({ businessNo, name = "范围测试门店", regionId }) {
  const id = uuidv7();
  await pool.query(`INSERT INTO stores (id,business_no,name,region_id,address,latitude_gcj02,longitude_gcj02,coordinate_source,checkin_radius_meters,accuracy_allowance_max_meters,active)
    VALUES ($1,$2,$3,$4,'范围测试地址',25.03,102.71,'poi',300,200,true)`, [id, businessNo, name, regionId]);
  return id;
}

async function seedBrand(name = "范围测试品牌") {
  const id = uuidv7();
  await pool.query("INSERT INTO brands (id,name,active) VALUES ($1,$2,true)", [id, name]);
  return id;
}

async function seedVersion(adminId) {
  const templateId = uuidv7();
  await pool.query("INSERT INTO questionnaire_templates (id,name,mode,created_by) VALUES ($1,'范围测试模板','secret',$2)", [templateId, adminId]);
  const versionId = uuidv7();
  await pool.query("INSERT INTO questionnaire_versions (id,template_id,version_number,status,created_by,published_by,published_at) VALUES ($1,$2,1,'published',$3,$3,now())", [versionId, templateId, adminId]);
  return versionId;
}

async function login(app, username) {
  const response = await app.inject({ method: "POST", url: "/api/admin/auth/login", payload: { username, password: PASSWORD } });
  expect(response.statusCode, response.body).toBe(200);
  return { cookie: response.headers["set-cookie"], "x-csrf-token": response.json().csrfToken };
}

const storePayload = ({ businessNo, name, brandId, regionId, revision }) => ({
  businessNo, name, brandId, regionId, address: "范围测试地址", latitudeGcj02: 25.03, longitudeGcj02: 102.71,
  coordinateSource: "poi", radiusMeters: 300, accuracyAllowanceMaxMeters: 200, locationVerified: true, active: true,
  ...(revision === undefined ? {} : { revision }),
});

const write = (app, method, url, headers, payload) => app.inject({ method, url, headers: { ...headers, "idempotency-key": uuidv7() }, payload });

describe.sequential("store, campaign and region write scope guards", () => {
  beforeEach(async () => {
    if (!pool) return;
    databaseLock = await pool.connect();
    await databaseLock.query("SELECT pg_advisory_lock(hashtext('junde-stores-scope-integration-tests'))");
    await pool.query(`TRUNCATE ${TRUNCATE}`);
    await seedRbac(pool);
    await pool.query("INSERT INTO question_categories (id,code,name,sort_order) VALUES ($1,'environment','环境卫生',1),($2,'service','为客服务',2),($3,'product','产品品质',3)", [uuidv7(), uuidv7(), uuidv7()]);
  });
  afterEach(async () => {
    if (!databaseLock) return;
    await databaseLock.query("SELECT pg_advisory_unlock(hashtext('junde-stores-scope-integration-tests'))");
    databaseLock.release();
    databaseLock = null;
  });
  afterAll(async () => { await pool?.end(); });

  test("POST /stores validates the region inside the transaction and rolls back dirty rows", async () => {
    const admin = await seedUser({ username: "StoreAdmin", phone: "13500000001" });
    const { provinceId, cityId, districtAId } = await seedHierarchy("31");
    const brandId = await seedBrand();
    const app = buildApp({ config, pool, logger: false, providers });
    const headers = await login(app, admin.username);

    const missing = await write(app, "POST", "/api/admin/stores", headers, storePayload({ businessNo: "S-100", name: "不存在区域门店", brandId, regionId: uuidv7() }));
    expect(missing.statusCode, missing.body).toBe(422);
    expect(missing.json().error.code).toBe("REGION_NOT_FOUND");

    const province = await write(app, "POST", "/api/admin/stores", headers, storePayload({ businessNo: "S-101", name: "省级门店", brandId, regionId: provinceId }));
    expect(province.statusCode, province.body).toBe(422);
    expect(province.json().error.code).toBe("REGION_LEVEL_INVALID");

    const city = await write(app, "POST", "/api/admin/stores", headers, storePayload({ businessNo: "S-102", name: "市级门店", brandId, regionId: cityId }));
    expect(city.statusCode, city.body).toBe(422);
    expect(city.json().error.code).toBe("REGION_LEVEL_INVALID");

    // 校验失败的请求不得留下任何门店行（事务回滚，而非先 INSERT 后 422）
    expect((await pool.query("SELECT count(*)::int n FROM stores WHERE business_no LIKE 'S-10%'")).rows[0].n).toBe(0);

    const created = await write(app, "POST", "/api/admin/stores", headers, storePayload({ businessNo: "S-103", name: "区县门店", brandId, regionId: districtAId }));
    expect(created.statusCode, created.body).toBe(201);
    expect(created.json().store).toMatchObject({ businessNo: "S-103", regionId: districtAId });
    await app.close();
  });

  test("POST /stores rejects an out-of-scope region and keeps the table clean", async () => {
    const { provinceId: scopedProvince } = await seedHierarchy("31");
    const { districtAId: foreignDistrict } = await seedHierarchy("32");
    const brandId = await seedBrand();
    const admin = await seedUser({ role: "admin", username: "RegionAdmin", phone: "13500000002", scope: "region", regionId: scopedProvince });
    const app = buildApp({ config, pool, logger: false, providers });
    const headers = await login(app, admin.username);
    const denied = await write(app, "POST", "/api/admin/stores", headers, storePayload({ businessNo: "S-200", name: "越权门店", brandId, regionId: foreignDistrict }));
    expect(denied.statusCode, denied.body).toBe(403);
    expect(denied.json().error.code).toBe("SCOPE_FORBIDDEN");
    expect((await pool.query("SELECT count(*)::int n FROM stores WHERE business_no='S-200'")).rows[0].n).toBe(0);
    await app.close();
  });

  test("PATCH /stores/:id enforces store scope, validates region changes and maps conflicts without 500", async () => {
    const { districtAId, districtBId, cityId } = await seedHierarchy("31");
    const brandId = await seedBrand();
    const ownStoreId = await seedStore({ businessNo: "S-300", name: "辖内门店", regionId: districtAId });
    const foreignStoreId = await seedStore({ businessNo: "S-301", name: "辖外门店", regionId: districtBId });
    const scoped = await seedUser({ role: "admin", username: "StoreScopedAdmin", phone: "13500000003", scope: "store", storeId: ownStoreId });
    const app = buildApp({ config, pool, logger: false, providers });
    const headers = await login(app, scoped.username);

    const invalidId = await write(app, "PATCH", "/api/admin/stores/not-a-uuid", headers, storePayload({ businessNo: "S-300", name: "辖内门店", brandId, regionId: districtAId, revision: 0 }));
    expect(invalidId.statusCode, invalidId.body).toBe(422);
    expect(invalidId.json().error.code).toBe("VALIDATION_FAILED");

    const foreign = await write(app, "PATCH", `/api/admin/stores/${foreignStoreId}`, headers, storePayload({ businessNo: "S-301", name: "辖外门店", brandId, regionId: districtBId, revision: 0 }));
    expect(foreign.statusCode, foreign.body).toBe(403);
    expect(foreign.json().error.code).toBe("SCOPE_FORBIDDEN");

    // store 范围管理员即使改的是自己门店，也不允许把门店挪到其他区域
    const moveRegion = await write(app, "PATCH", `/api/admin/stores/${ownStoreId}`, headers, storePayload({ businessNo: "S-300", name: "辖内门店", brandId, regionId: districtBId, revision: 0 }));
    expect(moveRegion.statusCode, moveRegion.body).toBe(403);
    expect(moveRegion.json().error.code).toBe("SCOPE_FORBIDDEN");
    expect((await pool.query("SELECT region_id FROM stores WHERE id=$1", [ownStoreId])).rows[0].region_id).toBe(districtAId);

    const sameRegion = await write(app, "PATCH", `/api/admin/stores/${ownStoreId}`, headers, storePayload({ businessNo: "S-300", name: "辖内门店改名", brandId, regionId: districtAId, revision: 0 }));
    expect(sameRegion.statusCode, sameRegion.body).toBe(200);
    expect(sameRegion.json().store).toMatchObject({ name: "辖内门店改名", revision: 1 });

    // 全范围管理员可以改区域；非法区域/层级仍按业务码拒绝
    const full = await seedUser({ username: "FullStoreAdmin", phone: "13500000004" });
    const fullHeaders = await login(app, full.username);
    const moved = await write(app, "PATCH", `/api/admin/stores/${ownStoreId}`, fullHeaders, storePayload({ businessNo: "S-300", name: "辖内门店改名", brandId, regionId: districtBId, revision: 1 }));
    expect(moved.statusCode, moved.body).toBe(200);
    expect(moved.json().store.regionId).toBe(districtBId);

    const missingRegion = await write(app, "PATCH", `/api/admin/stores/${ownStoreId}`, fullHeaders, storePayload({ businessNo: "S-300", name: "辖内门店改名", brandId, regionId: uuidv7(), revision: 2 }));
    expect(missingRegion.statusCode, missingRegion.body).toBe(422);
    expect(missingRegion.json().error.code).toBe("REGION_NOT_FOUND");

    const levelRegion = await write(app, "PATCH", `/api/admin/stores/${ownStoreId}`, fullHeaders, storePayload({ businessNo: "S-300", name: "辖内门店改名", brandId, regionId: cityId, revision: 2 }));
    expect(levelRegion.statusCode, levelRegion.body).toBe(422);
    expect(levelRegion.json().error.code).toBe("REGION_LEVEL_INVALID");

    const duplicate = await write(app, "PATCH", `/api/admin/stores/${ownStoreId}`, fullHeaders, storePayload({ businessNo: "S-301", name: "辖内门店改名", brandId, regionId: districtBId, revision: 2 }));
    expect(duplicate.statusCode, duplicate.body).toBe(409);
    expect(duplicate.json().error.code).toBe("STORE_CONFLICT");
    await app.close();
  });

  test("PATCH /stores/:id maps a foreign-key violation caused by a concurrent region delete to 422", async () => {
    const { districtAId, cityId } = await seedHierarchy("31");
    const districtCId = await seedRegion("310108", "区丙", 3, cityId);
    const brandId = await seedBrand();
    const storeId = await seedStore({ businessNo: "S-500", name: "并发删除门店", regionId: districtAId });
    const admin = await seedUser({ username: "ForeignKeyAdmin", phone: "13500000008" });
    const app = buildApp({ config, pool, logger: false, providers });
    const headers = await login(app, admin.username);

    // 删除持锁未提交：PATCH 的区域校验仍能看到该行，但 UPDATE 的外键检查会阻塞在删除锁上，
    // 删除提交后检查失败（23503），必须映射成业务错误而不是 500。
    const deleter = await pool.connect();
    try {
      await deleter.query("BEGIN");
      await deleter.query("DELETE FROM regions WHERE id=$1", [districtCId]);
      const pending = write(app, "PATCH", `/api/admin/stores/${storeId}`, headers, storePayload({ businessNo: "S-500", name: "并发删除门店", brandId, regionId: districtCId, revision: 0 }));
      await new Promise((resolve) => setTimeout(resolve, 500));
      await deleter.query("COMMIT");
      const response = await pending;
      expect(response.statusCode, response.body).toBe(422);
      expect(response.json().error.code).toBe("REGION_NOT_FOUND");
    } finally {
      deleter.release();
    }
    expect((await pool.query("SELECT region_id,revision FROM stores WHERE id=$1", [storeId])).rows[0]).toMatchObject({ region_id: districtAId, revision: "0" });
    await app.close();
  });

  test("PATCH /campaigns/:id scopes the new store and returns real assignment counts", async () => {
    const { provinceId: provinceA, districtAId } = await seedHierarchy("31");
    const { districtAId: districtB } = await seedHierarchy("32");
    const admin = await seedUser({ username: "CampaignFullAdmin", phone: "13500000005" });
    const scoped = await seedUser({ role: "admin", username: "CampaignScopedAdmin", phone: "13500000006", scope: "region", regionId: provinceA });
    const storeA = await seedStore({ businessNo: "S-400", name: "任务门店甲", regionId: districtAId });
    const storeB = await seedStore({ businessNo: "S-401", name: "任务门店乙", regionId: districtB });
    const versionId = await seedVersion(admin.userId);
    const campaignId = uuidv7();
    const startsAt = new Date(Date.now() + 3_600_000);
    const dueAt = new Date(Date.now() + 7_200_000);
    const deadlineAt = new Date(Date.now() + 10_800_000);
    await pool.query(`INSERT INTO audit_campaigns (id,business_no,name,store_id,starts_at,due_at,questionnaire_deadline_at,status,created_by)
      VALUES ($1,'C-400','范围任务',$2,$3,$4,$5,'draft',$6)`, [campaignId, storeA, startsAt, dueAt, deadlineAt, admin.userId]);
    const inspectors = [];
    for (const [index, status] of ["draft", "overdue", "cancelled"].entries()) {
      inspectors.push((await seedUser({ role: "inspector", username: `CampaignInspector${index}`, phone: `1370000000${index}`, scope: "none" })).userId);
      const cancelled = status === "cancelled";
      await pool.query(`INSERT INTO audit_assignments (id,business_no,campaign_id,inspector_id,questionnaire_version_id,task_type,starts_at,due_at,budget_limit_cents,status,created_by,cancelled_by,cancelled_at,cancel_reason)
        VALUES ($1,$2,$3,$4,$5,'secret',$6,$7,0,$8,$4,$9::uuid,$10::timestamptz,$11)`,
        [uuidv7(), `A-40${index}`, campaignId, inspectors[index], versionId, startsAt, dueAt, status, cancelled ? admin.userId : null, cancelled ? new Date() : null, cancelled ? "测试取消" : null]);
    }
    const body = { name: "范围任务", startsAt: startsAt.toISOString(), dueAt: dueAt.toISOString(), questionnaireDeadlineAt: deadlineAt.toISOString(), commonInstruction: "", revision: 0 };
    const app = buildApp({ config, pool, logger: false, providers });

    const scopedHeaders = await login(app, scoped.username);
    const denied = await write(app, "PATCH", `/api/admin/campaigns/${campaignId}`, scopedHeaders, { ...body, storeId: storeB });
    expect(denied.statusCode, denied.body).toBe(403);
    expect(denied.json().error.code).toBe("SCOPE_FORBIDDEN");
    expect((await pool.query("SELECT store_id,revision FROM audit_campaigns WHERE id=$1", [campaignId])).rows[0]).toMatchObject({ store_id: storeA, revision: "0" });

    const sameStore = await write(app, "PATCH", `/api/admin/campaigns/${campaignId}`, scopedHeaders, { ...body, storeId: storeA });
    expect(sameStore.statusCode, sameStore.body).toBe(200);
    expect(sameStore.json().campaign).toMatchObject({ storeName: "任务门店甲", assignmentCount: 3, overdueCount: 1 });
    expect((await pool.query("SELECT store_id FROM audit_campaigns WHERE id=$1", [campaignId])).rows[0].store_id).toBe(storeA);

    const fullHeaders = await login(app, admin.username);
    const moved = await write(app, "PATCH", `/api/admin/campaigns/${campaignId}`, fullHeaders, { ...body, storeId: storeB, revision: 1 });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(moved.json().campaign).toMatchObject({ storeName: "任务门店乙", assignmentCount: 3, overdueCount: 1 });
    expect((await pool.query("SELECT store_id FROM audit_campaigns WHERE id=$1", [campaignId])).rows[0].store_id).toBe(storeB);
    await app.close();
  });

  test("POST /regions rejects attaching a fourth level under a level-3 parent", async () => {
    const admin = await seedUser({ username: "RegionWriteAdmin", phone: "13500000007" });
    const { cityId, districtAId } = await seedHierarchy("31");
    const app = buildApp({ config, pool, logger: false, providers });
    const headers = await login(app, admin.username);

    const fourth = await write(app, "POST", "/api/admin/regions", headers, { name: "第四级区域", code: "310108", parentId: districtAId });
    expect(fourth.statusCode, fourth.body).toBe(422);
    expect(fourth.json().error.code).toBe("REGION_HIERARCHY_INVALID");
    expect((await pool.query("SELECT count(*)::int n FROM regions WHERE code='310108'")).rows[0].n).toBe(0);

    const third = await write(app, "POST", "/api/admin/regions", headers, { name: "新街区", code: "310109", parentId: cityId });
    expect(third.statusCode, third.body).toBe(201);
    expect(third.json().region).toMatchObject({ code: "310109", level: 3, parentId: cityId });
    await app.close();
  });
});
