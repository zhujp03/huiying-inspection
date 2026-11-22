// E 组：本地旧草稿全零 ID 修复（A1 342d05a legacy-ids.js）对齐验收。
// 运行：node tests/e2e/parity/legacy.mjs 2>&1 | tee "<REPORT_DIR>/legacy-<时间戳>.out"
// 留证目录：环境变量 PARITY_REPORT_DIR 可覆盖，默认 /Users/michaelzhu/Documents/agent-reports/miniapp-legacy-zero-ids。
//
// 场景（全部跑在 pages/dishes/index 上，各自 fresh attempt，互不影响；任一 FAIL 退出码 1）：
//   L1 线上真实条件：attempt A 先经真实 API 存一条 id=ZERO 的闪光点（前置事实：服务端
//      SecureUuidSchema=z.uuid() 接受全零 v4 形态；若实测 400/422 拒收即 PREFLIGHT-STOP 停止全部场景）；
//      attempt B 预置两条 ZERO 闪光点的旧草稿（revision 与服务端一致），进菜品页保存。
//      通过：保存成功无 404；库里 B 有 2 条闪光点、id 互不相同且非 ZERO、文字正确；A 的 ZERO 原样不变。
//   L2 旧待传小票：attempt C 预置 pendingReceipts 两个 ZERO、无 attachmentId 待传项，localPath 指向
//      fixture 图片两个尾字节变体（同 receipts.mjs R7 做法）。进页面后逐项触发现有 retryUpload 入口。
//      通过：两项 clientFileId 互不相同且非 ZERO；库里 C 下 2 行 ready、sha256 与两图字节一一对应。
//   L3 不误伤：attempt D 草稿 = 服务端已有正常 id 闪光点（先经 API 存好）+ 带 attachmentId 待传小票
//      （先经 API 真实 init）+ 一条正常 id 菜品（必要：load() 的 `if (!useLocal) saveLocalDraft(...)`
//      分支会无条件刷新 savedAt，唯有 useLocal=true 才能让「savedAt 不变」成为「草稿未被改写」的信号）。
//      进入页面。通过：页面 id 与预置值完全一致；本地草稿未被改写（savedAt 不变）；无写请求命中。
// 边界：只连回环；不改小程序项目本身（fixture 临时副本 + 副本内 runtime-config 回环化）；
// 不新增 npm 依赖；日志与留档不包含 token/密码/连接串。
// 服务端返回的 ID 一律不改；断言只读库（junde_realapi，经 env.pool）。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { inspect } from "node:util";
import { fileURLToPath } from "node:url";
import { setupParityEnv, SESSION_STORAGE_KEY, PARITY_PUBLIC_CONFIG } from "./env.mjs";
import { LEGACY_ZERO_UUID as ZERO } from "../../../apps/miniapp/miniprogram/utils/legacy-ids.js";

const projectRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const REPORT_DIR = process.env.PARITY_REPORT_DIR || "/Users/michaelzhu/Documents/agent-reports/miniapp-legacy-zero-ids";
const WECHAT_CLI_PATH = "/Applications/wechatwebdevtools.app/Contents/MacOS/cli";
const PNG_FIXTURE_PATH = join(projectRoot, "tests", "fixtures", "ocr-sample-receipt.png");
// legacy-ids.js 修复后 pending 置 failed 的文案（与页面既有失败文案逐字一致，不新增文案）。
const RECEIPT_FAIL_TEXT = "暂时无法上传小票，请重试";
const HIGHLIGHT_TEXTS = ["旧闪光点一", "旧闪光点二"];
const A_PLACEHOLDER_TEXT = "A占位闪光点";
const D_SERVER_HIGHLIGHT_TEXT = "D服务端闪光点";

const requireFromRoot = createRequire(join(projectRoot, "package.json"));
requireFromRoot("./tests/e2e/automator-compat.cjs");
const automator = requireFromRoot("miniprogram-automator");
const { prepareMiniappProjectForFixture, stopDevTools } = requireFromRoot("./tests/e2e/prepare-miniapp-fixture.cjs");

// 两份内容不同（sha256 互异，避开 receipt_attachments_active_sha_uq）的真实 PNG 变体：
// fixture 原字节各追加 1 个不同尾字节（同 receipts.mjs R7：解码器忽略 IEND 后尾数据，
// 服务端魔数闸只认 PNG signature；字节互异 → sha256 互异 → 行 ↔ 图片构成可断言双射）。
const receiptImageA = readFileSync(PNG_FIXTURE_PATH);
const receiptVariants = [0x01, 0x02].map((tail) => Buffer.concat([receiptImageA, Buffer.from([tail])]));
const sha256Hex = (bytes) => createHash("sha256").update(bytes).digest("hex");

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const withTimeout = (promise, ms, label) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timeout after ${ms}ms`)), ms)),
]);
const json = async (url, options = {}) => {
  const response = await fetch(url, options);
  const body = await response.json().catch(() => null);
  return { status: response.status, body };
};

// ---- 自动化会话：照抄 receipts.mjs（env.mjs runSmoke 同款）launch→attach→退避重连 workaround ----
// IDE Stable 2.01.2510290 冷启动时自动化引擎 App.* 不应答，必须对已运行 IDE 再次
// `cli auto`（附加模式），且 attach 会重启 9420（先拒连后可用），connect 需退避重试。
const attachAutomationSession = (projectPath, cliPath) => {
  const result = spawnSync(cliPath, ["auto", "--project", projectPath, "--auto-port", "9420", "--trust-project"], { encoding: "utf8", timeout: 90000 });
  const tail = `${result.stdout || ""}${result.stderr || ""}`.split("\n").filter(Boolean).slice(-2).join(" | ");
  console.error(`[legacy] cli auto attach: ${tail}`);
};

async function launchAutomation(projectPath) {
  let miniProgram = null;
  for (let attempt = 1; attempt <= 3 && !miniProgram; attempt += 1) {
    await stopDevTools();
    console.error(`[legacy] devtools launch attempt ${attempt}...`);
    try {
      const launchedSession = await withTimeout(automator.launch({ cliPath: WECHAT_CLI_PATH, projectPath, trustProject: true, timeout: 300000 }), 340000, "launch");
      console.error("[legacy] launch returned, attaching fresh automation session...");
      attachAutomationSession(projectPath, WECHAT_CLI_PATH);
      try { launchedSession?.disconnect?.(); } catch { /* 已断开 */ }
      for (let connectTry = 1; connectTry <= 12 && !miniProgram; connectTry += 1) {
        try {
          const session = await withTimeout(automator.connect({ wsEndpoint: "ws://127.0.0.1:9420" }), 15000, "connect");
          await withTimeout(session.systemInfo(), 20000, "engine probe");
          miniProgram = session;
        } catch {
          try { miniProgram?.disconnect?.(); } catch { /* 未建立 */ }
          miniProgram = null;
          await sleep(2000);
        }
      }
    } catch (error) {
      console.error(`[legacy] launch attempt ${attempt} failed: ${String(error.message).slice(0, 200)}`);
      try { miniProgram?.disconnect?.(); } catch { /* 未建立 */ }
      miniProgram = null;
      if (attempt < 3) await sleep(10000);
    }
    if (miniProgram) console.error("[legacy] automation engine responds (Tool+App layers)");
  }
  assert.ok(miniProgram, "unable to launch WeChat DevTools for legacy parity scenarios");
  return miniProgram;
}

// ---- 页面观察与操作（方法名以 apps/miniapp/miniprogram/pages/dishes/index.js 为准） ----
async function pageSnapshot(miniProgram) {
  return miniProgram.evaluate(() => {
    const page = getCurrentPages().slice(-1)[0];
    const data = page?.data || {};
    return {
      route: page?.route || "",
      loading: data.loading,
      error: data.error || "",
      validationMessage: data.validationMessage || "",
      highlights: (data.highlights || []).map((entry) => ({ id: entry.id, text: entry.text || "", persisted: Boolean(entry.persisted), photos: (entry.photos || []).length, pendingCount: (entry.pending || []).length })),
      pendingReceipts: (data.pendingReceipts || []).map((item) => ({ clientFileId: item.clientFileId, status: item.status, attachmentId: item.attachmentId || null, message: item.message || "" })),
      dishes: (data.dishes || []).map((dish) => ({ id: dish.id })),
      receipts: (data.receipts || []).map((item) => ({ id: item.id, status: item.status })),
      readyCount: data.readyCount,
    };
  });
}

async function waitForPage(miniProgram, predicate, label, timeout = 30000) {
  const started = Date.now();
  // 导航/拆页栈窗口期 evaluate 可能瞬态拒绝（run1 教训：L2 "Uncaught [object Object]"，代理 0 命中、
  // 白屏——reLaunch 中断形态）；按 receipts.mjs R6 同款视为一次采样落空，不中断轮询。
  let snapshot = (await pageSnapshot(miniProgram).catch(() => null)) || { route: "", note: "snapshot unavailable" };
  while (!predicate(snapshot) && Date.now() - started < timeout) {
    await sleep(200);
    snapshot = (await pageSnapshot(miniProgram).catch(() => null)) || snapshot;
  }
  assert.ok(predicate(snapshot), `${label}（最后快照：${JSON.stringify(snapshot).slice(0, 300)}）`);
  return snapshot;
}

const currentRoute = (miniProgram) => miniProgram.evaluate(() => getCurrentPages().slice(-1)[0]?.route || "");

async function waitForRoute(miniProgram, route, label, timeout = 20000) {
  const started = Date.now();
  let now = await currentRoute(miniProgram);
  while (now !== route && Date.now() - started < timeout) {
    await sleep(300);
    now = await currentRoute(miniProgram);
  }
  assert.equal(now, route, `${label}（当前 route=${now}）`);
}

async function openDishesPage(miniProgram, assignment) {
  const route = `/pages/dishes/index?assignmentId=${assignment.assignmentId}&attemptId=${assignment.attemptId}&questionnaireVersionId=${assignment.questionnaireVersionId}&revision=${assignment.revision}`;
  // run1 教训（L2）：reLaunch 在拆页栈窗口期可能整段中断（代理 0 命中、白屏、evaluate 瞬态拒绝）。
  // 拒绝时先留真错误对象再重试一次；轮询期瞬态拒绝按采样落空处理。
  try {
    await withTimeout(miniProgram.reLaunch(route), 30000, "reLaunch");
  } catch (firstError) {
    console.error(`[legacy] reLaunch 首次拒绝，留真后重试：${inspect(firstError, { depth: 6 })}`.slice(0, 400));
    await sleep(2000);
    await withTimeout(miniProgram.reLaunch(route), 30000, "reLaunch(retry)");
  }
  const started = Date.now();
  let snapshot = (await pageSnapshot(miniProgram).catch(() => null)) || { route: "", note: "snapshot unavailable" };
  while ((snapshot.route !== "pages/dishes/index" || snapshot.loading !== false) && Date.now() - started < 30000) {
    await sleep(300);
    snapshot = (await pageSnapshot(miniProgram).catch(() => null)) || snapshot;
  }
  assert.equal(snapshot.route, "pages/dishes/index", `未进入菜品页：${snapshot.route}`);
  assert.equal(snapshot.loading, false, `菜品页 loading 未结束：${JSON.stringify(snapshot).slice(0, 300)}`);
  assert.equal(snapshot.error, "", `菜品页加载报错：${snapshot.error}`);
  return snapshot;
}

// 合成事件直调页面方法（与 receipts.mjs 同款，稳定优先于点按钮）：retryUpload 等读 event 的方法。
async function callPageMethod(miniProgram, method, datasetId) {
  return miniProgram.evaluate(({ methodName, id }) => {
    const page = getCurrentPages().slice(-1)[0];
    return page[methodName]({ currentTarget: { dataset: { id } } });
  }, { methodName: method, id: datasetId });
}

// 直调带普通参数的页面方法（saveAndNavigate(destination) 等，非事件形态）。
async function callPageFn(miniProgram, method, ...callArgs) {
  return miniProgram.evaluate(({ name, args }) => {
    const page = getCurrentPages().slice(-1)[0];
    return page[name](...args);
  }, { name: method, args: callArgs });
}

async function injectPublicConfig(miniProgram, config) {
  await miniProgram.evaluate((value) => { getApp().globalData.publicConfig = value; }, config);
}

// 选图 mock 无关本任务；但旧草稿 localPath 必须指向真实文件：把 PNG 字节写进 wx.env.USER_DATA_PATH
// （receipts.mjs prepareLocalImage 同款）。
async function prepareLocalImage(miniProgram, fileName, bytes) {
  const savedPath = await miniProgram.evaluate(({ name, base64 }) => {
    const path = `${wx.env.USER_DATA_PATH}/${name}`;
    wx.getFileSystemManager().writeFileSync(path, base64, "base64");
    return path;
  }, { name: fileName, base64: bytes.toString("base64") });
  assert.ok(typeof savedPath === "string" && savedPath.length > 0, "写入 USER_DATA_PATH 失败");
  return { path: savedPath, bytes };
}

// ---- 本地草稿预置（键格式照抄 apps/miniapp/miniprogram/store/survey.js identity()，只读参考） ----
const draftKey = (scene, attemptId) => {
  const userId = scene.inspector.session.user.id;
  assert.ok(userId && attemptId, "session 缺 user.id 或缺 attemptId，无法构造草稿键");
  return `junde:survey:${encodeURIComponent(userId)}:${encodeURIComponent(scene.assignment.assignmentId)}:${encodeURIComponent(attemptId)}:${encodeURIComponent(scene.assignment.questionnaireVersionId)}`;
};

async function presetDraft(miniProgram, scene, attemptId, value) {
  await withTimeout(miniProgram.callWxMethod("setStorageSync", draftKey(scene, attemptId), value), 30000, "presetDraft setStorageSync");
}

// 草稿键里的 revision 必须与服务端当前值一致，否则 getDraft 的 revision 钉定会忽略草稿——
// 每次预置前都实时 GET 一次（answerAllQuestions 每答一题 revision 都会前进）。
async function fetchCurrentRevision(scene, attemptId) {
  const draft = await json(`${scene.apiBase}/api/questionnaires/secret/drafts/${attemptId}`, { headers: inspectorHeaders(scene) });
  assert.equal(draft.status, 200, `读取草稿失败：${draft.status} ${JSON.stringify(draft.body).slice(0, 160)}`);
  const revision = Number(draft.body?.attempt?.revision);
  assert.ok(Number.isInteger(revision), `草稿 revision 缺失：${JSON.stringify(draft.body).slice(0, 160)}`);
  return revision;
}

// 只取断言所需字段（避免整份草稿写进留档撑爆体积）。
async function readDraftView(miniProgram, key) {
  return miniProgram.evaluate((storageKey) => {
    const value = wx.getStorageSync(storageKey);
    if (!value || typeof value !== "object") return null;
    return {
      savedAt: value.savedAt ?? null,
      synced: value.synced ?? null,
      revision: value.revision ?? null,
      highlights: Array.isArray(value.highlights) ? value.highlights.map((entry) => ({ id: entry.id, text: entry.text || "", persisted: Boolean(entry.persisted) })) : null,
      pendingReceipts: Array.isArray(value.receiptRecovery?.pendingReceipts) ? value.receiptRecovery.pendingReceipts.map((item) => ({ clientFileId: item.clientFileId, attachmentId: item.attachmentId || null, status: item.status })) : null,
    };
  }, key);
}

// ---- 服务端事实 ----
const inspectorHeaders = (scene) => ({ authorization: `Bearer ${scene.inspector.session.accessToken}`, "content-type": "application/json" });

// fresh attempt 的问卷是空答，菜品页 load() 会因 firstIncompleteQuestion 跳回问卷页；
// 场景前用真实 HTTP（探员会话）把全部题目答成 scored，与小程序保存链路同构（receipts.mjs 同款）。
async function answerAllQuestions(scene) {
  const headers = inspectorHeaders(scene);
  const attemptId = scene.assignment.attemptId;
  const draft = await json(`${scene.apiBase}/api/questionnaires/secret/drafts/${attemptId}`, { headers });
  assert.equal(draft.status, 200, `预答问卷读取草稿失败：${draft.status}`);
  let revision = Number(draft.body?.attempt?.revision);
  assert.ok(Number.isInteger(revision), "草稿 revision 缺失，无法预答");
  for (const question of draft.body?.questions || []) {
    const saved = await json(`${scene.apiBase}/api/questionnaires/secret/drafts/${attemptId}/answers/${question.id}`, {
      method: "PUT", headers, body: JSON.stringify({ answer: "scored", revision }),
    });
    assert.equal(saved.status, 200, `预答第 ${question.number} 题失败：${JSON.stringify(saved.body)}`);
    revision = Number(saved.body.revision);
  }
}

async function attemptReceiptRows(pool, attemptId) {
  const result = await pool.query(
    "SELECT client_file_id, status, sha256, deleted_at, display_order FROM receipt_attachments WHERE attempt_id=$1 ORDER BY created_at",
    [attemptId],
  );
  return result.rows.map((row) => ({
    clientFileId: row.client_file_id,
    status: row.status,
    sha256: row.sha256,
    deleted: row.deleted_at !== null,
    displayOrder: Number(row.display_order),
  }));
}

async function attemptHighlightRows(pool, attemptId) {
  const result = await pool.query(
    "SELECT id, text, sort_order FROM other_record_highlights WHERE attempt_id=$1 ORDER BY sort_order, id",
    [attemptId],
  );
  return result.rows.map((row) => ({ id: row.id, text: row.text, sortOrder: Number(row.sort_order) }));
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function assertFreshUuid(id, label) {
  assert.match(String(id), UUID_RE, `${label} 应为 UUID 形态，实际 ${id}`);
  assert.ok(!/^0+$/.test(String(id).replace(/-/g, "")), `${label} 不得为全零，实际 ${id}`);
  assert.notEqual(id, ZERO, `${label} 不得仍为全零 UUID`);
}

// ---- 场景结束留证：截图 <编号>.png + JSON 证据（receipts.mjs 同款，截图不可用降级 JSON 快照） ----
async function captureEvidence(miniProgram, id, evidence) {
  try {
    await withTimeout(miniProgram.screenshot({ path: join(REPORT_DIR, `${id}.png`) }), 20000, `screenshot ${id}`);
    evidence.artifact = `${id}.png + ${id}.json`;
  } catch (error) {
    evidence.artifact = `${id}.json（截图 API 不可用，已降级为页面 data 快照：${String(error.message).slice(0, 120)}）`;
  }
  await writeFile(join(REPORT_DIR, `${id}.json`), JSON.stringify(evidence, null, 2));
}

const proxySnapshot = (scene) => scene.proxy.hits(null).records.map((item) => ({ id: item.id, method: item.method, path: item.path, fault: item.fault, status: item.status, at: item.at }));
const markPhase = (scene, evidence, phase) => {
  evidence.proxyByPhase = evidence.proxyByPhase || {};
  evidence.proxyByPhase[phase] = proxySnapshot(scene);
  console.error(`[${evidence.id}] proxy records at ${phase}: ${evidence.proxyByPhase[phase].length}`);
};

// ---- L1：线上真实条件——ZERO 已被别的 attempt（A）占用，B 旧草稿两条 ZERO 闪光点换新后保存。 ----
async function scenarioL1(miniProgram, sceneA, evidence) {
  // 1) 前置事实：attempt A 经真实 API 存 id=ZERO 闪光点。400/422 = SecureUuidSchema 拒收 → 按任务书停止全部场景。
  const a = sceneA.assignment;
  const revA = await fetchCurrentRevision(sceneA, a.attemptId);
  const putA = await json(`${sceneA.apiBase}/api/questionnaires/secret/drafts/${a.attemptId}/other-records`, {
    method: "PUT", headers: inspectorHeaders(sceneA),
    body: JSON.stringify({ highlights: [{ id: ZERO, text: A_PLACEHOLDER_TEXT }], revision: revA }),
  });
  console.error(`[L1] preflight: PUT other-records with id=ZERO -> HTTP ${putA.status}`);
  if (putA.status === 400 || putA.status === 422) {
    throw new Error(`PREFLIGHT-STOP: 服务端拒收 id=ZERO 闪光点（HTTP ${putA.status}：${JSON.stringify(putA.body).slice(0, 200)}）——SecureUuidSchema 不接受全零 UUID，L1 前提不成立，按要求停止全部场景`);
  }
  assert.equal(putA.status, 200, `attempt A 预置 ZERO 闪光点失败：HTTP ${putA.status} ${JSON.stringify(putA.body).slice(0, 200)}`);
  const draftA = await json(`${sceneA.apiBase}/api/questionnaires/secret/drafts/${a.attemptId}`, { headers: inspectorHeaders(sceneA) });
  assert.equal(draftA.body?.otherRecords?.highlights?.[0]?.id, ZERO, "A 草稿未返回 ZERO 闪光点（预置未生效）");
  const aRowsBefore = await attemptHighlightRows(sceneA.pool, a.attemptId);
  assert.deepEqual(aRowsBefore.map((row) => row.id), [ZERO], `A 库行应为 1 条 ZERO：${JSON.stringify(aRowsBefore)}`);
  evidence.preflight = { putStatus: putA.status, draftHighlightId: draftA.body?.otherRecords?.highlights?.[0]?.id, aRows: aRowsBefore };

  // 2) attempt B：预置两条 ZERO 闪光点旧草稿（revision 与服务端一致），进菜品页。
  const sceneB = await setupParityEnv({ fresh: true });
  const b = sceneB.assignment;
  await answerAllQuestions(sceneB);
  await injectPublicConfig(miniProgram, PARITY_PUBLIC_CONFIG);
  const revB = await fetchCurrentRevision(sceneB, b.attemptId);
  await presetDraft(miniProgram, sceneB, b.attemptId, {
    answers: {}, dishes: [], highlight: "", suggestion: "",
    highlights: [
      { id: ZERO, text: HIGHLIGHT_TEXTS[0], persisted: true, photos: [], pending: [] },
      { id: ZERO, text: HIGHLIGHT_TEXTS[1], persisted: false, photos: [], pending: [] },
    ],
    receiptRecovery: { pendingReceipts: [], jobId: null, applyKey: null, appliedJobId: null },
    revision: revB, synced: false, savedAt: new Date().toISOString(),
  });
  markPhase(sceneB, evidence, "draft-preset");
  await openDishesPage(miniProgram, b);
  markPhase(sceneB, evidence, "page-opened");

  // 3) 修复后页面侧：2 条闪光点、id 互不相同且非 ZERO、文字保留、persisted=false。
  const restored = await waitForPage(miniProgram, (s) => s.highlights.length === 2, "L1 修复后页面应有 2 条闪光点");
  const pageIds = restored.highlights.map((entry) => entry.id);
  assert.equal(new Set(pageIds).size, 2, `两条闪光点 id 必须互不相同，实际 ${JSON.stringify(pageIds)}`);
  for (const id of pageIds) assertFreshUuid(id, "L1 闪光点新 id");
  assert.deepEqual(restored.highlights.map((entry) => entry.text), HIGHLIGHT_TEXTS, "闪光点文字与旧草稿不一致");
  assert.ok(restored.highlights.every((entry) => entry.persisted === false), "换新 id 的闪光点必须 persisted=false");
  assert.ok(restored.highlights.every((entry) => entry.photos === 0 && entry.pendingCount === 0), "换新 id 的闪光点 photos/pending 必须清空重置");
  evidence.restored = { pageIds, texts: restored.highlights.map((entry) => entry.text) };

  // 4) 落盘：persistLocal 已把新 id 写回本地草稿（下次 load 幂等不再换新）。
  const stored = await readDraftView(miniProgram, draftKey(sceneB, b.attemptId));
  assert.ok(stored, "本地草稿缺失");
  assert.deepEqual((stored.highlights || []).map((entry) => entry.id), pageIds, "persistLocal 未把修复后的新 id 落盘");
  markPhase(sceneB, evidence, "page-restored");

  // 5) 保存（直调 saveAndNavigate，与用户「下一项」保存动作同链路）；断言窗口先 reset 代理。
  sceneB.proxy.reset();
  await callPageFn(miniProgram, "saveAndNavigate", "other");
  const puts = sceneB.proxy.hits({ method: "PUT", path: /\/api\/questionnaires\/secret\/drafts\/[^/]+\/other-records$/ });
  assert.equal(puts.count, 1, `保存应恰好 1 次 PUT other-records，实际 ${puts.count}`);
  assert.equal(puts.records[0].fault, null, "保存请求不应命中注入故障");
  assert.equal(puts.records[0].status, 200, `保存必须成功无 404（实测 HTTP ${puts.records[0].status}）——若为 404 即 ZERO 换新失效`);
  await waitForRoute(miniProgram, "pages/other/index", "L1 保存后未跳转（保存失败形态）");

  // 6) 服务端事实：B 恰 2 条、互异、非 ZERO、文字正确；A 的 ZERO 原样不变。
  const bRows = await attemptHighlightRows(sceneB.pool, b.attemptId);
  assert.equal(bRows.length, 2, `库中 attempt B 应有 2 条闪光点，实际 ${bRows.length}`);
  assert.equal(new Set(bRows.map((row) => row.id)).size, 2, `库中 B 两条闪光点 id 撞车：${JSON.stringify(bRows.map((row) => row.id))}`);
  assert.ok(bRows.every((row) => row.id !== ZERO), "库中 attempt B 存在 ZERO 闪光点");
  assert.deepEqual(bRows.map((row) => row.text).sort(), [...HIGHLIGHT_TEXTS].sort(), "库中闪光点文字与旧草稿不一致");
  assert.deepEqual([...bRows.map((row) => row.id)].sort(), [...pageIds].sort(), "库中闪光点 id 集合与页面侧修复后的 id 不一致");
  const aRowsAfter = await attemptHighlightRows(sceneB.pool, a.attemptId);
  assert.deepEqual(aRowsAfter, aRowsBefore, `attempt A 的 ZERO 闪光点被改动：${JSON.stringify({ before: aRowsBefore, after: aRowsAfter })}`);
  Object.assign(evidence, {
    a: { attemptId: a.attemptId, rows: aRowsAfter },
    b: { attemptId: b.attemptId, pageIds, rows: bRows },
    savePut: puts.records,
  });
}

// ---- L2：旧待传小票——两个 ZERO 无 attachmentId 待传项，修复换新后逐项 retryUpload。 ----
async function scenarioL2(miniProgram, scene, evidence) {
  const a = scene.assignment;
  await answerAllQuestions(scene);
  await injectPublicConfig(miniProgram, PARITY_PUBLIC_CONFIG);
  const expectedShas = receiptVariants.map((bytes) => sha256Hex(bytes));
  const files = [];
  for (const [index, bytes] of receiptVariants.entries()) {
    files.push(await prepareLocalImage(miniProgram, `legacy-receipt-c${index + 1}.png`, bytes));
  }
  const rev = await fetchCurrentRevision(scene, a.attemptId);
  await presetDraft(miniProgram, scene, a.attemptId, {
    answers: {}, dishes: [], highlight: "", suggestion: "", highlights: [],
    receiptRecovery: {
      pendingReceipts: files.map((file, index) => ({
        clientFileId: ZERO,
        localPath: file.path,
        sizeBytes: receiptVariants[index].length,
        mimeType: "image/png",
        fileName: `legacy-receipt-c${index + 1}.png`,
        status: "failed", progressPercent: 0, message: RECEIPT_FAIL_TEXT,
      })),
      jobId: null, applyKey: null, appliedJobId: null,
    },
    revision: rev, synced: false, savedAt: new Date().toISOString(),
  });
  markPhase(scene, evidence, "draft-preset");
  await openDishesPage(miniProgram, a);
  markPhase(scene, evidence, "page-opened");

  // 修复后页面侧：2 个待传项、clientFileId 互异且非 ZERO、无 attachmentId、置 failed。
  const restored = await waitForPage(miniProgram, (s) => s.pendingReceipts.length === 2, "L2 修复后页面应有 2 个待传小票");
  const pageIds = restored.pendingReceipts.map((item) => item.clientFileId);
  assert.equal(new Set(pageIds).size, 2, `两个待传项 clientFileId 必须互不相同，实际 ${JSON.stringify(pageIds)}`);
  for (const id of pageIds) assertFreshUuid(id, "L2 待传项新 clientFileId");
  assert.ok(restored.pendingReceipts.every((item) => !item.attachmentId && item.status === "failed" && item.message === RECEIPT_FAIL_TEXT),
    `换新待传项必须无 attachmentId 且置 failed（文案 ${RECEIPT_FAIL_TEXT}）：${JSON.stringify(restored.pendingReceipts)}`);
  evidence.restored = { pageIds };
  markPhase(scene, evidence, "page-restored");

  // 触发页面现有重试入口 retryUpload（uploadPending 有 receiptBusy 互斥，逐项串行）。
  for (const [index, id] of pageIds.entries()) {
    await callPageMethod(miniProgram, "retryUpload", id);
    await waitForPage(miniProgram,
      (s) => s.pendingReceipts.length === 1 - index && s.receipts.length === index + 1 && s.receipts.every((item) => item.status === "ready"),
      `L2 第 ${index + 1} 项重试上传后未 ready`);
  }

  // 服务端事实：C 恰 2 行 ready、clientFileId 互异非 ZERO、sha256 与两图字节一一对应。
  const rows = await attemptReceiptRows(scene.pool, a.attemptId);
  assert.equal(rows.length, 2, `库中 attempt C 应有 2 行附件，实际 ${rows.length}`);
  assert.ok(rows.every((row) => row.status === "ready" && !row.deleted), `库中存在非 ready 行：${JSON.stringify(rows)}`);
  assert.equal(new Set(rows.map((row) => row.clientFileId)).size, 2, "库中 client_file_id 撞车");
  assert.ok(rows.every((row) => row.clientFileId !== ZERO), "库中存在 ZERO client_file_id");
  assert.deepEqual(new Set(rows.map((row) => row.clientFileId)), new Set(pageIds), "库 client_file_id 集合与页面修复后 id 不一致");
  for (const [index, id] of pageIds.entries()) {
    const row = rows.find((item) => item.clientFileId === id);
    assert.ok(row, `库中缺少 clientFileId=${id} 的行`);
    assert.equal(row.sha256, expectedShas[index], `第 ${index + 1} 项 sha256 与图片字节摘要不一致`);
  }
  Object.assign(evidence, { pageIds, expectedShas, rows });
}

// ---- L3：不误伤——服务端已有正常 id 闪光点 + 带 attachmentId 待传项，进页面原样保留、草稿不被改写。 ----
async function scenarioL3(miniProgram, scene, evidence) {
  const a = scene.assignment;
  await answerAllQuestions(scene);
  await injectPublicConfig(miniProgram, PARITY_PUBLIC_CONFIG);
  // 1) 服务端已有正常 id 闪光点（真实 API 存好，再预置草稿引用）。
  let rev = await fetchCurrentRevision(scene, a.attemptId);
  const hlId = randomUUID();
  const hlPut = await json(`${scene.apiBase}/api/questionnaires/secret/drafts/${a.attemptId}/other-records`, {
    method: "PUT", headers: inspectorHeaders(scene),
    body: JSON.stringify({ highlights: [{ id: hlId, text: D_SERVER_HIGHLIGHT_TEXT }], revision: rev }),
  });
  assert.equal(hlPut.status, 200, `attempt D 预置服务端闪光点失败：HTTP ${hlPut.status} ${JSON.stringify(hlPut.body).slice(0, 200)}`);
  // 2) 带 attachmentId 的待传小票：先经 API 真实 init（文件字节对应的 localPath 稍后写进 USER_DATA_PATH）。
  const imgBytes = receiptImageA;
  const cfId = randomUUID();
  const file = await prepareLocalImage(miniProgram, "legacy-receipt-d1.png", imgBytes);
  rev = await fetchCurrentRevision(scene, a.attemptId);
  const init = await json(`${scene.apiBase}/api/questionnaires/secret/drafts/${a.attemptId}/receipt-attachments/uploads`, {
    method: "POST", headers: inspectorHeaders(scene),
    body: JSON.stringify({ fileMeta: { clientFileId: cfId, fileName: "legacy-receipt-d1.png", mimeType: "image/png", sizeBytes: imgBytes.length, sha256: sha256Hex(imgBytes) }, revision: rev }),
  });
  assert.equal(init.status, 201, `attempt D 小票 init 失败：HTTP ${init.status} ${JSON.stringify(init.body).slice(0, 200)}`);
  const attachmentId = init.body?.attachment?.id;
  assert.ok(attachmentId, "init 未返回 attachment.id");
  // 3) 预置草稿：synced:false + 一条正常 id 菜品（必要：跳过 load() 的 saveLocalDraft 分支，使
  //    savedAt 不变成为「草稿未被改写」的有效信号）+ 服务端已有闪光点 + 带 attachmentId 待传项。
  const dishId = randomUUID();
  const revFinal = await fetchCurrentRevision(scene, a.attemptId);
  const savedAt = new Date().toISOString();
  await presetDraft(miniProgram, scene, a.attemptId, {
    answers: {}, highlight: "", suggestion: "",
    dishes: [{
      id: dishId, requirementId: null, sortOrder: 1, plannedName: "", actualName: "", quantity: 1,
      unitPriceCents: null, lineTotalCents: null, fulfillmentStatus: "extra", substitutionReason: "",
      unavailableReason: "", evaluation: "", fullySatisfied: false, required: false, allowSubstitution: false,
      source: "manual", manuallyModified: false, priceDerived: false, reviewFields: [],
    }],
    highlights: [{ id: hlId, text: D_SERVER_HIGHLIGHT_TEXT, persisted: true, photos: [], pending: [] }],
    receiptRecovery: {
      pendingReceipts: [{
        clientFileId: cfId, attachmentId,
        localPath: file.path, sizeBytes: imgBytes.length, mimeType: "image/png", fileName: "legacy-receipt-d1.png",
        status: "failed", progressPercent: 0, message: RECEIPT_FAIL_TEXT,
      }],
      jobId: null, applyKey: null, appliedJobId: null,
    },
    revision: revFinal, synced: false, savedAt,
  });
  evidence.preset = { hlId, cfId, attachmentId, dishId, savedAt, revision: revFinal };
  markPhase(scene, evidence, "draft-preset");

  // 4) 断言窗口：reset 后进页面，页面加载不得产生任何写请求（PUT other-records / 小票 init/complete/delete）。
  scene.proxy.reset();
  await openDishesPage(miniProgram, a);
  markPhase(scene, evidence, "page-opened");
  const snap = await waitForPage(miniProgram, (s) => s.highlights.length === 1 && s.pendingReceipts.length === 1, "L3 页面未恢复预置内容");
  assert.equal(snap.highlights[0].id, hlId, `页面闪光点 id 与预置值不一致（误伤）：${snap.highlights[0].id}`);
  assert.equal(snap.highlights[0].text, D_SERVER_HIGHLIGHT_TEXT, "页面闪光点文字与预置不一致");
  assert.equal(snap.highlights[0].photos, 0, "服务端已有闪光点 photos 不应被改动");
  assert.deepEqual(snap.dishes.map((dish) => dish.id), [dishId], "页面菜品 id 与预置值不一致");
  assert.equal(snap.pendingReceipts[0].clientFileId, cfId, `待传项 clientFileId 被改动：${snap.pendingReceipts[0].clientFileId}`);
  assert.equal(snap.pendingReceipts[0].attachmentId, attachmentId, "待传项 attachmentId 被改动");

  // 5) 本地草稿未被改写（savedAt 不变）。
  const stored = await readDraftView(miniProgram, draftKey(scene, a.attemptId));
  assert.ok(stored, "本地草稿缺失");
  assert.equal(stored.savedAt, savedAt, `本地草稿被改写（savedAt ${savedAt} -> ${stored.savedAt}）`);

  // 6) 服务端未被误伤：无写请求命中；库里闪光点/附件行原样。
  const mutPuts = scene.proxy.hits({ method: "PUT", path: /\/api\/questionnaires\/secret\/drafts\/[^/]+\/other-records$/ });
  const mutReceipts = scene.proxy.hits({ method: "POST", path: /\/receipt-attachments/ });
  const mutDeletes = scene.proxy.hits({ method: "DELETE", path: /\/receipt-attachments/ });
  assert.equal(mutPuts.count, 0, `页面加载不得保存闪光点（PUT other-records 命中 ${mutPuts.count}）`);
  assert.equal(mutReceipts.count, 0, `页面加载不得发起小票上传请求（POST receipt-attachments 命中 ${mutReceipts.count}）`);
  assert.equal(mutDeletes.count, 0, `页面加载不得删除小票（DELETE receipt-attachments 命中 ${mutDeletes.count}）`);
  const hlRows = await attemptHighlightRows(scene.pool, a.attemptId);
  assert.deepEqual(hlRows.map((row) => row.id), [hlId], `库中闪光点应原样 1 条 ${hlId}：${JSON.stringify(hlRows)}`);
  const rows = await attemptReceiptRows(scene.pool, a.attemptId);
  assert.equal(rows.length, 1, `库中附件应原样 1 行，实际 ${rows.length}`);
  assert.equal(rows[0].clientFileId, cfId, "库中附件 client_file_id 被改动");
  assert.equal(rows[0].deleted, false, "库中附件被软删（误伤）");
  Object.assign(evidence, { page: { highlights: snap.highlights, pendingReceipts: snap.pendingReceipts, dishes: snap.dishes }, storedSavedAt: stored.savedAt, hlRows, rows, mutatingHits: { otherRecordsPut: mutPuts.count, receiptPost: mutReceipts.count, receiptDelete: mutDeletes.count } });
}

const SCENARIOS = [
  { id: "L1", title: "ZERO 已被别的 attempt 占用时旧草稿换新保存", run: scenarioL1 },
  { id: "L2", title: "旧待传小票 ZERO 换新后重试上传", run: scenarioL2 },
  { id: "L3", title: "正常 id 闪光点/带 attachmentId 待传项不误伤", run: scenarioL3 },
];

// 单场景包装：fresh attempt、场景前预答问卷、proxy.reset() 隔离；失败不中断后续场景；
// 监听 miniProgram.on("exception")——场景期间出现运行时异常即该场景 FAIL。
// L1 返回 stopped=true（SecureUuidSchema 拒收 ZERO）时按任务书停止全部剩余场景。
async function runScenario({ id, title, run }, miniProgram, exceptions, cursor) {
  const evidence = { id, title, page: null, artifact: "", exceptions: [] };
  let failure = "";
  let stopped = false;
  try {
    const scene = await setupParityEnv({ fresh: true });
    await answerAllQuestions(scene);
    scene.proxy.reset();
    await run(miniProgram, scene, evidence);
    evidence.page = await pageSnapshot(miniProgram).catch(() => null);
  } catch (error) {
    // 非 Error 对象（如自动化层回传的裸对象）用 inspect 留真，不吞成 "[object Object]"。
    failure = error instanceof Error ? String(error.message).slice(0, 400) : inspect(error, { depth: 6 }).slice(0, 400);
    stopped = failure.startsWith("PREFLIGHT-STOP");
    evidence.page = await pageSnapshot(miniProgram).catch(() => null);
    evidence.failure = failure;
  }
  const newExceptions = exceptions.slice(cursor.value).map((entry) => String(entry?.message || entry).slice(0, 200));
  cursor.value = exceptions.length;
  evidence.exceptions = newExceptions;
  if (!failure && newExceptions.length) failure = `小程序运行时异常 ${newExceptions.length} 条：${newExceptions.join("；").slice(0, 200)}`;
  try {
    await captureEvidence(miniProgram, id, evidence);
  } catch (error) {
    console.error(`[${id}] 留证失败：${String(error.message).slice(0, 160)}`);
  }
  console.log(`${failure ? "FAIL" : "PASS"} ${id} ${title}${failure ? ` — ${failure}` : ""}`);
  return { id, failed: Boolean(failure), stopped };
}

async function main() {
  mkdirSync(REPORT_DIR, { recursive: true });
  // --only L2：只跑指定场景（调试用；完整验收仍默认全跑）。
  const onlyIndex = process.argv.indexOf("--only");
  const only = onlyIndex > 0 ? String(process.argv[onlyIndex + 1] || "").split(",") : null;
  const scenarios = only ? SCENARIOS.filter((scenario) => only.includes(scenario.id)) : SCENARIOS;
  const env = await setupParityEnv();
  const fixture = await prepareMiniappProjectForFixture();
  // fixture 副本内重写 runtime-config（仓库源文件不动）：apiBase 指回环代理，保证冷启动请求只打回环。
  await writeFile(
    join(fixture.projectPath, "miniprogram", "runtime-config.generated.js"),
    `// parity fixture copy: loopback-only apiBase（指向故障注入代理）\nexport const RUNTIME_CONFIG = Object.freeze({ apiBase: ${JSON.stringify(env.apiBase)} });\n`,
  );
  let miniProgram = null;
  const exceptions = [];
  const cursor = { value: 0 };
  const results = [];
  try {
    miniProgram = await launchAutomation(fixture.projectPath);
    miniProgram.removeAllListeners?.("exception");
    miniProgram.on("exception", (entry) => exceptions.push(entry));
    await miniProgram.callWxMethod("setStorageSync", SESSION_STORAGE_KEY, env.inspector.session);
    await miniProgram.evaluate((storageKey) => { getApp().globalData.session = wx.getStorageSync(storageKey); }, SESSION_STORAGE_KEY);
    let halted = false;
    for (const scenario of scenarios) {
      if (halted) {
        console.log(`SKIP ${scenario.id} ${scenario.title} — L1 前置（服务端接受 ZERO）不成立，按任务书停止`);
        results.push({ id: scenario.id, failed: true, stopped: false });
        continue;
      }
      const outcome = await runScenario(scenario, miniProgram, exceptions, cursor);
      results.push(outcome);
      if (outcome.stopped) halted = true;
    }
  } catch (error) {
    const reason = String(error?.message || error).slice(0, 300);
    console.error(`[legacy] 环境或自动化启动失败：${reason}`);
    for (const { id, title } of scenarios) {
      if (!results.some((item) => item.id === id)) {
        console.log(`FAIL ${id} ${title} — 环境或自动化启动失败：${reason}`);
        results.push({ id, failed: true, stopped: false });
      }
    }
  } finally {
    // teardown 必须干净：disconnect + fixture 清理 + stopDevTools + 代理 close/API 退出/pool end。
    if (miniProgram) { try { miniProgram.disconnect(); } catch { /* 已断开 */ } }
    if (fixture) await fixture.cleanup();
    await stopDevTools();
    if (env) await env.teardown();
  }
  const failedCount = results.filter((item) => item.failed).length;
  console.log(`legacy zero-ids parity: ${results.length - failedCount}/${results.length} passed${only ? ` (--only ${only.join(",")})` : ""}`);
  if (failedCount > 0) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
