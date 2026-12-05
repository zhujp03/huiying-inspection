import { z } from "zod";
import { AdminLoginRequestSchema, CursorPageSchema, IdempotencyKeySchema, LoginRequestSchema, PasswordResetCompleteRequestSchema, PhoneCodeRequestSchema, PhoneCodeVerifyRequestSchema, RegisterRequestSchema, RegistrationDecisionSchema, RegistrationResubmitSchema, SecureUuidSchema, UserCreateSchema, UserUpdateSchema } from "../../../../packages/contracts/index.js";
import { code, decrypt, encrypt, hmac, normalizePhone, normalizeUsername, opaqueToken, safeEqual } from "./crypto.js";
import { uuidv7 } from "../ids.js";
import { writeAudit } from "../audit.js";
import { assertRegionCovered, assertStoreCovered, authorizeAdmin, hasFullScope } from "./authorization.js";
import { consumeRateLimit } from "./rate-limit.js";

const now = () => new Date();
const addMinutes = (minutes) => new Date(Date.now() + minutes * 60_000);
// isBusinessError 标记供上层错误处理器识别「可透传文案的业务错误」，与框架/数据库错误区分。
const businessError = (code, message, statusCode = 422, options = {}) => Object.assign(new Error(message), { code, statusCode, isBusinessError: true, ...options });
// 会话时长集中定义（分钟）：管理端默认 120 分钟闲置 + 12 小时绝对上限（长工作流不掉线，仍受绝对上限兜底），
// 探员/申请态 12 小时闲置 + 30 天绝对上限。创建会话、DB 滑动续期与浏览器 cookie 续期都引用这里，避免多处漂移。
const SESSION_DURATIONS = Object.freeze({
  admin: Object.freeze({ idleMinutes: 120, absoluteMinutes: 12 * 60 }),
  inspector: Object.freeze({ idleMinutes: 12 * 60, absoluteMinutes: 30 * 24 * 60 }),
  application_status: Object.freeze({ idleMinutes: 12 * 60, absoluteMinutes: 30 * 24 * 60 }),
});
const durationsFor = (kind) => SESSION_DURATIONS[kind] || SESSION_DURATIONS.inspector;
// 自助端点 IP 限流：同一 IP 每分钟最多 10 次，批量撞库在进入 Argon2id 与短信通道前被拦下。
const SELF_SERVICE_IP_LIMIT = Object.freeze({ limit: 10, windowSeconds: 60 });
// 登录按用户名失败限流：仅失败计数（成功登录不扣额度），5 分钟内失败 5 次后验密前直接 429。
const LOGIN_FAILURE_LIMIT = 5;
const LOGIN_FAILURE_WINDOW_SECONDS = 300;
// 用户不存在时也做一次 Argon2id 校验抹平响应时序；dummy 哈希用同一 passwordService 生成，
// 模块级记忆化只计算一次（生成失败不缓存，允许下次重试）。
let dummyPasswordHashPromise = null;
const dummyPasswordHash = (passwordService) => {
  if (!dummyPasswordHashPromise) {
    dummyPasswordHashPromise = passwordService.hash(opaqueToken());
    dummyPasswordHashPromise.catch(() => { dummyPasswordHashPromise = null; });
  }
  return dummyPasswordHashPromise;
};
// disable/enable 不做乐观并发控制，revision 可选；审批路由仍用 RegistrationDecisionSchema（revision 必填）。
const UserStatusChangeSchema = z.object({ reason: z.string().trim().min(1).max(1000).optional() });
// scopeLabel：按角色与数据范围返回有信息量的文案——super_admin/无显式范围的管理员为全部数据，
// 区域/门店范围给出具体名称，探员只看自己的任务。
const scopeLabelFor = async (db, userId, role) => {
  if (!role) return "本人任务数据";
  if (role === "super_admin") return "全部数据";
  const scope = await db.query(`SELECT s.scope_type,region.name region_name,store.name store_name FROM user_data_scopes s
    LEFT JOIN regions region ON region.id = s.region_id LEFT JOIN stores store ON store.id = s.store_id
    WHERE s.user_id = $1 AND s.revoked_at IS NULL ORDER BY s.granted_at DESC LIMIT 1`, [userId]);
  const row = scope.rows[0];
  if (row?.scope_type === "region") return row.region_name ? `${row.region_name}区域数据` : "指定区域数据";
  if (row?.scope_type === "store") return row.store_name ? `${row.store_name}门店数据` : "指定门店数据";
  return "全部数据";
};
const publicUser = async (db, row, role) => ({ id: row.id, displayName: row.display_name, status: row.status, ...(role ? { role, scopeLabel: await scopeLabelFor(db, row.id, role) } : {}) });

export function registerAuthRoutes(app, { pool, config, passwordService, providers }) {
  const configured = Boolean(pool && config.AUTH_TOKEN_HMAC_KEY && config.PHONE_ENCRYPTION_KEY_BASE64);
  const key = configured ? Buffer.from(config.PHONE_ENCRYPTION_KEY_BASE64, "base64") : null;
  if (key && key.length !== 32) throw new Error("PHONE_ENCRYPTION_KEY_BASE64 must decode to 32 bytes");
  const tokenHash = (value) => hmac(config.AUTH_TOKEN_HMAC_KEY, value);
  const phoneHash = (phone) => hmac(config.AUTH_TOKEN_HMAC_KEY, normalizePhone(phone));
  // 管理端 CSRF 令牌由会话令牌单向派生（HMAC，不泄露会话令牌本身）：同一会话内令牌稳定，
  // 多个标签页共享不再互踢；登录与 /api/me 返回同一令牌，数据库只存其摘要用于比对。
  const csrfTokenFor = (rawToken) => hmac(config.AUTH_TOKEN_HMAC_KEY, `admin-csrf:${rawToken}`);
  // cookie 滑动续期统一在 onSend 落 Set-Cookie：handler 阶段只标记，登出等显式 clearCookie 优先
  // （先清标记再清 cookie），续期值不超过剩余绝对寿命，绝不无限续期。
  app.addHook("onSend", async (request, reply) => {
    const renewal = request.adminCookieRenewal;
    if (!renewal) return;
    reply.setCookie("junde_admin_session", renewal.value, { httpOnly: true, sameSite: "strict", secure: config.NODE_ENV === "production", path: "/api", maxAge: renewal.maxAge });
  });
  const unavailable = async () => { throw businessError("AUTH_NOT_CONFIGURED", "认证服务暂未配置", 503, { retryable: true }); };
  // AUTH_SELF_SERVICE=disabled：六个自助端点统一快速失败，先于解析/限流/落库/哈希，避免任何副作用。
  const selfService = (handler) => async (request, reply) => {
    if (config.AUTH_SELF_SERVICE === "disabled") throw businessError("AUTH_SELF_SERVICE_DISABLED", "自助注册与找回密码功能已关闭，请联系管理员", 503, { retryable: false });
    return requireConfigured(handler)(request, reply);
  };
  const consumeIpLimit = async (request, scope, { limit = SELF_SERVICE_IP_LIMIT.limit, windowSeconds = SELF_SERVICE_IP_LIMIT.windowSeconds } = {}) => {
    const count = await consumeRateLimit(pool, { scope, key: request.ip, secret: config.AUTH_TOKEN_HMAC_KEY, limit, windowSeconds });
    if (!count) throw businessError("RATE_LIMITED", "操作过于频繁，请稍后重试", 429, { retryable: true });
  };
  // 失败计数窗口与 consumeRateLimit 对齐（同一窗口起点）；读取只在验密前做判断，不预扣额度。
  const loginFailureWindowStart = () => new Date(Math.floor(Date.now() / (LOGIN_FAILURE_WINDOW_SECONDS * 1000)) * LOGIN_FAILURE_WINDOW_SECONDS * 1000);
  const loginFailureCount = async (username) => {
    const result = await pool.query("SELECT count FROM rate_limit_buckets WHERE scope = $1 AND key_hmac = $2 AND window_started_at = $3",
      ["login:username:failed", hmac(config.AUTH_TOKEN_HMAC_KEY, username), loginFailureWindowStart()]);
    return Number(result.rows[0]?.count ?? 0);
  };
  const recordLoginFailure = (username) => consumeRateLimit(pool, { scope: "login:username:failed", key: username, secret: config.AUTH_TOKEN_HMAC_KEY, limit: Number.MAX_SAFE_INTEGER, windowSeconds: LOGIN_FAILURE_WINDOW_SECONDS });
  const transaction = async (work) => {
    const client = await pool.connect();
    try { await client.query("BEGIN"); const result = await work(client); await client.query("COMMIT"); return result; }
    catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
  };
  const createSession = async (client, user, kind, role = null) => {
    const rawToken = opaqueToken();
    const durations = durationsFor(kind);
    const csrfToken = kind === "admin" ? csrfTokenFor(rawToken) : null;
    await client.query(`INSERT INTO auth_sessions (id, user_id, token_hmac, kind, session_version, csrf_secret_hash, idle_expires_at, absolute_expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [uuidv7(), user.id, tokenHash(rawToken), kind, user.session_version, csrfToken ? tokenHash(csrfToken) : null, addMinutes(durations.idleMinutes), addMinutes(durations.absoluteMinutes)]);
    return { rawToken, csrfToken, session: { user: await publicUser(client, user, role), ...(["inspector", "application_status"].includes(kind) ? { accessToken: rawToken } : {}), ...(kind === "admin" ? { csrfToken } : {}) } };
  };
  const requireConfigured = (handler) => configured ? handler : unavailable;
  const beginCode = async (purpose, request) => {
    const body = PhoneCodeRequestSchema.parse(request.body);
    const phone = normalizePhone(body.phone);
    // 顺序固定：IP 限流 → 人机验证 → 手机号维度限流。手机号桶必须在 CAPTCHA 通过后才扣减，
    // 否则伪造票据即可把他人手机号封死（先扣桶后验证 = 可被用来封号）。
    await consumeIpLimit(request, `sms:${purpose}:ip`, { limit: 20 });
    const verified = await providers.verifyCaptcha({ ticket: body.captchaTicket, randstr: body.captchaRandstr, purpose, ip: request.ip });
    if (!verified) throw businessError("CAPTCHA_REJECTED", "验证未通过，请重试", 422);
    const phoneLimit = await consumeRateLimit(pool, { scope: `sms:${purpose}:phone`, key: phone, secret: config.AUTH_TOKEN_HMAC_KEY, limit: 1, windowSeconds: 60 });
    if (!phoneLimit) throw businessError("RATE_LIMITED", "操作过于频繁，请稍后重试", 429, { retryable: true });
    if (purpose === "password_reset") {
      const user = await pool.query("SELECT id FROM users WHERE phone_lookup_hmac = $1", [phoneHash(phone)]);
      // 未注册手机号不发短信也不落库，但必须返回与已注册完全同构的响应与文案，避免泄露注册状态。
      if (!user.rows[0]) return { phoneChallengeId: uuidv7(), message: "验证码已发送，请注意查收" };
    }
    // 验证码默认由密码学安全随机数生成；沙箱 Provider 可通过 generateCode 提供
    // 固定验证码（仅测试环境），确保“投递的验证码”与“存储的摘要”始终一致；
    // 沙箱未配固定码时返回 null，必须回退随机码，否则 code_hmac 无法计算。
    const generatedCode = typeof providers.generateCode === "function" ? await providers.generateCode() : null;
    const rawCode = generatedCode || code();
    const challenge = await transaction(async (client) => {
      await client.query(`UPDATE phone_verification_challenges SET invalidated_at = now() WHERE purpose = $1 AND phone_lookup_hmac = $2 AND consumed_at IS NULL AND invalidated_at IS NULL`, [purpose, phoneHash(phone)]);
      const row = { id: uuidv7(), phoneCiphertext: encrypt(key, phone), phoneLookup: phoneHash(phone), codeHash: tokenHash(rawCode) };
      // captcha_verification_id 只保存腾讯 RequestId（脱敏），绝不保存完整 ticket。
      await client.query(`INSERT INTO phone_verification_challenges (id,purpose,phone_lookup_hmac,phone_ciphertext,code_hmac,expires_at,resend_available_at,delivery_status,captcha_provider,captcha_verification_id,created_ip_hmac)
        VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',$8,$9,$10)`, [row.id, purpose, row.phoneLookup, row.phoneCiphertext, row.codeHash, addMinutes(5), addMinutes(1), verified.provider || "configured", verified.requestId || null, tokenHash(request.ip)]);
      return row;
    });
    try {
      const delivery = await providers.sendSms({ phone, code: rawCode, purpose });
      await pool.query("UPDATE phone_verification_challenges SET delivery_status = 'sent', provider_message_id = $2 WHERE id = $1 AND delivery_status = 'pending'", [challenge.id, delivery?.messageId || null]);
    } catch (error) {
      await pool.query("UPDATE phone_verification_challenges SET delivery_status = 'send_failed', invalidated_at = now() WHERE id = $1", [challenge.id]);
      throw businessError("SMS_UNAVAILABLE", "验证码暂时无法发送，请稍后重试", 503, { retryable: true });
    }
    return { phoneChallengeId: challenge.id, message: "验证码已发送，请注意查收" };
  };
  const verifyChallenge = async (client, { purpose, challengeId, rawCode, expectedPhone = null }) => {
    const result = await client.query("SELECT * FROM phone_verification_challenges WHERE id = $1 FOR UPDATE", [challengeId]);
    const challenge = result.rows[0];
    if (!challenge || challenge.purpose !== purpose || challenge.delivery_status !== "sent" || challenge.consumed_at || challenge.invalidated_at || new Date(challenge.expires_at) <= now()) throw businessError("SMS_CODE_INVALIDATED", "验证码已失效，请重新获取", 409);
    if (expectedPhone && challenge.phone_lookup_hmac !== phoneHash(expectedPhone)) throw businessError("SMS_CODE_INVALID", "验证码不正确", 422);
    if (!safeEqual(challenge.code_hmac, tokenHash(rawCode))) {
      throw Object.assign(businessError("SMS_CODE_INVALID", "验证码不正确", 422), { challengeFailure: challenge.id });
    }
    await client.query("UPDATE phone_verification_challenges SET consumed_at = now() WHERE id = $1", [challenge.id]);
    return challenge;
  };
  // 独立连接记录错误计数：业务事务回滚后（challenge 行锁已释放）才能执行，
  // 否则另一连接 UPDATE 同一行会被行锁阻塞。WHERE 防止对已消费/已失效 challenge 计数；
  // UPDATE 自身失败必须向上抛（fail-closed），不得静默放行。
  const recordChallengeFailure = async (challengeId) => {
    const result = await pool.query(`UPDATE phone_verification_challenges SET failed_attempts = failed_attempts + 1,
      invalidated_at = CASE WHEN failed_attempts + 1 >= max_attempts THEN now() ELSE invalidated_at END
      WHERE id = $1 AND consumed_at IS NULL AND invalidated_at IS NULL
      RETURNING failed_attempts, max_attempts`, [challengeId]);
    const row = result.rows[0];
    if (!row) throw businessError("SMS_CODE_INVALIDATED", "验证码已失效，请重新获取", 409);
    return row.failed_attempts >= row.max_attempts
      ? businessError("SMS_CODE_ATTEMPTS_EXHAUSTED", "验证码已失效，请重新获取", 422)
      : businessError("SMS_CODE_INVALID", "验证码不正确", 422);
  };
  const transactionWithChallenge = async (work) => {
    try { return await transaction(work); }
    catch (error) {
      if (!error.challengeFailure) throw error;
      throw await recordChallengeFailure(error.challengeFailure);
    }
  };

  app.post("/api/auth/register/phone-code", selfService(async (request) => beginCode("registration", request)));
  app.post("/api/auth/password-resets/code", selfService(async (request) => beginCode("password_reset", request)));
  app.post("/api/auth/register", selfService(async (request, reply) => {
    const body = RegisterRequestSchema.parse(request.body);
    await consumeIpLimit(request, "auth:register:ip");
    try {
      await transactionWithChallenge(async (client) => {
        await verifyChallenge(client, { purpose: "registration", challengeId: body.phoneChallengeId, rawCode: body.smsCode, expectedPhone: body.phone });
        // 先核验 challenge 再哈希：未认证请求不得占用 Argon2id 信号量；
        // 哈希（如 AUTH_BUSY）失败时事务回滚，challenge 保持未消费。
        const passwordHash = await passwordService.hash(body.password);
        const id = uuidv7();
        await client.query(`INSERT INTO users (id,username_display,username_normalized,display_name,phone_ciphertext,phone_lookup_hmac,phone_verified_at,password_hash,status)
          VALUES ($1,$2,$3,$2,$4,$5,now(),$6,'pending_approval')`, [id, body.username, normalizeUsername(body.username), encrypt(key, normalizePhone(body.phone)), phoneHash(body.phone), passwordHash]);
        await client.query("INSERT INTO inspector_registrations (id,user_id,status) VALUES ($1,$2,'pending_approval')", [uuidv7(), id]);
        await writeAudit(client, { id, display_name: body.username, username_display: body.username }, "registration_submitted", "registration", id, { username: body.username });
      });
    } catch (error) {
      if (error.code === "23505") throw businessError("REGISTRATION_CONFLICT", "提交未完成，请检查后重试", 409);
      throw error;
    }
    return reply.code(201).send({ message: "申请已提交，请等待审核" });
  }));
  const login = (admin) => requireConfigured(async (request, reply) => {
    const body = (admin ? AdminLoginRequestSchema : LoginRequestSchema).parse(request.body);
    const loginLimit = await consumeRateLimit(pool, { scope: `login:${admin ? "admin" : "inspector"}:ip`, key: request.ip, secret: config.AUTH_TOKEN_HMAC_KEY, limit: 20, windowSeconds: 60 });
    if (!loginLimit) throw businessError("RATE_LIMITED", "操作过于频繁，请稍后重试", 429, { retryable: true });
    const normalizedUsername = normalizeUsername(body.username);
    // 按用户名失败限流：仅失败计数，超限在验密前直接 429（削弱分布式对同一账号的撞库）。
    if ((await loginFailureCount(normalizedUsername)) >= LOGIN_FAILURE_LIMIT) throw businessError("RATE_LIMITED", "操作过于频繁，请稍后重试", 429, { retryable: true });
    const result = await pool.query("SELECT * FROM users WHERE username_normalized = $1", [normalizedUsername]);
    const user = result.rows[0];
    // 用户不存在时对预计算 dummy Argon2id 哈希做一次 verify，抹平「账号是否存在」的响应时序差。
    let passwordOk = false;
    if (user) passwordOk = await passwordService.verify(user.password_hash, body.password);
    else await passwordService.verify(await dummyPasswordHash(passwordService), body.password);
    if (!user || !passwordOk) {
      await recordLoginFailure(normalizedUsername);
      // 审计：已知账号密码错误记为失败事件（用户名不存在的探测不记录，避免噪音）
      if (user && !passwordOk) {
        try {
          await pool.query("INSERT INTO audit_logs (id,actor_id,actor_name,actor_username,action,subject_type,subject_id,data_json) VALUES ($1,$2,$3,$4,'login_failed','user',$5,$6)",
            [uuidv7(), user.id, user.display_name, user.username_display, user.id, JSON.stringify({ admin, username: body.username })]);
        } catch { /* 审计写入失败不影响登录报错 */ }
      }
      throw businessError("INVALID_CREDENTIALS", "用户名或密码不正确", 401);
    }
    let role = null;
    if (admin) {
      // 主角色按明确优先级取（多角色账号不得被字母序误判，如 super_admin+inspector）。
      const roleResult = await pool.query(`SELECT r2.code FROM user_roles ur JOIN roles r2 ON r2.id = ur.role_id WHERE ur.user_id = $1 AND ur.revoked_at IS NULL ORDER BY ${PRIMARY_ROLE_SQL} LIMIT 1`, [user.id]);
      role = roleResult.rows[0]?.code;
      // 可登后台 = 持有任一管理员类角色（多角色的 super_admin 不得因主角色误判被拒）。
      const adminRole = await pool.query(`SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1 AND ur.revoked_at IS NULL AND r.code = ANY($2) LIMIT 1`, [user.id, ADMIN_ROLE_CODES]);
      // 状态异常或没有角色时保持统一 401（防枚举）；持有探员等非管理员角色的账号明确提示无权限。
      if (user.status !== "approved_active" || !role) throw businessError("INVALID_CREDENTIALS", "用户名或密码不正确", 401);
      if (!adminRole.rows[0]) throw businessError("ADMIN_ACCESS_DENIED", "该账号没有后台管理权限，请使用探店员小程序", 403);
    }
    if (!admin && user.status === "disabled") throw businessError("ACCOUNT_DISABLED", "账号已停用，请联系管理员", 403);
    const kind = admin ? "admin" : user.status === "approved_active" ? "inspector" : "application_status";
    const session = await transaction(async (client) => {
      await client.query("UPDATE users SET last_login_at = now() WHERE id = $1", [user.id]);
      // 审计：登录成功（动作名区分端侧，操作审计页展示「管理员登录后台/探员登录小程序」）
      await client.query("INSERT INTO audit_logs (id,actor_id,actor_name,actor_username,action,subject_type,subject_id,data_json) VALUES ($1,$2,$3,$4,$5,'user',$6,'{}'::jsonb)",
        [uuidv7(), user.id, user.display_name, user.username_display, admin ? "admin_login" : "inspector_login", user.id]);
      const created = await createSession(client, user, kind, role);
      // 登录响应与 /api/me 保持一致：携带权限集合（前端菜单按 audit:read 等权限显隐）
      if (admin) {
        const perms = await client.query(`SELECT DISTINCT p.code FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id
          WHERE ur.user_id = $1 AND ur.revoked_at IS NULL`, [user.id]);
        created.session.user.permissions = perms.rows.map((row) => row.code);
      }
      return created;
    });
    if (admin) {
      // 登录 cookie 的 maxAge 与闲置窗口一致（此时距绝对上限必然更远）：之后由 onSend 在每个
      // 有效请求上续写，活跃管理员不再被固定 30 分钟的 cookie 逼下线。
      reply.setCookie("junde_admin_session", session.rawToken, { httpOnly: true, sameSite: "strict", secure: config.NODE_ENV === "production", path: "/api", maxAge: durationsFor("admin").idleMinutes * 60 });
    }
    return session.session;
  });
  app.post("/api/auth/login", login(false));
  app.post("/api/admin/auth/login", login(true));
  const sessionFor = async (request, allowAdmin = true) => {
    // 严格 Bearer 解析：非 Bearer/畸形头一律按「未提供」处理（不能把 Basic 等头的原文当令牌，
    // 否则会拿垃圾值查会话并放大无效查询）。bearer 与 cookie 同时出现仍视为歧义。
    const authorization = typeof request.headers.authorization === "string" ? request.headers.authorization.trim() : "";
    const bearer = /^Bearer\s+(\S+)$/i.exec(authorization)?.[1] ?? null;
    const cookie = request.cookies.junde_admin_session;
    if (bearer && cookie) throw businessError("AUTH_AMBIGUOUS", "登录状态无效，请重新登录", 400);
    const raw = bearer || (allowAdmin ? cookie : null);
    if (!raw) throw businessError("SESSION_EXPIRED", "登录已失效，请重新登录", 401);
    const result = await pool.query(`SELECT s.*, u.id user_id, u.display_name, u.username_display, u.status user_status, u.session_version current_session_version
      FROM auth_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hmac = $1 AND s.revoked_at IS NULL AND s.idle_expires_at > now() AND s.absolute_expires_at > now()`, [tokenHash(raw)]);
    const session = result.rows[0];
    if (!session || session.session_version !== session.current_session_version) throw businessError("SESSION_EXPIRED", "登录已失效，请重新登录", 401);
    // 滑动续期：每次有效请求刷新闲置窗口（admin 120 分钟，探店员 12 小时），
    // 持续操作不掉线；absolute_expires_at 仍为绝对上限兜底——idle 一律被 absolute 收口
    //（满足 idle <= absolute 表约束），绝不因续期越过绝对上限。
    const durations = durationsFor(session.kind);
    await pool.query("UPDATE auth_sessions SET idle_expires_at = least(now() + make_interval(mins => $2), absolute_expires_at), last_seen_at = now() WHERE id = $1", [session.id, durations.idleMinutes]);
    session.rawTokenUsed = raw;
    // admin cookie 会话标记浏览器 cookie 续期：maxAge 取「闲置窗口」与「距绝对上限剩余秒数」
    // 的较小值——cookie 跟随会话活性滚动，但绝不越过绝对上限变相永续。探员 bearer 会话不涉及。
    if (!bearer && session.kind === "admin") {
      const remainingSeconds = Math.floor((new Date(session.absolute_expires_at).getTime() - Date.now()) / 1000);
      const maxAge = Math.min(durations.idleMinutes * 60, remainingSeconds);
      if (maxAge > 0) request.adminCookieRenewal = { value: cookie, maxAge };
    }
    return session;
  };
  app.get("/api/me", requireConfigured(async (request) => {
    const session = await sessionFor(request);
    const roleResult = session.kind === "admin" ? await pool.query(`SELECT r2.code FROM user_roles ur JOIN roles r2 ON r2.id = ur.role_id WHERE ur.user_id = $1 AND ur.revoked_at IS NULL ORDER BY ${PRIMARY_ROLE_SQL} LIMIT 1`, [session.user_id]) : { rows: [] };
    const role = roleResult.rows[0]?.code;
    // CSRF 令牌按会话稳定派生（不再每次 /api/me 轮换）：多标签页共享同一令牌互不失效。
    // 旧版本会话的摘要还是轮换残留，这里一次性迁移为派生令牌的摘要，让存量会话也无缝续用。
    const csrfToken = session.kind === "admin" && session.rawTokenUsed ? csrfTokenFor(session.rawTokenUsed) : null;
    if (csrfToken && session.csrf_secret_hash !== tokenHash(csrfToken)) await pool.query("UPDATE auth_sessions SET csrf_secret_hash = $2 WHERE id = $1", [session.id, tokenHash(csrfToken)]);
    // 权限集合（用户全部角色的权限并集）：前端菜单按权限显隐（如 audit:read 控制操作审计入口）
    const permissions = session.kind === "admin"
      ? (await pool.query(`SELECT DISTINCT p.code FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id
          WHERE ur.user_id = $1 AND ur.revoked_at IS NULL`, [session.user_id])).rows.map((row) => row.code)
      : [];
    return { user: { id: session.user_id, displayName: session.display_name, status: session.user_status, ...(role ? { role, scopeLabel: await scopeLabelFor(pool, session.user_id, role) } : {}), ...(session.kind === "admin" ? { permissions } : {}) }, ...(csrfToken ? { csrfToken } : {}) };
  }));
  const logout = requireConfigured(async (request, reply) => {
    const session = await sessionFor(request);
    // 管理端会话（cookie）登出必须校验 CSRF：跨站请求可携带 cookie 但读不到 csrfToken，
    // 必须拦下「被强制登出」；探员 Bearer 会话不存在浏览器自动携带问题，行为保持不变。
    if (session.kind === "admin") {
      const suppliedCsrf = request.headers["x-csrf-token"];
      if (typeof session.csrf_secret_hash !== "string" || typeof suppliedCsrf !== "string" || !safeEqual(session.csrf_secret_hash, tokenHash(suppliedCsrf))) throw businessError("CSRF_INVALID", "操作未完成，请刷新后重试", 403);
    }
    await pool.query("UPDATE auth_sessions SET revoked_at = now(), revoke_reason = 'logout' WHERE id = $1 AND revoked_at IS NULL", [session.id]);
    // 审计：区分端侧记录主动退出
    try {
      await writeAudit(pool, session, session.kind === "admin" ? "admin_logout" : "inspector_logout", "user", session.user_id);
    } catch { /* 审计写入失败不影响登出 */ }
    // 显式登出必须撤销 onSend 的 cookie 续期标记，再清 cookie：绝不让续期把已登出的 cookie 写回浏览器。
    // clearCookie 属性必须与 setCookie 完全一致（httpOnly/secure/sameSite/path），否则浏览器可能删不掉。
    delete request.adminCookieRenewal;
    reply.clearCookie("junde_admin_session", { httpOnly: true, sameSite: "strict", secure: config.NODE_ENV === "production", path: "/api" });
    return reply.code(204).send();
  });
  app.post("/api/auth/logout", logout);
  app.post("/api/admin/auth/logout", logout);
  app.post("/api/auth/registration/resubmit", selfService(async (request) => {
    const body = RegistrationResubmitSchema.parse(request.body);
    await consumeIpLimit(request, "auth:registration-resubmit:ip");
    const session = await sessionFor(request, false);
    if (session.kind !== "application_status" || session.user_status !== "rejected") throw businessError("REGISTRATION_NOT_REJECTED", "当前申请无法重新提交", 409);
    await transactionWithChallenge(async (client) => {
      const challenge = await verifyChallenge(client, { purpose: "registration", challengeId: body.phoneChallengeId, rawCode: body.smsCode });
      const user = await client.query("SELECT phone_lookup_hmac FROM users WHERE id = $1 FOR UPDATE", [session.user_id]);
      if (!user.rows[0] || user.rows[0].phone_lookup_hmac !== challenge.phone_lookup_hmac) throw businessError("SMS_CODE_INVALID", "验证码不正确", 422);
      const registration = await client.query("SELECT id FROM inspector_registrations WHERE user_id = $1 AND status = 'rejected' ORDER BY submitted_at DESC LIMIT 1 FOR UPDATE", [session.user_id]);
      if (!registration.rows[0]) throw businessError("REGISTRATION_NOT_REJECTED", "当前申请无法重新提交", 409);
      await client.query("UPDATE users SET status = 'pending_approval' WHERE id = $1 AND status = 'rejected'", [session.user_id]);
      await client.query("INSERT INTO inspector_registrations (id,user_id,status,previous_registration_id) VALUES ($1,$2,'pending_approval',$3)", [uuidv7(), session.user_id, registration.rows[0].id]);
      await writeAudit(client, session, "registration_resubmitted", "registration", registration.rows[0].id);
    });
    return { message: "申请已重新提交，请等待审核" };
  }));
  const adminReadSession = async (request, permission) => {
    const session = await sessionFor(request);
    if (session.kind !== "admin") throw businessError("FORBIDDEN", "你没有权限进行此操作", 403);
    const authorization = await authorizeAdmin(pool, { userId: session.user_id, permission });
    if (!authorization.allowed) throw businessError("FORBIDDEN", "你没有权限进行此操作", 403);
    // 数据范围随会话带出（user_data_scopes 行数组）：列表查询静默过滤、写操作断言 403。
    session.scopes = authorization.scopes;
    return session;
  };
  const adminSession = async (request, permission) => {
    const session = await adminReadSession(request, permission);
    const suppliedCsrf = request.headers["x-csrf-token"];
    if (typeof suppliedCsrf !== "string" || !safeEqual(session.csrf_secret_hash, tokenHash(suppliedCsrf))) throw businessError("CSRF_INVALID", "操作未完成，请刷新后重试", 403);
    IdempotencyKeySchema.parse(request.headers["idempotency-key"]);
    return session;
  };
  app.get("/api/admin/inspector-registrations", requireConfigured(async (request) => {
    await adminReadSession(request, "registration:review");
    const { cursor, limit } = CursorPageSchema.parse(request.query);
    // order=desc 取最新（id 为 uuidv7 时间有序）；默认 asc 保持既有行为，未知值按 asc。
    const order = request.query.order === "desc" ? { sql: "DESC", op: "<" } : { sql: "ASC", op: ">" };
    const result = await pool.query(`SELECT r.id,r.user_id,r.status,r.submitted_at,r.revision,u.display_name,u.username_display,u.phone_ciphertext
      FROM inspector_registrations r JOIN users u ON u.id = r.user_id
      WHERE ($1::uuid IS NULL OR r.id ${order.op} $1) ORDER BY r.id ${order.sql} LIMIT $2`, [cursor || null, limit + 1]);
    const rows = result.rows.slice(0, limit).map((row) => {
      const phone = decrypt(key, row.phone_ciphertext).replace(/^\+86/, "");
      return { id: row.id, userId: row.user_id, displayName: row.display_name, username: row.username_display, maskedPhone: `${phone.slice(0, 3)}****${phone.slice(-4)}`, appliedAt: row.submitted_at.toISOString(), status: row.status, revision: Number(row.revision) };
    });
    return { items: rows, nextCursor: result.rows.length > limit ? rows.at(-1).id : null };
  }));
  // 用户类型判定：admin 类角色 = 管理员/审计员，inspector = 探员。
  // 权限/保护判断一律看「是否持有任一有效角色」，主角色只用于展示；绝不能用 ORDER BY r.code LIMIT 1
  // 取单角色——多角色账号会被字母序误判（如 admin+auditor 被当成 admin，super_admin+inspector 被当成 inspector）。
  const ADMIN_ROLE_CODES = ["admin", "auditor", "super_admin", "operations_admin", "reviewer", "store_manager"];
  const ADMIN_ROLE_SET = new Set(ADMIN_ROLE_CODES);
  const isAdminRole = (roleCode) => ADMIN_ROLE_SET.has(roleCode);
  // 详情/列表的主角色展示优先级（super_admin > operations_admin > admin > auditor > reviewer > store_manager > inspector）。
  const PRIMARY_ROLE_SQL = "array_position(ARRAY['super_admin','operations_admin','admin','auditor','reviewer','store_manager','inspector']::text[], r2.code)";
  const activeRoleCodes = async (client, userId) => (await client.query(
    "SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1 AND ur.revoked_at IS NULL", [userId])).rows.map((row) => row.code);
  const activePermissionCodes = async (client, userId) => (await client.query(
    `SELECT DISTINCT p.code FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id
      WHERE ur.user_id = $1 AND ur.revoked_at IS NULL`, [userId])).rows.map((row) => row.code);
  const rolePermissionCodes = async (client, roleCode) => (await client.query(
    `SELECT p.code FROM roles r JOIN role_permissions rp ON rp.role_id = r.id JOIN permissions p ON p.id = rp.permission_id
      WHERE r.code = $1`, [roleCode])).rows.map((row) => row.code);
  // 操作者的全部有效角色码与有效权限码并集：角色层级判断不能只看登录时取到的单角色。
  const operatorContext = async (session) => {
    const roleCodes = await activeRoleCodes(pool, session.user_id);
    const permissionCodes = new Set(await activePermissionCodes(pool, session.user_id));
    return { roleCodes, permissionCodes, isSuperAdmin: roleCodes.includes("super_admin"), fullScope: hasFullScope(session.scopes) };
  };
  // 剩余管理员计数：只统计 approved_active 用户（已停用管理员不算存活），按用户去重。
  const remainingActiveAdminCount = async (client, excludeUserId) => (await client.query(
    `SELECT count(DISTINCT ur.user_id)::int n FROM user_roles ur JOIN roles r ON r.id = ur.role_id
      JOIN users u ON u.id = ur.user_id AND u.status = 'approved_active'
      WHERE ur.revoked_at IS NULL AND r.code = ANY($1) AND ur.user_id <> $2`, [ADMIN_ROLE_CODES, excludeUserId])).rows[0].n;
  // R2'：非超管对任何账号的改密/状态/角色/范围/停用/启用/删除，都要求目标「当前持有的全部有效权限」
  // 是操作者权限并集的子集——否则普通全范围 admin 可直接重置/停用/删除 auditor 账号绕过 R2 提权。
  const assertTargetPermissionsWithinOperator = async (client, operator, targetRoles) => {
    if (operator.isSuperAdmin) return;
    for (const roleCode of [...new Set(targetRoles)]) {
      const required = await rolePermissionCodes(client, roleCode);
      if (required.some((permission) => !operator.permissionCodes.has(permission))) throw businessError("FORBIDDEN", "无权管理权限超出自身范围的账号", 403);
    }
  };
  const scopeForbidden = () => { throw businessError("SCOPE_FORBIDDEN", "该数据不在你的管理范围内", 403); };
  // 解析并校验数据范围目标：region/store 必须存在（422），受限管理员必须被自身范围覆盖（403）；
  // self=true 时「扩大自己的范围」按自保护 422 处理（R4）。
  const resolveScope = async (client, scopes, { scopeType, regionId, storeId }, { self = false } = {}) => {
    const selfFail = () => { throw businessError("SELF_PROTECTED", "不能扩大自己的数据范围", 422); };
    if (scopeType === "all") {
      if (!hasFullScope(scopes)) { if (self) selfFail(); scopeForbidden(); }
      return { scopeType, regionId: null, storeId: null };
    }
    if (scopeType === "region") {
      if (!regionId) throw businessError("REGION_REQUIRED", "请选择区域", 422);
      if (!(await client.query("SELECT 1 FROM regions WHERE id = $1", [regionId])).rows[0]) throw businessError("REGION_NOT_FOUND", "区域不存在", 422);
      if (!hasFullScope(scopes)) await assertRegionCovered(client, scopes, regionId, self ? selfFail : scopeForbidden);
      return { scopeType, regionId, storeId: null };
    }
    if (scopeType === "store") {
      if (!storeId) throw businessError("STORE_REQUIRED", "请选择门店", 422);
      if (!(await client.query("SELECT 1 FROM stores WHERE id = $1", [storeId])).rows[0]) throw businessError("STORE_NOT_FOUND", "门店不存在", 422);
      if (!hasFullScope(scopes)) await assertStoreCovered(client, scopes, storeId, self ? selfFail : scopeForbidden);
      return { scopeType, regionId: null, storeId };
    }
    throw businessError("SCOPE_REQUIRED", "请选择数据范围", 422);
  };
  // 账号写操作保护规则（R1–R4 + R2' + 最后活跃管理员）：事务外非锁定预检与事务内 FOR UPDATE 后复核共用。
  // 返回本次角色是否真的变更、变更后是否仍持管理类角色、以及校验过的范围写入值。
  const assertAccountMutationAllowed = async (client, { session, operator, targetId, targetRoles, body, isSelf = false, checkLastAdmin = false }) => {
    const roleChange = body.kind !== undefined && !targetRoles.includes(body.kind);
    const adminAfter = (roleChange ? [body.kind] : targetRoles).some(isAdminRole);
    const targetIsAdmin = targetRoles.some(isAdminRole);
    // R1：非超管不得操作任何持有 super_admin 的账号（改密/状态/角色/范围/删除一律拦截）。
    if (!operator.isSuperAdmin && targetRoles.includes("super_admin")) throw businessError("FORBIDDEN", "无权操作超级管理员账号", 403);
    // R2'：与是否改角色无关——目标当前持有的全部有效权限都必须在操作者权限内（建号路径 targetRoles=[] 自然通过）。
    await assertTargetPermissionsWithinOperator(client, operator, targetRoles);
    // R3(c)：范围受限管理员不得操作其他管理类账号，只能管理探员。
    if (!operator.fullScope && !isSelf && targetIsAdmin) throw businessError("FORBIDDEN", "你没有权限管理其他管理员账号", 403);
    // R4：任何人不能修改自己的角色；停用/降级自己沿用既有保护。
    if (isSelf && roleChange) throw businessError("SELF_PROTECTED", "不能修改自己的角色", 422);
    if (isSelf && targetIsAdmin && (body.status === "disabled" || (roleChange && body.kind === "inspector"))) throw businessError("SELF_PROTECTED", "不能停用或降级自己的账号", 422);
    if (checkLastAdmin && targetIsAdmin && (body.status === "disabled" || (roleChange && body.kind === "inspector"))) {
      if ((await remainingActiveAdminCount(client, targetId)) === 0) throw businessError("LAST_ADMIN_PROTECTED", "不能移除最后一名管理员", 422);
    }
    // R2：授予的角色权限集合必须是操作者权限并集的子集（如普通 admin 无 audit:read，不能授予 auditor）。
    if (roleChange) {
      const required = await rolePermissionCodes(client, body.kind);
      if (required.some((permission) => !operator.permissionCodes.has(permission))) throw businessError("FORBIDDEN", "不能授予超出自身权限的角色", 403);
    }
    // R3(a)(b)/R4：变更后仍持管理类角色时解析范围（未传 scopeType 的默认 all 同样受 R3 约束）；
    // 目标（变更后）无管理类角色时忽略 scopeType。
    const scope = adminAfter && (roleChange || body.scopeType !== undefined)
      ? await resolveScope(client, session.scopes, { scopeType: body.scopeType ?? "all", regionId: body.regionId ?? null, storeId: body.storeId ?? null }, { self: isSelf })
      : null;
    return { roleChange, adminAfter, scope };
  };
  const userRowFor = (row) => ({
    id: row.id,
    username: row.username_display,
    displayName: row.display_name,
    maskedPhone: row.phone_display === null ? null : `${row.phone_display.slice(0, 3)}****${row.phone_display.slice(-4)}`,
    roleCode: row.role_code,
    scopeType: row.scope_type || null,
    scopeLabel: row.scope_type === "all" ? "全部" : row.scope_type === "region" ? row.scope_region_name : row.scope_store_name || null,
    regionId: row.scope_region_id || null,
    storeId: row.scope_store_id || null,
    source: row.registration_id ? "registration" : "manual",
    status: row.status,
    revision: Number(row.revision),
  });
  app.get("/api/admin/users", requireConfigured(async (request) => {
    await adminReadSession(request, "user:manage");
    const kind = request.query.kind === "admin" ? "admin" : request.query.kind === "inspector" ? "inspector" : null;
    const { cursor, limit } = CursorPageSchema.parse(request.query);
    // 一个用户可能同时持有多个角色（如管理员+审计）：用 EXISTS 过滤 + 子查询取主角色，避免 JOIN 产生重复行
    const roleFilter = kind === "admin" ? `r.code = ANY($3)` : `r.code = 'inspector'`;
    const primaryRole = kind === "admin"
      ? `(SELECT r2.code FROM user_roles ur2 JOIN roles r2 ON r2.id = ur2.role_id WHERE ur2.user_id = u.id AND ur2.revoked_at IS NULL AND r2.code = ANY($3) ORDER BY ${PRIMARY_ROLE_SQL} LIMIT 1)`
      : `(SELECT r2.code FROM user_roles ur2 JOIN roles r2 ON r2.id = ur2.role_id WHERE ur2.user_id = u.id AND ur2.revoked_at IS NULL AND r2.code = 'inspector' LIMIT 1)`;
    const roleParams = kind === "admin" ? [ADMIN_ROLE_CODES] : null;
    // order=desc 取最新（id 为 uuidv7 时间有序）；默认 asc 保持既有行为，未知值按 asc。
    const order = request.query.order === "desc" ? { sql: "DESC", op: "<" } : { sql: "ASC", op: ">" };
    // scope/注册行用 LEFT JOIN LATERAL LIMIT 1 取单行：历史数据可能同时存在多条有效范围/多条已通过注册，
    // 普通 JOIN 会让同一用户重复出现、破坏游标分页的稳定性。
    const result = await pool.query(`SELECT u.id,u.username_display,u.display_name,u.status,u.session_version revision,u.phone_ciphertext,${primaryRole} role_code,
        s.scope_type,s.region_id scope_region_id,s.store_id scope_store_id,region.name scope_region_name,store.name scope_store_name,reg.id registration_id
      FROM users u
      LEFT JOIN LATERAL (SELECT scope_type,region_id,store_id FROM user_data_scopes s WHERE s.user_id = u.id AND s.revoked_at IS NULL
        ORDER BY s.granted_at DESC, s.id DESC LIMIT 1) s ON true
      LEFT JOIN regions region ON region.id = s.region_id
      LEFT JOIN stores store ON store.id = s.store_id
      LEFT JOIN LATERAL (SELECT id FROM inspector_registrations reg WHERE reg.user_id = u.id AND reg.status = 'approved_active'
        ORDER BY reg.submitted_at DESC, reg.id DESC LIMIT 1) reg ON true
      WHERE EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id AND ur.revoked_at IS NULL AND ${roleFilter})
        AND ($1::uuid IS NULL OR u.id ${order.op} $1) ORDER BY u.id ${order.sql} LIMIT $2`,
      [cursor || null, limit + 1, ...(roleParams || [])]);
    const rows = result.rows.slice(0, limit).map((row) => {
      let phone_display = null;
      try {
        phone_display = decrypt(key, row.phone_ciphertext).replace(/^\+86/, "");
      } catch {
        phone_display = null;
      }
      return userRowFor({ ...row, phone_display });
    });
    return { items: rows, nextCursor: result.rows.length > limit ? rows.at(-1).id : null };
  }));
  // 用户详情（Admin 深链接/刷新编辑页用）：与列表同权限（user:manage），行结构与列表一致；
  // 主角色优先取管理类角色（与 kind=admin 列表的主角色语义一致），探员回退 inspector。
  app.get("/api/admin/users/:id", requireConfigured(async (request) => {
    await adminReadSession(request, "user:manage");
    const id = SecureUuidSchema.parse(request.params.id);
    const primaryRole = `(SELECT r2.code FROM user_roles ur2 JOIN roles r2 ON r2.id = ur2.role_id WHERE ur2.user_id = u.id AND ur2.revoked_at IS NULL ORDER BY ${PRIMARY_ROLE_SQL} LIMIT 1)`;
    const result = await pool.query(`SELECT u.id,u.username_display,u.display_name,u.status,u.session_version revision,u.phone_ciphertext,${primaryRole} role_code,
        s.scope_type,s.region_id scope_region_id,s.store_id scope_store_id,region.name scope_region_name,store.name scope_store_name,reg.id registration_id
      FROM users u
      LEFT JOIN LATERAL (SELECT scope_type,region_id,store_id FROM user_data_scopes s WHERE s.user_id = u.id AND s.revoked_at IS NULL
        ORDER BY s.granted_at DESC, s.id DESC LIMIT 1) s ON true
      LEFT JOIN regions region ON region.id = s.region_id
      LEFT JOIN stores store ON store.id = s.store_id
      LEFT JOIN LATERAL (SELECT id FROM inspector_registrations reg WHERE reg.user_id = u.id AND reg.status = 'approved_active'
        ORDER BY reg.submitted_at DESC, reg.id DESC LIMIT 1) reg ON true
      WHERE u.id = $1 LIMIT 1`, [id]);
    if (!result.rows[0]) throw businessError("USER_NOT_FOUND", "账号不存在或已被删除", 404);
    let phone_display = null;
    try {
      phone_display = decrypt(key, result.rows[0].phone_ciphertext).replace(/^\+86/, "");
    } catch {
      phone_display = null;
    }
    return { user: userRowFor({ ...result.rows[0], phone_display }) };
  }));
  app.post("/api/admin/users", requireConfigured(async (request, reply) => {
    const session = await adminSession(request, "user:manage");
    const body = UserCreateSchema.parse(request.body);
    const operator = await operatorContext(session);
    const existing = await pool.query("SELECT 1 FROM users WHERE username_normalized = $1 OR phone_lookup_hmac = $2", [normalizeUsername(body.username), hmac(config.AUTH_TOKEN_HMAC_KEY, normalizePhone(body.phone))]);
    if (existing.rows[0]) throw businessError("USER_CONFLICT", "用户名或手机号已存在", 409);
    const role = await pool.query("SELECT id FROM roles WHERE code = $1", [body.kind]);
    if (!role.rows[0]) throw businessError("ROLE_NOT_FOUND", "角色不存在", 422);
    // 建号即授权：R2（角色权限不得超出操作者）与 R3（范围受限管理员的默认 all/范围外）都必须在落库前拦住。
    const { scope } = await assertAccountMutationAllowed(pool, { session, operator, targetId: null, targetRoles: [], body });
    const passwordHash = await passwordService.hash(body.password);
    const id = uuidv7();
    const normalizedPhone = normalizePhone(body.phone);
    await transaction(async (client) => {
      await client.query(`INSERT INTO users (id,username_display,username_normalized,display_name,phone_ciphertext,phone_lookup_hmac,phone_verified_at,password_hash,status)
        VALUES ($1,$2,$3,$4,$5,$6,now(),$7,'approved_active')`,
        [id, body.username, normalizeUsername(body.username), body.displayName, encrypt(key, normalizedPhone), hmac(config.AUTH_TOKEN_HMAC_KEY, normalizedPhone), passwordHash]);
      await client.query("INSERT INTO user_roles (id,user_id,role_id) VALUES ($1,$2,$3)", [uuidv7(), id, role.rows[0].id]);
      if (scope) {
        await client.query(`INSERT INTO user_data_scopes (id,user_id,scope_type,region_id,store_id) VALUES ($1,$2,$3,$4,$5)`,
          [uuidv7(), id, scope.scopeType, scope.regionId, scope.storeId]);
      }
      await client.query(`INSERT INTO audit_logs (id,actor_id,actor_name,actor_username,action,subject_type,subject_id,data_json) VALUES ($1,$2,$3,$4,'user_created','user',$5,$6)`,
        [uuidv7(), session.user_id, session.display_name, session.username_display, id, JSON.stringify({ kind: body.kind, username: body.username, scopeType: scope?.scopeType ?? null })]);
    });
    return reply.code(201).send({ user: { id, username: body.username, displayName: body.displayName, kind: body.kind } });
  }));
  app.patch("/api/admin/users/:id", requireConfigured(async (request) => {
    const session = await adminSession(request, "user:manage");
    const body = UserUpdateSchema.parse(request.body);
    const id = SecureUuidSchema.parse(request.params.id);
    const operator = await operatorContext(session);
    const isSelf = id === session.user_id;
    // 非锁定预检（目标存在性 + R1–R4）：密码哈希较慢，必须先拒绝越权再计算；
    // 事务内 FOR UPDATE 后按同一规则复核，防止预检与写入之间目标角色/范围被并发改动。
    const preview = await pool.query("SELECT u.id,u.status FROM users u WHERE u.id = $1", [id]);
    if (!preview.rows[0]) throw businessError("USER_NOT_FOUND", "用户不存在", 404);
    await assertAccountMutationAllowed(pool, { session, operator, targetId: id, targetRoles: await activeRoleCodes(pool, id), body, isSelf, checkLastAdmin: true });
    const passwordHash = body.password ? await passwordService.hash(body.password) : null;
    const changed = await transaction(async (client) => {
      const current = await client.query("SELECT u.id,u.status,u.session_version revision,u.username_display FROM users u WHERE u.id = $1 FOR UPDATE", [id]);
      if (!current.rows[0]) throw businessError("USER_NOT_FOUND", "用户不存在", 404);
      const target = current.rows[0];
      const targetRoles = await activeRoleCodes(client, id);
      const { roleChange, adminAfter, scope } = await assertAccountMutationAllowed(client, { session, operator, targetId: id, targetRoles, body, isSelf, checkLastAdmin: true });
      if (passwordHash) {
        await client.query("UPDATE users SET password_hash = $2,password_changed_at = now(),session_version = session_version + 1 WHERE id = $1", [id, passwordHash]);
      }
      if (body.displayName !== undefined) await client.query("UPDATE users SET display_name = $2 WHERE id = $1", [id, body.displayName]);
      if (body.status !== undefined && target.status !== body.status) {
        await client.query("UPDATE users SET status = $2, disabled_at = CASE WHEN $2 = 'disabled' THEN now() ELSE NULL END, session_version = session_version + 1 WHERE id = $1", [id, body.status]);
        if (body.status === "disabled") await client.query("UPDATE auth_sessions SET revoked_at = now(),revoke_reason = 'disabled' WHERE user_id = $1 AND revoked_at IS NULL", [id]);
      }
      if (roleChange) {
        // 按精确角色码判断：只有目标未持有 body.kind 时才吊销全部有效角色并授予新角色，
        // 目标已持有该角色时保持原样（不得误删并存的 auditor 等角色）。
        const newRole = await client.query("SELECT id FROM roles WHERE code = $1", [body.kind]);
        if (!newRole.rows[0]) throw businessError("ROLE_NOT_FOUND", "角色不存在", 422);
        await client.query("UPDATE user_roles SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [id]);
        await client.query("INSERT INTO user_roles (id,user_id,role_id) VALUES ($1,$2,$3)", [uuidv7(), id, newRole.rows[0].id]);
        // 角色切换时范围行整体替换：admin/auditor 写入新范围，inspector 只吊销旧范围。
        await client.query("UPDATE user_data_scopes SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [id]);
        if (scope) await client.query(`INSERT INTO user_data_scopes (id,user_id,scope_type,region_id,store_id) VALUES ($1,$2,$3,$4,$5)`,
          [uuidv7(), id, scope.scopeType, scope.regionId, scope.storeId]);
      } else if (body.scopeType !== undefined && adminAfter && scope) {
        // 仅改范围（auditor 同样允许）：吊销旧行 + 插入新行；目标无管理类角色时已在保护规则里忽略。
        await client.query("UPDATE user_data_scopes SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [id]);
        await client.query(`INSERT INTO user_data_scopes (id,user_id,scope_type,region_id,store_id) VALUES ($1,$2,$3,$4,$5)`,
          [uuidv7(), id, scope.scopeType, scope.regionId, scope.storeId]);
      }
      const fields = Object.keys(body).filter((name) => name !== "password");
      await client.query(`INSERT INTO audit_logs (id,actor_id,actor_name,actor_username,action,subject_type,subject_id,data_json) VALUES ($1,$2,$3,$4,'user_updated','user',$5,$6)`,
        [uuidv7(), session.user_id, session.display_name, session.username_display, id, JSON.stringify({ changed: fields, passwordReset: Boolean(body.password) })]);
      return { id, kind: body.kind || (adminAfter ? "admin" : "inspector") };
    });
    return { user: changed };
  }));
  app.delete("/api/admin/users/:id", requireConfigured(async (request) => {
    const session = await adminSession(request, "user:manage");
    const id = SecureUuidSchema.parse(request.params.id);
    if (id === session.user_id) throw businessError("SELF_PROTECTED", "不能删除自己的账号", 422);
    const operator = await operatorContext(session);
    await transaction(async (client) => {
      const current = await client.query("SELECT u.id,u.status,u.session_version revision,u.username_display FROM users u WHERE u.id = $1 FOR UPDATE", [id]);
      if (!current.rows[0]) throw businessError("USER_NOT_FOUND", "用户不存在", 404);
      const target = current.rows[0];
      const targetRoles = await activeRoleCodes(client, id);
      // R1：非超管不得删除超管；R2'：目标当前权限必须落在操作者权限内；R3(c)：范围受限管理员不得删除其他管理类账号。
      if (!operator.isSuperAdmin && targetRoles.includes("super_admin")) throw businessError("FORBIDDEN", "无权操作超级管理员账号", 403);
      await assertTargetPermissionsWithinOperator(client, operator, targetRoles);
      if (!operator.fullScope && targetRoles.some(isAdminRole)) throw businessError("FORBIDDEN", "你没有权限管理其他管理员账号", 403);
      if (targetRoles.some(isAdminRole) && (await remainingActiveAdminCount(client, id)) === 0) throw businessError("LAST_ADMIN_PROTECTED", "不能删除最后一名管理员", 422);
      // 只有「主体关系」才阻止删除：被指派的探店任务、提交记录、注册申请——记录本身就是关于这个人的。
      // created_by/published_by/granted_by 等归属字段只代表「谁操作的」，业务记录属于组织而非个人：
      // 删除账号时这些归属统一移交给当前操作者，不作为删除障碍（审计日志同理：快照保留、actor_id 置空）。
      const subject = await client.query(`SELECT EXISTS(
        SELECT 1 FROM audit_assignments WHERE inspector_id = $1
        UNION ALL SELECT 1 FROM submission_versions WHERE submitted_by = $1
        UNION ALL SELECT 1 FROM inspector_registrations WHERE user_id = $1
      ) AS referenced`, [id]);
      if (subject.rows[0].referenced) throw businessError("USER_DELETE_NOT_ALLOWED", "该账号已参与业务数据（有探店任务、提交记录或注册申请），无法删除，可改为停用", 409);
      const takeovers = [
        ["inspector_registrations", "reviewed_by"], ["user_roles", "granted_by"], ["user_data_scopes", "granted_by"],
        ["stores", "location_verified_by"], ["questionnaire_templates", "created_by"], ["questionnaire_versions", "created_by"], ["questionnaire_versions", "published_by"],
        ["audit_campaigns", "created_by"], ["audit_campaigns", "published_by"], ["audit_campaigns", "cancelled_by"],
        ["audit_assignments", "created_by"], ["audit_assignments", "assigned_by"], ["audit_assignments", "cancelled_by"], ["audit_assignments", "last_extended_by"],
        ["checkin_exemptions", "granted_by"], ["checkin_exemptions", "revoked_by"],
        ["export_jobs", "requested_by"], ["archive_restore_jobs", "requested_by"],
        ["legal_holds", "requested_by"], ["legal_holds", "approved_by"], ["legal_holds", "released_by"],
        ["receipt_attachments", "created_by"], ["receipt_ocr_applications", "created_by"], ["other_record_highlight_photos", "created_by"], ["idempotency_keys", "actor_id"],
      ];
      for (const [table, column] of takeovers) {
        await client.query(`UPDATE ${table} SET ${column} = $2 WHERE ${column} = $1`, [id, session.user_id]);
      }
      try {
        // password_reset_tokens 是 RESTRICT 外键：曾申请过改密的账号必须先清理令牌才能删除。
        await client.query("DELETE FROM password_reset_tokens WHERE user_id=$1", [id]);
        await client.query("DELETE FROM auth_sessions WHERE user_id=$1", [id]);
        await client.query("DELETE FROM user_roles WHERE user_id=$1", [id]);
        await client.query("DELETE FROM user_data_scopes WHERE user_id=$1", [id]);
        await client.query("DELETE FROM users WHERE id=$1", [id]);
      } catch (error) {
        if (error.code === "23503") throw businessError("USER_DELETE_NOT_ALLOWED", "该账号已参与业务数据，无法删除，可改为停用", 409);
        throw error;
      }
      await client.query(`INSERT INTO audit_logs (id,actor_id,actor_name,actor_username,action,subject_type,subject_id,data_json) VALUES ($1,$2,$3,$4,'user_deleted','user',$5,$6)`,
        [uuidv7(), session.user_id, session.display_name, session.username_display, id, JSON.stringify({ username: target.username_display })]);
    });
    return { deleted: true };
  }));
  const registrationTransition = (nextStatus, requiresReason = false) => requireConfigured(async (request) => {
    const session = await adminSession(request, "registration:review");
    const body = RegistrationDecisionSchema.parse(request.body);
    const id = SecureUuidSchema.parse(request.params.id);
    if (requiresReason && !body.reason) throw businessError("REASON_REQUIRED", "请填写处理原因", 422);
    const allowedCurrent = nextStatus === "approved_active" || nextStatus === "rejected" ? "pending_approval" : "rejected";
    const action = nextStatus === "approved_active" ? "registration_approved" : nextStatus === "rejected" ? "registration_rejected" : "registration_reopened";
    const changed = await transaction(async (client) => {
      // 仅允许操作该用户「最新」的注册记录，且用户当前状态必须与流转前置一致：
      // 否则对历史 rejected 记录 reopen 会把已启用探员打回 pending_approval（或审批旧记录改写当前账号状态）。
      const target = await client.query("SELECT id,user_id FROM inspector_registrations WHERE id = $1", [id]);
      if (!target.rows[0]) throw businessError("REVISION_CONFLICT", "内容已更新，请刷新后重试", 409);
      const latest = await client.query("SELECT id FROM inspector_registrations WHERE user_id = $1 ORDER BY submitted_at DESC, id DESC LIMIT 1", [target.rows[0].user_id]);
      const user = await client.query("SELECT status FROM users WHERE id = $1 FOR UPDATE", [target.rows[0].user_id]);
      if (latest.rows[0]?.id !== id || user.rows[0]?.status !== allowedCurrent) throw businessError("REVISION_CONFLICT", "内容已更新，请刷新后重试", 409);
      const result = await client.query(`UPDATE inspector_registrations SET status = $1,rejection_reason = $2,reviewed_at = now(),reviewed_by = $3,revision = revision + 1
        WHERE id = $4 AND status = $5 AND revision = $6 RETURNING user_id,revision,status`, [nextStatus, nextStatus === "rejected" ? body.reason : null, session.user_id, id, allowedCurrent, body.revision]);
      if (!result.rows[0]) throw businessError("REVISION_CONFLICT", "内容已更新，请刷新后重试", 409);
      await client.query("UPDATE users SET status = $2, disabled_at = CASE WHEN $2 = 'disabled' THEN now() ELSE NULL END WHERE id = $1", [result.rows[0].user_id, nextStatus]);
      // 审批通过后自动挂 inspector 角色（手动建号已直接挂角色；注册通道在此补齐）
      if (nextStatus === "approved_active") {
        await client.query(`INSERT INTO user_roles (id,user_id,role_id)
          SELECT gen_random_uuid(),$1,id FROM roles WHERE code='inspector' AND NOT EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id=$1 AND ur.revoked_at IS NULL)`, [result.rows[0].user_id]);
      }
      await writeAudit(client, session, action, "registration", id, { registrationId: id, reason: body.reason ?? null });
      return result.rows[0];
    });
    return { registration: changed };
  });
  app.post("/api/admin/inspector-registrations/:id/approve", registrationTransition("approved_active"));
  app.post("/api/admin/inspector-registrations/:id/reject", registrationTransition("rejected", true));
  app.post("/api/admin/inspector-registrations/:id/reopen", registrationTransition("pending_approval"));
  app.post("/api/admin/users/:id/disable", requireConfigured(async (request) => {
    const session = await adminSession(request, "user:disable");
    const body = UserStatusChangeSchema.parse(request.body);
    const id = SecureUuidSchema.parse(request.params.id);
    if (id === session.user_id) throw businessError("SELF_PROTECTED", "不能停用自己的账号", 422);
    const operator = await operatorContext(session);
    const result = await transaction(async (client) => {
      const current = await client.query("SELECT id,status FROM users WHERE id = $1 FOR UPDATE", [id]);
      if (!current.rows[0] || current.rows[0].status !== "approved_active") throw businessError("REVISION_CONFLICT", "内容已更新，请刷新后重试", 409);
      const targetRoles = await activeRoleCodes(client, id);
      // R1/R2'/R3(c)：超管账号只有超管能停用；目标权限不得超出操作者；范围受限管理员不能停用其他管理类账号。
      if (!operator.isSuperAdmin && targetRoles.includes("super_admin")) throw businessError("FORBIDDEN", "无权操作超级管理员账号", 403);
      await assertTargetPermissionsWithinOperator(client, operator, targetRoles);
      if (!operator.fullScope && targetRoles.some(isAdminRole)) throw businessError("FORBIDDEN", "你没有权限管理其他管理员账号", 403);
      if (targetRoles.some(isAdminRole) && (await remainingActiveAdminCount(client, id)) === 0) throw businessError("LAST_ADMIN_PROTECTED", "不能停用最后一名管理员", 422);
      const user = await client.query("UPDATE users SET status = 'disabled',disabled_at = now(),session_version = session_version + 1 WHERE id = $1 RETURNING id", [id]);
      await client.query("UPDATE auth_sessions SET revoked_at = now(),revoke_reason = 'disabled' WHERE user_id = $1 AND revoked_at IS NULL", [id]);
      await client.query("UPDATE inspector_registrations SET status = 'disabled',reviewed_at = now(),reviewed_by = $2,revision = revision + 1 WHERE user_id = $1 AND status = 'approved_active'", [id, session.user_id]);
      await writeAudit(client, session, "user_disabled", "user", user.rows[0].id, { reason: body.reason || null });
      return user.rows[0];
    });
    return { user: result };
  }));
  app.post("/api/admin/users/:id/enable", requireConfigured(async (request) => {
    const session = await adminSession(request, "user:disable");
    UserStatusChangeSchema.parse(request.body);
    const id = SecureUuidSchema.parse(request.params.id);
    const operator = await operatorContext(session);
    const result = await transaction(async (client) => {
      const current = await client.query("SELECT id,status FROM users WHERE id = $1 FOR UPDATE", [id]);
      if (!current.rows[0] || current.rows[0].status !== "disabled") throw businessError("REVISION_CONFLICT", "内容已更新，请刷新后重试", 409);
      const targetRoles = await activeRoleCodes(client, id);
      // R1/R2'/R3(c)：与 disable 同一套保护，避免先由超管停用再被普通 admin 启用。
      if (!operator.isSuperAdmin && targetRoles.includes("super_admin")) throw businessError("FORBIDDEN", "无权操作超级管理员账号", 403);
      await assertTargetPermissionsWithinOperator(client, operator, targetRoles);
      if (!operator.fullScope && targetRoles.some(isAdminRole)) throw businessError("FORBIDDEN", "你没有权限管理其他管理员账号", 403);
      const user = await client.query("UPDATE users SET status = 'approved_active',disabled_at = NULL WHERE id = $1 RETURNING id", [id]);
      await client.query("UPDATE inspector_registrations SET status = 'approved_active',reviewed_at = now(),reviewed_by = $2,revision = revision + 1 WHERE user_id = $1 AND status = 'disabled'", [id, session.user_id]);
      await writeAudit(client, session, "user_enabled", "user", user.rows[0].id);
      return user.rows[0];
    });
    return { user: result };
  }));
  app.post("/api/auth/password-resets/verify", selfService(async (request) => {
    const body = PhoneCodeVerifyRequestSchema.parse(request.body);
    await consumeIpLimit(request, "auth:password-reset-verify:ip");
    return transactionWithChallenge(async (client) => {
      const challenge = await verifyChallenge(client, { purpose: "password_reset", challengeId: body.phoneChallengeId, rawCode: body.smsCode });
      const userResult = await client.query("SELECT id FROM users WHERE phone_lookup_hmac = $1", [challenge.phone_lookup_hmac]);
      if (!userResult.rows[0]) throw businessError("RESET_UNAVAILABLE", "无法完成密码重置，请重新开始", 422);
      const resetToken = opaqueToken();
      await client.query("UPDATE password_reset_tokens SET consumed_at = now() WHERE user_id = $1 AND consumed_at IS NULL", [userResult.rows[0].id]);
      await client.query("INSERT INTO password_reset_tokens (id,user_id,token_hmac,expires_at) VALUES ($1,$2,$3,$4)", [uuidv7(), userResult.rows[0].id, tokenHash(resetToken), addMinutes(10)]);
      return { resetToken };
    });
  }));
  app.post("/api/auth/password-resets/complete", selfService(async (request, reply) => {
    const body = PasswordResetCompleteRequestSchema.parse(request.body);
    await consumeIpLimit(request, "auth:password-reset-complete:ip");
    await transaction(async (client) => {
      const result = await client.query("SELECT * FROM password_reset_tokens WHERE token_hmac = $1 FOR UPDATE", [tokenHash(body.resetToken)]);
      const token = result.rows[0];
      if (!token || token.consumed_at || new Date(token.expires_at) <= now()) throw businessError("RESET_TOKEN_INVALID", "重置链接已失效，请重新开始", 409);
      // 先核验 token 再哈希：无效 token 不占 Argon2id 信号量；哈希失败回滚，token 不被消费。
      const passwordHash = await passwordService.hash(body.password);
      await client.query("UPDATE password_reset_tokens SET consumed_at = now() WHERE id = $1", [token.id]);
      const updated = await client.query("UPDATE users SET password_hash = $2,password_changed_at = now(),password_version = password_version + 1,session_version = session_version + 1 WHERE id = $1 RETURNING display_name,username_display", [token.user_id, passwordHash]);
      await client.query("UPDATE auth_sessions SET revoked_at = now(),revoke_reason = 'password_reset' WHERE user_id = $1 AND revoked_at IS NULL", [token.user_id]);
      // 审计快照：事务内读取用户展示字段一并传入（账号后续改名/删除不影响历史审计可读）。
      const snapshot = updated.rows[0] || {};
      await writeAudit(client, { id: token.user_id, display_name: snapshot.display_name ?? null, username_display: snapshot.username_display ?? null }, "password_reset_completed", "user", token.user_id);
    });
    return reply.code(204).send();
  }));
  app.decorate("jundeAuth", Object.freeze({ configured, transaction, businessError, sessionFor, adminReadSession, adminSession }));
}
