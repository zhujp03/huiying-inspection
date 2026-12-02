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
const MIN = 60_000;
const iso = (offsetMs) => new Date(Date.now() + offsetMs).toISOString();

async function seedWorld() {
  const passwords = createPasswordService();
  const passwordHash = await passwords.hash("A-secure-pass");
  const encryptionKey = Buffer.from(config.PHONE_ENCRYPTION_KEY_BASE64, "base64");
  const adminId = uuidv7();
  const inspectorId = uuidv7();
  await pool.query(`INSERT INTO users (id,username_display,username_normalized,display_name,phone_ciphertext,phone_lookup_hmac,phone_verified_at,password_hash,status)
    VALUES ($1,'CancelAdmin','canceladmin','取消管理员',$2,$3,now(),$5,'approved_active'),($4,'CancelInspector','cancelinspector','取消探员',$6,$7,now(),$5,'approved_active')`,
    [adminId, encrypt(encryptionKey, normalizePhone("13600000031")), hmac(config.AUTH_TOKEN_HMAC_KEY, normalizePhone("13600000031")), inspectorId, passwordHash, encrypt(encryptionKey, normalizePhone("13800000031")), hmac(config.AUTH_TOKEN_HMAC_KEY, normalizePhone("13800000031"))]);
  const adminRole = await pool.query("SELECT id FROM roles WHERE code = 'admin'");
  const inspectorRole = await pool.query("SELECT id FROM roles WHERE code = 'inspector'");
  await pool.query("INSERT INTO user_roles (id,user_id,role_id) VALUES ($1,$2,$3)", [uuidv7(), adminId, adminRole.rows[0].id]);
  await pool.query("INSERT INTO user_roles (id,user_id,role_id) VALUES ($1,$2,$3)", [uuidv7(), inspectorId, inspectorRole.rows[0].id]);
  await pool.query("INSERT INTO user_data_scopes (id,user_id,scope_type) VALUES ($1,$2,'all')", [uuidv7(), adminId]);
  const provinceId = uuidv7(); const cityId = uuidv7(); const regionId = uuidv7(); const storeId = uuidv7();
  await pool.query("INSERT INTO regions (id,name,code,level) VALUES ($1,'上海市','310000',1)", [provinceId]);
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,'市辖区','310100',$2,2)", [cityId, provinceId]);
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,'静安区','310106',$2,3)", [regionId, cityId]);
  await pool.query("INSERT INTO stores (id,business_no,name,region_id,address,latitude_gcj02,longitude_gcj02,coordinate_source,location_verified_at,location_verified_by) VALUES ($1,'S-031','取消测试门店',$2,'地址',31.2304,121.4737,'poi',now(),$3)", [storeId, regionId, adminId]);
  const templateId = uuidv7(); const versionId = uuidv7();
  await pool.query("INSERT INTO questionnaire_templates (id,name,mode,created_by) VALUES ($1,'取消测试问卷','secret',$2)", [templateId, adminId]);
  await pool.query("INSERT INTO questionnaire_versions (id,template_id,version_number,status,created_by,published_by,published_at) VALUES ($1,$2,1,'published',$3,$3,now())", [versionId, templateId, adminId]);
  await pool.query("INSERT INTO questions (id,version_id,question_key,question_number,category,text,max_score,enabled,sort_order) VALUES (gen_random_uuid(),$1,'q1',1,'environment','门店整洁',2,true,1)", [versionId]);
  return { adminId, inspectorId, storeId, versionId };
}

async function adminHeaders(app) {
  const login = await app.inject({ method: "POST", url: "/api/admin/auth/login", payload: { username: "CancelAdmin", password: "A-secure-pass" } });
  expect(login.statusCode, login.body).toBe(200);
  return { cookie: login.headers["set-cookie"], "x-csrf-token": login.json().csrfToken };
}

const adminWrite = (headers) => ({ ...headers, "idempotency-key": uuidv7() });

// 真实链路建任务 + 指派 + 发布；window 决定是否已开始/已逾期。
async function createPublishedCampaign(app, headers, world, window = {}) {
  const startsAt = window.startsAt || iso(-20 * MIN);
  const dueAt = window.dueAt || iso(2 * 60 * MIN);
  const campaignStartsAt = window.campaignStartsAt || startsAt;
  const campaignDueAt = window.campaignDueAt || iso(3 * 60 * MIN);
  const campaign = await app.inject({ method: "POST", url: "/api/admin/campaigns", headers: adminWrite(headers), payload: { name: "取消任务", storeId: world.storeId, startsAt: campaignStartsAt, dueAt: campaignDueAt, questionnaireDeadlineAt: iso(4 * 60 * MIN), commonInstruction: "" } });
  expect(campaign.statusCode, campaign.body).toBe(201);
  const campaignId = campaign.json().campaign.id;
  const assignment = await app.inject({ method: "POST", url: `/api/admin/campaigns/${campaignId}/assignments`, headers: adminWrite(headers), payload: { inspectorId: world.inspectorId, questionnaireVersionId: world.versionId, taskType: "secret", startsAt, dueAt, budgetLimit: 0, receiptRequired: false, specialInstruction: "", campaignRevision: 0 } });
  expect(assignment.statusCode, assignment.body).toBe(201);
  const published = await app.inject({ method: "POST", url: `/api/admin/campaigns/${campaignId}/publish`, headers: adminWrite(headers), payload: { revision: 1 } });
  expect(published.statusCode, published.body).toBe(200);
  return { campaignId, assignmentId: assignment.json().id };
}

const campaignRevision = async (campaignId) => Number((await pool.query("SELECT revision FROM audit_campaigns WHERE id=$1", [campaignId])).rows[0].revision);

const cancelCampaign = (app, headers, campaignId, revision, reason = "管理员整体取消") => app.inject({ method: "POST", url: `/api/admin/campaigns/${campaignId}/cancel`, headers: adminWrite(headers), payload: { revision, reason } });

describe.sequential("campaign cancel lease and revision guards", () => {
  beforeEach(async () => {
    if (!pool) return;
    databaseLock = await pool.connect();
    await databaseLock.query("SELECT pg_advisory_lock(hashtext('junde-campaign-cancel-lease-tests'))");
    await pool.query("TRUNCATE audit_logs, idempotency_keys, submission_versions, submission_question_scores, question_answers, survey_attempts, question_answer_edit_sessions, question_evidence_attachments, checkin_exemptions, audit_checkins, assignment_dish_requirements, audit_assignments, audit_campaigns, question_evidence_requirements, questions, questionnaire_versions, questionnaire_templates, brands, stores, regions, auth_sessions, password_reset_tokens, phone_verification_challenges, rate_limit_buckets, inspector_registrations, user_roles, role_permissions, user_data_scopes, roles, permissions, users RESTART IDENTITY CASCADE");
    await seedRbac(pool);
  });
  afterEach(async () => {
    if (!databaseLock) return;
    await databaseLock.query("SELECT pg_advisory_unlock(hashtext('junde-campaign-cancel-lease-tests'))");
    databaseLock.release();
    databaseLock = null;
  });
  afterAll(async () => { await pool?.end(); });

  test("rejects the cancel while an unexpired questionnaire_submit lease exists, then cancels after it expires", async () => {
    const world = await seedWorld();
    const app = buildApp({ config, pool, logger: false, providers });
    const headers = await adminHeaders(app);
    const { campaignId, assignmentId } = await createPublishedCampaign(app, headers, world);
    await pool.query("UPDATE audit_assignments SET status='in_progress',started_at=now(),checked_in_at=now() WHERE id=$1", [assignmentId]);
    const attemptId = uuidv7();
    await pool.query("INSERT INTO survey_attempts (id,assignment_id,questionnaire_version_id,mode,status) VALUES ($1,$2,$3,'secret','draft')", [attemptId, assignmentId, world.versionId]);
    const keyId = uuidv7();
    await pool.query(`INSERT INTO idempotency_keys (id,actor_id,scope,idempotency_key,request_hash,attempt_id,status,locked_by,locked_at,lease_expires_at)
      VALUES ($1,$2,'questionnaire_submit',$3,$4,$5,'processing',$6,now(),now()+interval '30 seconds')`, [keyId, world.inspectorId, uuidv7(), "a".repeat(64), attemptId, uuidv7()]);
    const revision = await campaignRevision(campaignId);
    const blocked = await cancelCampaign(app, headers, campaignId, revision);
    expect(blocked.statusCode, blocked.body).toBe(409);
    expect(blocked.json().error.code).toBe("SUBMIT_IN_PROGRESS");
    expect((await pool.query("SELECT status FROM audit_campaigns WHERE id=$1", [campaignId])).rows[0].status).not.toBe("cancelled");
    // 租约过期后同一 revision 的取消请求放行，且只完成一次取消
    await pool.query("UPDATE idempotency_keys SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [keyId]);
    const cancelled = await cancelCampaign(app, headers, campaignId, revision);
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    expect(cancelled.json().campaign).toMatchObject({ status: "cancelled" });
    expect((await pool.query("SELECT status FROM audit_assignments WHERE id=$1", [assignmentId])).rows[0].status).toBe("cancelled");
    await app.close();
  });

  test("accepts the pre-advance revision when the same transaction advances an overdue assignment", async () => {
    const world = await seedWorld();
    const app = buildApp({ config, pool, logger: false, providers });
    const headers = await adminHeaders(app);
    const { campaignId, assignmentId } = await createPublishedCampaign(app, headers, world, { startsAt: iso(-2 * 60 * MIN), dueAt: iso(-5 * MIN), campaignStartsAt: iso(-2 * 60 * MIN), campaignDueAt: iso(60 * MIN) });
    const revision = await campaignRevision(campaignId);
    const cancelled = await cancelCampaign(app, headers, campaignId, revision);
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    // 逾期推进（campaign +1）后取消（再 +1）：响应返回取消后的最新 revision。
    expect(cancelled.json().campaign).toMatchObject({ status: "cancelled", revision: revision + 2 });
    expect((await pool.query("SELECT status FROM audit_assignments WHERE id=$1", [assignmentId])).rows[0].status).toBe("cancelled");
    await app.close();
  });

  test("cancels draft assignments together with the draft campaign and leaves none behind", async () => {
    const world = await seedWorld();
    const app = buildApp({ config, pool, logger: false, providers });
    const headers = await adminHeaders(app);
    const startsAt = iso(10 * MIN);
    const dueAt = iso(70 * MIN);
    const campaign = await app.inject({ method: "POST", url: "/api/admin/campaigns", headers: adminWrite(headers), payload: { name: "草稿任务", storeId: world.storeId, startsAt, dueAt, questionnaireDeadlineAt: iso(2 * 60 * MIN), commonInstruction: "" } });
    expect(campaign.statusCode, campaign.body).toBe(201);
    const campaignId = campaign.json().campaign.id;
    const assignment = await app.inject({ method: "POST", url: `/api/admin/campaigns/${campaignId}/assignments`, headers: adminWrite(headers), payload: { inspectorId: world.inspectorId, questionnaireVersionId: world.versionId, taskType: "secret", startsAt, dueAt, budgetLimit: 0, receiptRequired: false, specialInstruction: "", campaignRevision: 0 } });
    expect(assignment.statusCode, assignment.body).toBe(201);
    const cancelled = await cancelCampaign(app, headers, campaignId, await campaignRevision(campaignId), "草稿阶段取消");
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    const row = await pool.query("SELECT status,cancelled_at,cancel_reason FROM audit_assignments WHERE id=$1", [assignment.json().id]);
    expect(row.rows[0]).toMatchObject({ status: "cancelled", cancel_reason: "草稿阶段取消" });
    expect(row.rows[0].cancelled_at).toBeTruthy();
    await app.close();
  });
});
