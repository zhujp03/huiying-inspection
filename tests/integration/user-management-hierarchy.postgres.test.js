import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { buildApp } from "../../apps/api/src/app.js";
import { createPasswordService } from "../../apps/api/src/auth/passwords.js";
import { encrypt, hmac, normalizePhone, opaqueToken } from "../../apps/api/src/auth/crypto.js";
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
const encryptionKey = Buffer.from(config.PHONE_ENCRYPTION_KEY_BASE64, "base64");
let phoneSequence = 200;
const nextPhone = () => `137${String(phoneSequence += 1).padStart(8, "0")}`;
const idempotent = (headers) => ({ ...headers, "idempotency-key": uuidv7() });

async function seedUser({ username, roles = ["admin"], scopes = [{ type: "all" }], status = "approved_active", displayName = null } = {}) {
  const id = uuidv7();
  const phone = normalizePhone(nextPhone());
  await pool.query(`INSERT INTO users (id,username_display,username_normalized,display_name,phone_ciphertext,phone_lookup_hmac,phone_verified_at,password_hash,status)
    VALUES ($1,$2,$3,$4,$5,$6,now(),$7,$8)`,
    [id, username, username.toLowerCase(), displayName || username, encrypt(encryptionKey, phone), hmac(config.AUTH_TOKEN_HMAC_KEY, phone), await createPasswordService().hash(PASSWORD), status]);
  for (const code of roles) {
    const role = await pool.query("SELECT id FROM roles WHERE code = $1", [code]);
    await pool.query("INSERT INTO user_roles (id,user_id,role_id) VALUES ($1,$2,$3)", [uuidv7(), id, role.rows[0].id]);
  }
  for (const scope of scopes) {
    await pool.query("INSERT INTO user_data_scopes (id,user_id,scope_type,region_id,store_id) VALUES ($1,$2,$3,$4,$5)",
      [uuidv7(), id, scope.type, scope.regionId || null, scope.storeId || null]);
  }
  return id;
}

async function seedRegion(name, code, level, parentId = null) {
  const id = uuidv7();
  await pool.query("INSERT INTO regions (id,name,code,parent_id,level) VALUES ($1,$2,$3,$4,$5)", [id, name, code, parentId, level]);
  return id;
}

async function seedStore(businessNo, name, regionId) {
  const id = uuidv7();
  await pool.query(`INSERT INTO stores (id,business_no,name,region_id,address,latitude_gcj02,longitude_gcj02,coordinate_source,active)
    VALUES ($1,$2,$3,$4,'测试地址',31.2304,121.4737,'poi',true)`, [id, businessNo, name, regionId]);
  return id;
}

async function seedRegistration(userId, status, { submittedAt, reason = null } = {}) {
  const id = uuidv7();
  await pool.query(`INSERT INTO inspector_registrations (id,user_id,status,rejection_reason,submitted_at,revision)
    VALUES ($1,$2,$3,$4,COALESCE($5,now()),0)`, [id, userId, status, status === "rejected" ? reason || "资料不足" : null, submittedAt || null]);
  return id;
}

async function loginAdmin(app, username) {
  const login = await app.inject({ method: "POST", url: "/api/admin/auth/login", payload: { username, password: PASSWORD } });
  expect(login.statusCode, login.body).toBe(200);
  return { cookie: login.headers["set-cookie"], "x-csrf-token": login.json().csrfToken };
}

// 直接注入 admin 会话：用于构造「操作者本身已被停用」等登录流程无法覆盖的边界场景。
async function injectAdminSession(userId) {
  const rawToken = opaqueToken();
  const csrfToken = hmac(config.AUTH_TOKEN_HMAC_KEY, `admin-csrf:${rawToken}`);
  const version = (await pool.query("SELECT session_version FROM users WHERE id = $1", [userId])).rows[0].session_version;
  await pool.query(`INSERT INTO auth_sessions (id,user_id,token_hmac,kind,session_version,csrf_secret_hash,idle_expires_at,absolute_expires_at)
    VALUES ($1,$2,$3,'admin',$4,$5,now() + interval '1 hour',now() + interval '12 hours')`,
    [uuidv7(), userId, hmac(config.AUTH_TOKEN_HMAC_KEY, rawToken), version, hmac(config.AUTH_TOKEN_HMAC_KEY, csrfToken)]);
  return { cookie: `junde_admin_session=${rawToken}`, "x-csrf-token": csrfToken };
}

const activeRoles = async (userId) => (await pool.query(
  `SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1 AND ur.revoked_at IS NULL ORDER BY r.code`, [userId])).rows.map((row) => row.code);
const activeScopes = async (userId) => (await pool.query(
  "SELECT scope_type,region_id,store_id FROM user_data_scopes WHERE user_id = $1 AND revoked_at IS NULL", [userId])).rows;

async function createUser(app, headers, payload) {
  return app.inject({ method: "POST", url: "/api/admin/users", headers: idempotent(headers), payload });
}

async function patchUser(app, headers, userId, payload) {
  return app.inject({ method: "PATCH", url: `/api/admin/users/${userId}`, headers: idempotent(headers), payload });
}

async function disableUser(app, headers, userId) {
  return app.inject({ method: "POST", url: `/api/admin/users/${userId}/disable`, headers: idempotent(headers), payload: {} });
}

async function enableUser(app, headers, userId) {
  return app.inject({ method: "POST", url: `/api/admin/users/${userId}/enable`, headers: idempotent(headers), payload: {} });
}

async function deleteUser(app, headers, userId) {
  return app.inject({ method: "DELETE", url: `/api/admin/users/${userId}`, headers: idempotent(headers) });
}

const baseCreate = (overrides) => ({ kind: "inspector", username: `User${String(phoneSequence + 1).slice(-6)}`, displayName: "新账号", phone: nextPhone(), password: "weak-pass-1", ...overrides });

describe.sequential("user management hierarchy and account safety", () => {
  beforeEach(async () => {
    if (!pool) return;
    databaseLock = await pool.connect();
    await databaseLock.query("SELECT pg_advisory_lock(hashtext('junde-user-hierarchy-integration-tests'))");
    await pool.query("TRUNCATE audit_logs, object_reconciliation_runs, retention_runs, legal_holds, object_cleanup_jobs, question_answer_edit_session_removals, question_evidence_attachments, question_answer_edit_sessions, question_answers, survey_attempts, checkin_exemptions, audit_checkins, assignment_dish_requirements, audit_assignments, audit_campaigns, question_evidence_requirements, questions, questionnaire_versions, questionnaire_templates, question_categories, brands, stores, regions, auth_sessions, password_reset_tokens, phone_verification_challenges, rate_limit_buckets, inspector_registrations, user_roles, role_permissions, user_data_scopes, roles, permissions, users RESTART IDENTITY CASCADE");
    await seedRbac(pool);
    // 与其余清空 question_categories 的集成测试一致：恢复迁移内置分类，避免后续文件（看板/导出）依赖的分类行被清空。
    await pool.query("INSERT INTO question_categories (id,code,name,sort_order) VALUES ($1,'environment','环境卫生',1),($2,'service','为客服务',2),($3,'product','产品品质',3)", [uuidv7(), uuidv7(), uuidv7()]);
  });
  afterEach(async () => {
    if (!databaseLock) return;
    await databaseLock.query("SELECT pg_advisory_unlock(hashtext('junde-user-hierarchy-integration-tests'))");
    databaseLock.release();
    databaseLock = null;
  });
  afterAll(async () => { await pool?.end(); });

  test("R1：普通管理员不能改密/停用/启用/删除超管，超管可以管理超管", async () => {
    await seedUser({ username: "SuperRoot", roles: ["super_admin"], displayName: "超级管理员" });
    await seedUser({ username: "PlainAdmin", roles: ["admin"], displayName: "普通管理员" });
    const superTarget = await seedUser({ username: "SuperTarget", roles: ["super_admin"], displayName: "另一超管" });
    const app = buildApp({ config, pool, logger: false, providers });
    const plain = await loginAdmin(app, "PlainAdmin");

    const patch = await patchUser(app, plain, superTarget, { password: "New-secure-pass" });
    expect(patch.statusCode).toBe(403);
    expect(patch.json().error.code).toBe("FORBIDDEN");
    const disable = await disableUser(app, plain, superTarget);
    expect(disable.statusCode).toBe(403);
    // 直接置为停用，验证 enable 同样受 R1 保护（而非被状态校验提前拒绝）。
    await pool.query("UPDATE users SET status = 'disabled', disabled_at = now() WHERE id = $1", [superTarget]);
    const enable = await enableUser(app, plain, superTarget);
    expect(enable.statusCode).toBe(403);
    const remove = await deleteUser(app, plain, superTarget);
    expect(remove.statusCode).toBe(403);
    expect((await pool.query("SELECT 1 FROM users WHERE id = $1", [superTarget])).rowCount).toBe(1);
    expect(await activeRoles(superTarget)).toEqual(["super_admin"]);

    const superOp = await loginAdmin(app, "SuperRoot");
    const reset = await patchUser(app, superOp, superTarget, { password: "New-secure-pass" });
    expect(reset.statusCode, reset.body).toBe(200);
    await pool.query("UPDATE users SET status = 'approved_active', disabled_at = NULL WHERE id = $1", [superTarget]);
    const loginAgain = await app.inject({ method: "POST", url: "/api/admin/auth/login", payload: { username: "SuperTarget", password: "New-secure-pass" } });
    expect(loginAgain.statusCode, loginAgain.body).toBe(200);
    const disabled = await disableUser(app, superOp, superTarget);
    expect(disabled.statusCode, disabled.body).toBe(200);
    const enabled = await enableUser(app, superOp, superTarget);
    expect(enabled.statusCode, enabled.body).toBe(200);
    const deleted = await deleteUser(app, superOp, superTarget);
    expect(deleted.statusCode, deleted.body).toBe(200);
    expect((await pool.query("SELECT 1 FROM users WHERE id = $1", [superTarget])).rowCount).toBe(0);
    await app.close();
  });

  test("R2：普通管理员不能创建审计员或把 admin 改成 auditor，持有 auditor 的管理员可以", async () => {
    await seedUser({ username: "SuperRoot", roles: ["super_admin"] });
    await seedUser({ username: "PlainAdmin", roles: ["admin"] });
    await seedUser({ username: "DualAdmin", roles: ["admin", "auditor"] });
    const auditorTarget = await seedUser({ username: "AuditTarget", roles: ["auditor"] });
    const adminTarget = await seedUser({ username: "AdminTarget", roles: ["admin"] });
    const app = buildApp({ config, pool, logger: false, providers });
    const plain = await loginAdmin(app, "PlainAdmin");

    const createAuditor = await createUser(app, plain, baseCreate({ kind: "auditor", username: "NewAuditor", phone: nextPhone() }));
    expect(createAuditor.statusCode).toBe(403);
    expect(createAuditor.json().error.code).toBe("FORBIDDEN");
    const createAdmin = await createUser(app, plain, baseCreate({ kind: "admin", username: "NewAdmin", phone: nextPhone() }));
    expect(createAdmin.statusCode, createAdmin.body).toBe(201);
    // R2'：目标当前持有的 auditor 权限（audit:read）超出普通 admin，升级为 admin 同样被拒。
    const promoteAuditor = await patchUser(app, plain, auditorTarget, { kind: "admin" });
    expect(promoteAuditor.statusCode).toBe(403);
    expect(promoteAuditor.json().error.code).toBe("FORBIDDEN");
    expect(await activeRoles(auditorTarget)).toEqual(["auditor"]);
    const demoteAdmin = await patchUser(app, plain, adminTarget, { kind: "auditor" });
    expect(demoteAdmin.statusCode).toBe(403);
    expect(demoteAdmin.json().error.code).toBe("FORBIDDEN");
    expect(await activeRoles(adminTarget)).toEqual(["admin"]);

    const dual = await loginAdmin(app, "DualAdmin");
    const dualPromote = await patchUser(app, dual, auditorTarget, { kind: "admin" });
    expect(dualPromote.statusCode, dualPromote.body).toBe(200);
    expect(await activeRoles(auditorTarget)).toEqual(["admin"]);
    const dualCreate = await createUser(app, dual, baseCreate({ kind: "auditor", username: "DualAuditor", phone: nextPhone() }));
    expect(dualCreate.statusCode, dualCreate.body).toBe(201);
    await app.close();
  });

  test("R2'：普通全范围 admin 重置 auditor 密码/停用/启用/删除/降级均 403 且状态不变", async () => {
    await seedUser({ username: "SuperRoot", roles: ["super_admin"] });
    await seedUser({ username: "PlainAdmin", roles: ["admin"] });
    const peerAdmin = await seedUser({ username: "PeerAdmin", roles: ["admin"] });
    const auditorTarget = await seedUser({ username: "AuditorTarget", roles: ["auditor"], displayName: "审计员本人" });
    const inspectorTarget = await seedUser({ username: "PlainInspector", roles: ["inspector"], scopes: [] });
    const district = await seedRegion("范围区", "110106", 3);
    const app = buildApp({ config, pool, logger: false, providers });
    const plain = await loginAdmin(app, "PlainAdmin");
    const superOp = await loginAdmin(app, "SuperRoot");

    const expectDenied = (response) => {
      expect(response.statusCode, response.body).toBe(403);
      expect(response.json().error.code).toBe("FORBIDDEN");
    };
    const auditorSnapshot = async () => ({
      status: (await pool.query("SELECT status FROM users WHERE id = $1", [auditorTarget])).rows[0].status,
      roles: await activeRoles(auditorTarget),
      scopes: await activeScopes(auditorTarget),
    });

    // 改密/改资料/改状态/降级/改范围：全部 403，且目标保持原状。
    expectDenied(await patchUser(app, plain, auditorTarget, { password: "Another-secure-pass" }));
    const oldPasswordLogin = await app.inject({ method: "POST", url: "/api/admin/auth/login", payload: { username: "AuditorTarget", password: PASSWORD } });
    expect(oldPasswordLogin.statusCode, oldPasswordLogin.body).toBe(200);
    expectDenied(await patchUser(app, plain, auditorTarget, { displayName: "被篡改" }));
    expectDenied(await patchUser(app, plain, auditorTarget, { status: "disabled" }));
    expectDenied(await patchUser(app, plain, auditorTarget, { kind: "inspector" }));
    expectDenied(await patchUser(app, plain, auditorTarget, { scopeType: "region", regionId: district }));
    expect(await auditorSnapshot()).toEqual({ status: "approved_active", roles: ["auditor"], scopes: [expect.objectContaining({ scope_type: "all" })] });
    expect((await pool.query("SELECT display_name FROM users WHERE id = $1", [auditorTarget])).rows[0].display_name).toBe("审计员本人");

    expectDenied(await disableUser(app, plain, auditorTarget));
    expect((await auditorSnapshot()).status).toBe("approved_active");

    // 由超管停用后，普通 admin 的 enable 同样被拒且保持停用。
    const superDisable = await disableUser(app, superOp, auditorTarget);
    expect(superDisable.statusCode, superDisable.body).toBe(200);
    expectDenied(await enableUser(app, plain, auditorTarget));
    expect((await auditorSnapshot()).status).toBe("disabled");

    expectDenied(await deleteUser(app, plain, auditorTarget));
    expect((await pool.query("SELECT 1 FROM users WHERE id = $1", [auditorTarget])).rowCount).toBe(1);
    expect(await activeRoles(auditorTarget)).toEqual(["auditor"]);

    // 对照组：权限集相同的管理员、无权限码的探员不受影响。
    const adminReset = await patchUser(app, plain, peerAdmin, { password: "Peer-secure-pass" });
    expect(adminReset.statusCode, adminReset.body).toBe(200);
    const inspectorReset = await patchUser(app, plain, inspectorTarget, { password: "Inspector-secure-pass" });
    expect(inspectorReset.statusCode, inspectorReset.body).toBe(200);
    const inspectorLogin = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "PlainInspector", password: "Inspector-secure-pass" } });
    expect(inspectorLogin.statusCode, inspectorLogin.body).toBe(200);
    expect((await disableUser(app, plain, inspectorTarget)).statusCode).toBe(200);
    expect((await enableUser(app, plain, inspectorTarget)).statusCode).toBe(200);

    // 超管对 auditor 的改密/启用/删除不受影响。
    const superReset = await patchUser(app, superOp, auditorTarget, { password: "Super-reset-pass" });
    expect(superReset.statusCode, superReset.body).toBe(200);
    const superEnable = await enableUser(app, superOp, auditorTarget);
    expect(superEnable.statusCode, superEnable.body).toBe(200);
    const superDelete = await deleteUser(app, superOp, auditorTarget);
    expect(superDelete.statusCode, superDelete.body).toBe(200);
    await app.close();
  });

  test("R3：范围受限管理员只能创建/管理范围内账号与探员", async () => {
    const province = await seedRegion("范围省", "110000", 1);
    const city = await seedRegion("范围市", "110100", 2, province);
    const district = await seedRegion("范围区", "110106", 3, city);
    const otherProvince = await seedRegion("外省", "990000", 1);
    const otherCity = await seedRegion("外市", "990100", 2, otherProvince);
    const otherDistrict = await seedRegion("外区", "990106", 3, otherCity);
    const insideStore = await seedStore("R3-IN", "范围内门店", district);
    const outsideStore = await seedStore("R3-OUT", "范围外门店", otherDistrict);
    await seedUser({ username: "SuperRoot", roles: ["super_admin"] });
    await seedUser({ username: "RegionAdmin", roles: ["admin"], scopes: [{ type: "region", regionId: province }] });
    const otherAdmin = await seedUser({ username: "OtherAdmin", roles: ["admin"] });
    const app = buildApp({ config, pool, logger: false, providers });
    const region = await loginAdmin(app, "RegionAdmin");

    const allScope = await createUser(app, region, baseCreate({ kind: "admin", username: "AllScope", phone: nextPhone(), scopeType: "all" }));
    expect(allScope.statusCode).toBe(403);
    expect(allScope.json().error.code).toBe("SCOPE_FORBIDDEN");
    // 未传 scopeType 的 admin 默认 all，同样被拒。
    const defaultAll = await createUser(app, region, baseCreate({ kind: "admin", username: "DefaultAll", phone: nextPhone() }));
    expect(defaultAll.statusCode).toBe(403);
    expect(defaultAll.json().error.code).toBe("SCOPE_FORBIDDEN");

    const regionIn = await createUser(app, region, baseCreate({ kind: "admin", username: "RegionIn", phone: nextPhone(), scopeType: "region", regionId: district }));
    expect(regionIn.statusCode, regionIn.body).toBe(201);
    expect(await activeScopes(regionIn.json().user.id)).toEqual([expect.objectContaining({ scope_type: "region", region_id: district })]);
    const regionOut = await createUser(app, region, baseCreate({ kind: "admin", username: "RegionOut", phone: nextPhone(), scopeType: "region", regionId: otherDistrict }));
    expect(regionOut.statusCode).toBe(403);
    expect(regionOut.json().error.code).toBe("SCOPE_FORBIDDEN");

    const storeIn = await createUser(app, region, baseCreate({ kind: "admin", username: "StoreIn", phone: nextPhone(), scopeType: "store", storeId: insideStore }));
    expect(storeIn.statusCode, storeIn.body).toBe(201);
    const storeOut = await createUser(app, region, baseCreate({ kind: "admin", username: "StoreOut", phone: nextPhone(), scopeType: "store", storeId: outsideStore }));
    expect(storeOut.statusCode).toBe(403);
    expect(storeOut.json().error.code).toBe("SCOPE_FORBIDDEN");

    const inspector = await createUser(app, region, baseCreate({ kind: "inspector", username: "RegionInspector", phone: nextPhone() }));
    expect(inspector.statusCode, inspector.body).toBe(201);
    const inspectorId = inspector.json().user.id;
    const editInspector = await patchUser(app, region, inspectorId, { displayName: "范围内探员" });
    expect(editInspector.statusCode, editInspector.body).toBe(200);
    const disableInspector = await disableUser(app, region, inspectorId);
    expect(disableInspector.statusCode, disableInspector.body).toBe(200);

    // 其他管理类账号（含同权限 admin）一律不可操作；停用后的 enable 同样被拦截。
    expect((await patchUser(app, region, otherAdmin, { displayName: "越过范围" })).statusCode).toBe(403);
    expect((await deleteUser(app, region, otherAdmin)).statusCode).toBe(403);
    expect((await disableUser(app, region, otherAdmin)).statusCode).toBe(403);
    await pool.query("UPDATE users SET status = 'disabled', disabled_at = now() WHERE id = $1", [otherAdmin]);
    const enableOtherAdmin = await enableUser(app, region, otherAdmin);
    expect(enableOtherAdmin.statusCode).toBe(403);
    await app.close();
  });

  test("R4：不能修改自己的角色或扩大自己的范围，范围内自改与资料编辑正常", async () => {
    const province = await seedRegion("范围省", "110000", 1);
    const city = await seedRegion("范围市", "110100", 2, province);
    const district = await seedRegion("范围区", "110106", 3, city);
    const otherProvince = await seedRegion("外省", "990000", 1);
    await seedUser({ username: "SuperRoot", roles: ["super_admin"] });
    const selfId = await seedUser({ username: "SelfAdmin", roles: ["admin"], scopes: [{ type: "region", regionId: province }] });
    const app = buildApp({ config, pool, logger: false, providers });
    const self = await loginAdmin(app, "SelfAdmin");

    const roleChange = await patchUser(app, self, selfId, { kind: "inspector" });
    expect(roleChange.statusCode).toBe(422);
    expect(roleChange.json().error.code).toBe("SELF_PROTECTED");
    const expandAll = await patchUser(app, self, selfId, { scopeType: "all" });
    expect(expandAll.statusCode).toBe(422);
    expect(expandAll.json().error.code).toBe("SELF_PROTECTED");
    const expandOutside = await patchUser(app, self, selfId, { scopeType: "region", regionId: otherProvince });
    expect(expandOutside.statusCode).toBe(422);
    expect(expandOutside.json().error.code).toBe("SELF_PROTECTED");
    const covered = await patchUser(app, self, selfId, { kind: "admin", scopeType: "region", regionId: district });
    expect(covered.statusCode, covered.body).toBe(200);
    expect(await activeScopes(selfId)).toEqual([expect.objectContaining({ scope_type: "region", region_id: district })]);
    expect(await activeRoles(selfId)).toEqual(["admin"]);
    const profile = await patchUser(app, self, selfId, { displayName: "自己改名" });
    expect(profile.statusCode, profile.body).toBe(200);
    await app.close();
  });

  test("disable：不能停用自己；最后一名活跃管理员受保护，已停用管理员不计入存活数", async () => {
    const disabledOperator = await seedUser({ username: "DisabledRoot", roles: ["super_admin"], status: "disabled" });
    const targetAdmin = await seedUser({ username: "TargetAdmin", roles: ["admin"] });
    const otherAdmin = await seedUser({ username: "OtherAdmin", roles: ["admin"], status: "disabled" });
    const inspector = await seedUser({ username: "DisableInspector", roles: ["inspector"], scopes: [] });
    const app = buildApp({ config, pool, logger: false, providers });
    const injected = await injectAdminSession(disabledOperator);

    const lastAdmin = await disableUser(app, injected, targetAdmin);
    expect(lastAdmin.statusCode).toBe(422);
    expect(lastAdmin.json().error.code).toBe("LAST_ADMIN_PROTECTED");
    expect((await pool.query("SELECT status FROM users WHERE id = $1", [targetAdmin])).rows[0].status).toBe("approved_active");
    // 另一名管理员恢复活跃后，存活数 > 0，允许停用。
    await pool.query("UPDATE users SET status = 'approved_active', disabled_at = NULL WHERE id = $1", [otherAdmin]);
    const allowed = await disableUser(app, injected, targetAdmin);
    expect(allowed.statusCode, allowed.body).toBe(200);
    const inspectorDisabled = await disableUser(app, injected, inspector);
    expect(inspectorDisabled.statusCode, inspectorDisabled.body).toBe(200);

    const selfAdmin = await seedUser({ username: "SelfDisable", roles: ["admin"] });
    const self = await loginAdmin(app, "SelfDisable");
    const selfDisable = await disableUser(app, self, selfAdmin);
    expect(selfDisable.statusCode).toBe(422);
    expect(selfDisable.json().error.code).toBe("SELF_PROTECTED");
    await app.close();
  });

  test("PATCH：精确角色语义、范围写入/吊销、默认 all 与不存在 region 422", async () => {
    await seedUser({ username: "SuperRoot", roles: ["super_admin"] });
    const auditorTarget = await seedUser({ username: "AuditorTarget", roles: ["auditor"] });
    const inspectorTarget = await seedUser({ username: "InspectorAdmin", roles: ["inspector"], scopes: [] });
    const inspectorTarget2 = await seedUser({ username: "InspectorAuditor", roles: ["inspector"], scopes: [] });
    const adminTarget = await seedUser({ username: "AdminToInspector", roles: ["admin"] });
    const multiTarget = await seedUser({ username: "MultiTarget", roles: ["admin", "auditor"] });
    const auditorScopeTarget = await seedUser({ username: "AuditorScope", roles: ["auditor"] });
    const missingRegionTarget = await seedUser({ username: "MissingRegion", roles: ["admin"] });
    const ignoredScopeTarget = await seedUser({ username: "InspectorIgnoreScope", roles: ["inspector"], scopes: [] });
    const district = await seedRegion("范围区", "110106", 3);
    const app = buildApp({ config, pool, logger: false, providers });
    const superOp = await loginAdmin(app, "SuperRoot");

    // auditor → admin：基线因 roleKindFor(auditor)=="admin" 判定无需变更（角色不变）。
    const promote = await patchUser(app, superOp, auditorTarget, { kind: "admin" });
    expect(promote.statusCode, promote.body).toBe(200);
    expect(await activeRoles(auditorTarget)).toEqual(["admin"]);

    const toAdmin = await patchUser(app, superOp, inspectorTarget, { kind: "admin", scopeType: "region", regionId: district });
    expect(toAdmin.statusCode, toAdmin.body).toBe(200);
    expect(await activeRoles(inspectorTarget)).toEqual(["admin"]);
    expect(await activeScopes(inspectorTarget)).toEqual([expect.objectContaining({ scope_type: "region", region_id: district })]);

    const toAuditor = await patchUser(app, superOp, inspectorTarget2, { kind: "auditor" });
    expect(toAuditor.statusCode, toAuditor.body).toBe(200);
    expect(await activeRoles(inspectorTarget2)).toEqual(["auditor"]);
    expect(await activeScopes(inspectorTarget2)).toEqual([expect.objectContaining({ scope_type: "all" })]);

    const toInspector = await patchUser(app, superOp, adminTarget, { kind: "inspector" });
    expect(toInspector.statusCode, toInspector.body).toBe(200);
    expect(await activeRoles(adminTarget)).toEqual(["inspector"]);
    expect(await activeScopes(adminTarget)).toEqual([]);

    // 目标已持有 admin（并存 auditor）时 PATCH kind=admin 不得误删 auditor。
    const keepAuditor = await patchUser(app, superOp, multiTarget, { kind: "admin" });
    expect(keepAuditor.statusCode, keepAuditor.body).toBe(200);
    expect(await activeRoles(multiTarget)).toEqual(["admin", "auditor"]);

    // 仅传 scopeType 给 auditor 也能更新范围（基线只在 kind==="admin" 时更新）。
    const auditorScope = await patchUser(app, superOp, auditorScopeTarget, { scopeType: "region", regionId: district });
    expect(auditorScope.statusCode, auditorScope.body).toBe(200);
    expect(await activeScopes(auditorScopeTarget)).toEqual([expect.objectContaining({ scope_type: "region", region_id: district })]);

    const missingRegion = await patchUser(app, superOp, missingRegionTarget, { scopeType: "region", regionId: uuidv7() });
    expect(missingRegion.statusCode).toBe(422);
    expect(missingRegion.json().error.code).toBe("REGION_NOT_FOUND");

    // 无管理类角色的目标忽略 scopeType（不发范围写入，也不 500）。
    const ignored = await patchUser(app, superOp, ignoredScopeTarget, { scopeType: "all" });
    expect(ignored.statusCode, ignored.body).toBe(200);
    expect(await activeScopes(ignoredScopeTarget)).toEqual([]);
    await app.close();
  });

  test("多角色：super_admin+inspector 的详情与列表主角色显示 super_admin", async () => {
    await seedUser({ username: "SuperRoot", roles: ["super_admin"] });
    const multi = await seedUser({ username: "MultiRole", roles: ["inspector", "super_admin"] });
    const app = buildApp({ config, pool, logger: false, providers });
    const superOp = await loginAdmin(app, "SuperRoot");
    const detail = await app.inject({ method: "GET", url: `/api/admin/users/${multi}`, headers: { cookie: superOp.cookie } });
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.json().user.roleCode).toBe("super_admin");
    const list = await app.inject({ method: "GET", url: "/api/admin/users?kind=admin", headers: { cookie: superOp.cookie } });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json().items.filter((row) => row.id === multi)).toEqual([expect.objectContaining({ roleCode: "super_admin" })]);
    await app.close();
  });

  test("注册审批：reopen 旧记录 409 且不改用户状态，最新记录成功并写审计；approve/reject 同样要求最新", async () => {
    await seedUser({ username: "SuperRoot", roles: ["super_admin"] });
    const approvedUser = await seedUser({ username: "ApprovedUser", roles: ["inspector"], scopes: [], status: "approved_active" });
    const oldRejectedForApproved = await seedRegistration(approvedUser, "rejected", { submittedAt: "2026-01-01T00:00:00Z" });
    await seedRegistration(approvedUser, "approved_active", { submittedAt: "2026-02-01T00:00:00Z" });

    const rejectedUser = await seedUser({ username: "RejectedUser", roles: [], scopes: [], status: "rejected" });
    const oldRejected = await seedRegistration(rejectedUser, "rejected", { submittedAt: "2026-01-01T00:00:00Z" });
    const latestRejected = await seedRegistration(rejectedUser, "rejected", { submittedAt: "2026-02-01T00:00:00Z" });

    const pendingUser = await seedUser({ username: "PendingUser", roles: [], scopes: [], status: "pending_approval" });
    const pendingRegistration = await seedRegistration(pendingUser, "pending_approval", { submittedAt: "2026-03-01T00:00:00Z" });

    const rejectUser = await seedUser({ username: "RejectPending", roles: [], scopes: [], status: "pending_approval" });
    const rejectRegistration = await seedRegistration(rejectUser, "pending_approval", { submittedAt: "2026-03-01T00:00:00Z" });

    const staleUser = await seedUser({ username: "StalePending", roles: [], scopes: [], status: "rejected" });
    const stalePending = await seedRegistration(staleUser, "pending_approval", { submittedAt: "2026-01-01T00:00:00Z" });
    await seedRegistration(staleUser, "rejected", { submittedAt: "2026-02-01T00:00:00Z" });

    const app = buildApp({ config, pool, logger: false, providers });
    const superOp = await loginAdmin(app, "SuperRoot");
    const decide = (id, action, payload = {}) => app.inject({ method: "POST", url: `/api/admin/inspector-registrations/${id}/${action}`, headers: idempotent(superOp), payload: { revision: 0, ...payload } });

    const reopenOld = await decide(oldRejectedForApproved, "reopen");
    expect(reopenOld.statusCode).toBe(409);
    expect((await pool.query("SELECT status FROM users WHERE id = $1", [approvedUser])).rows[0].status).toBe("approved_active");
    expect((await pool.query("SELECT status FROM inspector_registrations WHERE id = $1", [oldRejectedForApproved])).rows[0].status).toBe("rejected");

    const reopenNotLatest = await decide(oldRejected, "reopen");
    expect(reopenNotLatest.statusCode).toBe(409);
    const reopened = await decide(latestRejected, "reopen", { reason: "重新审核" });
    expect(reopened.statusCode, reopened.body).toBe(200);
    expect((await pool.query("SELECT status FROM users WHERE id = $1", [rejectedUser])).rows[0].status).toBe("pending_approval");
    expect((await pool.query("SELECT status FROM inspector_registrations WHERE id = $1", [latestRejected])).rows[0]).toMatchObject({ status: "pending_approval" });
    const reopenAudit = await pool.query("SELECT action,data_json FROM audit_logs WHERE action = 'registration_reopened' AND subject_id = $1", [latestRejected]);
    expect(reopenAudit.rows).toHaveLength(1);
    expect(reopenAudit.rows[0].data_json).toMatchObject({ registrationId: latestRejected, reason: "重新审核" });

    const approved = await decide(pendingRegistration, "approve");
    expect(approved.statusCode, approved.body).toBe(200);
    expect((await pool.query("SELECT status FROM users WHERE id = $1", [pendingUser])).rows[0].status).toBe("approved_active");
    const approveAudit = await pool.query("SELECT action,data_json FROM audit_logs WHERE action = 'registration_approved' AND subject_id = $1", [pendingRegistration]);
    expect(approveAudit.rows).toHaveLength(1);
    expect(approveAudit.rows[0].data_json).toMatchObject({ registrationId: pendingRegistration, reason: null });

    const rejected = await decide(rejectRegistration, "reject", { reason: "资料不完整" });
    expect(rejected.statusCode, rejected.body).toBe(200);
    expect((await pool.query("SELECT status FROM users WHERE id = $1", [rejectUser])).rows[0].status).toBe("rejected");
    const rejectAudit = await pool.query("SELECT action,data_json FROM audit_logs WHERE action = 'registration_rejected' AND subject_id = $1", [rejectRegistration]);
    expect(rejectAudit.rows).toHaveLength(1);
    expect(rejectAudit.rows[0].data_json).toMatchObject({ registrationId: rejectRegistration, reason: "资料不完整" });

    const approveStale = await decide(stalePending, "approve");
    expect(approveStale.statusCode).toBe(409);
    await app.close();
  });

  test("DELETE：清理 password_reset_tokens 后可删除账号；垃圾 id 返回 422", async () => {
    await seedUser({ username: "SuperRoot", roles: ["super_admin"] });
    const target = await seedUser({ username: "ResetTokenUser", roles: ["inspector"], scopes: [] });
    await pool.query("INSERT INTO password_reset_tokens (id,user_id,token_hmac,expires_at) VALUES ($1,$2,$3,now() + interval '10 minutes')", [uuidv7(), target, `token-${uuidv7()}`]);
    const app = buildApp({ config, pool, logger: false, providers });
    const superOp = await loginAdmin(app, "SuperRoot");
    const removed = await deleteUser(app, superOp, target);
    expect(removed.statusCode, removed.body).toBe(200);
    expect((await pool.query("SELECT 1 FROM users WHERE id = $1", [target])).rowCount).toBe(0);
    expect((await pool.query("SELECT 1 FROM password_reset_tokens WHERE user_id = $1", [target])).rowCount).toBe(0);

    const garbageDelete = await app.inject({ method: "DELETE", url: "/api/admin/users/not-a-uuid", headers: idempotent(superOp) });
    expect(garbageDelete.statusCode).toBe(422);
    const garbageDisable = await app.inject({ method: "POST", url: "/api/admin/users/not-a-uuid/disable", headers: idempotent(superOp), payload: {} });
    expect(garbageDisable.statusCode).toBe(422);
    const garbageReopen = await app.inject({ method: "POST", url: "/api/admin/inspector-registrations/not-a-uuid/reopen", headers: idempotent(superOp), payload: { revision: 0 } });
    expect(garbageReopen.statusCode).toBe(422);
    await app.close();
  });

  test("admin 登出必须带 CSRF，clearCookie 属性与签发一致；畸形 Bearer 按未提供处理", async () => {
    await seedUser({ username: "SuperRoot", roles: ["super_admin"] });
    const inspector = await seedUser({ username: "BearerPerson", roles: ["inspector"], scopes: [] });
    const app = buildApp({ config, pool, logger: false, providers });
    const login = await app.inject({ method: "POST", url: "/api/admin/auth/login", payload: { username: "SuperRoot", password: PASSWORD } });
    expect(login.statusCode).toBe(200);
    const cookie = login.headers["set-cookie"];
    const csrf = login.json().csrfToken;
    const signedCookie = String(cookie);
    expect(signedCookie).toMatch(/HttpOnly/i);
    expect(signedCookie).toMatch(/SameSite=Strict/i);
    expect(signedCookie).toMatch(/Path=\/api/i);

    const noCsrf = await app.inject({ method: "POST", url: "/api/admin/auth/logout", headers: { cookie } });
    expect(noCsrf.statusCode).toBe(403);
    expect(noCsrf.json().error.code).toBe("CSRF_INVALID");
    const wrongCsrf = await app.inject({ method: "POST", url: "/api/admin/auth/logout", headers: { cookie, "x-csrf-token": "wrong-token" } });
    expect(wrongCsrf.statusCode).toBe(403);
    const logout = await app.inject({ method: "POST", url: "/api/admin/auth/logout", headers: { cookie, "x-csrf-token": csrf } });
    expect(logout.statusCode).toBe(204);
    const cleared = String(logout.headers["set-cookie"]);
    expect(cleared).toMatch(/junde_admin_session=;/);
    expect(cleared).toMatch(/Max-Age=0/);
    expect(cleared).toMatch(/HttpOnly/i);
    expect(cleared).toMatch(/SameSite=Strict/i);
    expect(cleared).toMatch(/Path=\/api/i);
    expect((await app.inject({ method: "GET", url: "/api/me", headers: { cookie } })).statusCode).toBe(401);

    // 非 Bearer / 畸形 Bearer 头不得被当成令牌。
    expect((await app.inject({ method: "GET", url: "/api/me", headers: { authorization: "Basic abc" } })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/me", headers: { authorization: "Bearer" } })).statusCode).toBe(401);
    // Bearer + cookie 同时出现仍是 400。
    const inspectorLogin = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "BearerPerson", password: PASSWORD } });
    expect(inspectorLogin.statusCode).toBe(200);
    const token = inspectorLogin.json().accessToken;
    expect((await app.inject({ method: "GET", url: "/api/me", headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/me", headers: { authorization: `Bearer ${token}`, cookie } })).statusCode).toBe(400);
    const bearerLogout = await app.inject({ method: "POST", url: "/api/auth/logout", headers: { authorization: `Bearer ${token}` } });
    expect(bearerLogout.statusCode).toBe(204);
    await app.close();
  });
});
