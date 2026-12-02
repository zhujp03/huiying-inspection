// F6 H5 页面韧性契约（源码字符串扫描，风格对齐 survey-sync-static.test.js / issue-session-cleanup.test.js）。
//
// 背景（第 3 批 F6）：
// - SurveyPage.score 连点两题会用同一 revision 并发保存，后一题必 409；且失败回滚用入队时的
//   旧答案快照，会覆盖期间另一题的最新作答。钉定串行保存队列 + 仅回滚目标题 + session 重登。
// - SurveyPage.load 的整份 saveDraft 在 revision 前进时（getDraft 返回空骨架）会清掉第二步
//   写入的 receiptRecovery/highlights；钉定同步草稿时从原始草稿保留这两块状态。
// - DishesPage.onReplaceFileChosen 在 finally 无条件释放 receiptBusy：删除旧附件后触发的
//   后台上传仍持有同一单飞锁，提前释放会造成并发上传/重复 init。钉定锁交接。
// - 闪光点上传必须在 init 之前校验 File（刷新后 File 已失效，先 init 会白占服务端槽位）。
// - 待传照片移除遵循 highlightBusyRef 互斥。
// - Blob URL/File 缓存改为模块级管理：页面卸载不统一 revoke（SPA 重挂载沿用同一 URL），
//   完成/移除/登出时统一回收；登出/401 经全局符号钩子清理（session.js 导出面被 manifest
//   契约钉死，不得新增导出函数）。
// - 缺题回跳使用 missing.category；OCR 轮询加尝试上限；过期错误码注释更新。
//
// 页面为 JSX，vitest 未启用 React 插件（组件不可直接导入），行为链以源码结构契约钉定，
// 纯 store 部分的行为由 tests/store/session-cleanup-hook.test.js 覆盖。
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../../..");
const read = (path) => readFileSync(join(root, path), "utf8");
const surveySource = read("apps/web/src/pages/SurveyPage.jsx");
const dishesSource = read("apps/web/src/pages/DishesPage.jsx");
const sessionSource = read("apps/web/src/store/session.js");

// 提取 source 中 start 位置起第一个大括号块的完整源码（跳过字符串/注释，防花括号干扰）。
function braceBlockFrom(text, start) {
  if (start === -1) return null;
  const open = text.indexOf("{", start);
  if (open === -1) return null;
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      i += 1;
      while (i < text.length && text[i] !== quote) {
        if (text[i] === "\\") i += 1;
        i += 1;
      }
    } else if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
    } else if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i);
      if (end === -1) return null;
      i = end + 1;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(open, i + 1);
    }
  }
  return null;
}

const braceBlock = (text, signature) => braceBlockFrom(text, text.indexOf(signature));

function useEffectBodies(text) {
  const bodies = [];
  let searchFrom = 0;
  for (;;) {
    const body = braceBlockFrom(text, text.indexOf("useEffect(", searchFrom));
    if (body === null) return bodies;
    bodies.push(body);
    searchFrom = text.indexOf(body, searchFrom) + body.length;
  }
}

const surveyLoadBody = braceBlock(surveySource, "const load = async () =>");
const scoreBody = braceBlock(surveySource, "const score = async (questionId) =>");
const dishesLoadBody = braceBlock(dishesSource, "const load = async () =>");
const replaceBody = braceBlock(dishesSource, "const onReplaceFileChosen = (event) =>");
const uploadHighlightBody = braceBlock(dishesSource, "const uploadHighlightPhoto = async (highlightId, clientFileId) =>");
const removeHighlightPendingBody = braceBlock(dishesSource, "const removeHighlightPending = async (highlightId, clientFileId) =>");
const scheduleBody = braceBlock(dishesSource, "const scheduleOcrPoll = (attempt) =>");
const routeToSurveyBody = braceBlock(dishesSource, "const routeToSurvey = (forceReplace");
const releaseAllBody = braceBlock(dishesSource, "function releaseAllObjectUrls()");
const clearSessionBody = braceBlock(sessionSource, "export function clearSessionAndUserCache()");

describe("SurveyPage 保存队列与草稿保留（apps/web/src/pages/SurveyPage.jsx）", () => {
  it("S1-score 串行保存队列：请求入队按序执行，revision 在队列任务内读取", () => {
    expect(scoreBody, "缺少 score 函数").toBeTruthy();
    expect(surveySource).toContain("scoreQueueRef = useRef(Promise.resolve())");
    const enqueueIndex = scoreBody.indexOf("scoreQueueRef.current.then(");
    const saveIndex = scoreBody.indexOf("saveAnswer(");
    expect(enqueueIndex, "score 必须把保存任务挂到串行队列").toBeGreaterThanOrEqual(0);
    expect(saveIndex, "缺少 saveAnswer 调用").toBeGreaterThan(enqueueIndex);
    expect(scoreBody).toContain("scoreQueueRef.current = task");
    // 第二次请求携带第一次返回的 revision：revision 必须在队列任务执行时从 routeMetaRef 读取，
    // 不允许在入队前捕获到局部变量。
    expect(scoreBody).toContain("revision: routeMetaRef.current.revision");
    expect(scoreBody).not.toContain("const revision = routeMetaRef.current.revision");
    // 响应推进 revision 后，队列中的下一题才能带着新 revision 发出。
    expect(scoreBody).toContain("routeMetaRef.current = { ...routeMetaRef.current, revision");
  });

  it("S2-score 失败仅回滚目标 questionId（以最新在屏答案为基准，不用入队快照）", () => {
    expect(scoreBody, "缺少 score 函数").toBeTruthy();
    expect(scoreBody).toContain("const reverted = { ...latestRef.current.answers };");
    expect(scoreBody).not.toContain("const reverted = { ...nextAnswers };");
    expect(scoreBody).toContain("if (previous) reverted[questionId] = previous;");
    expect(scoreBody).toContain("else delete reverted[questionId];");
  });

  it("S3-score 捕获 session 类错误并触发重新登录", () => {
    expect(scoreBody, "缺少 score 函数").toBeTruthy();
    expect(scoreBody).toContain('saveError?.kind === "session"');
    expect(scoreBody).toContain("redirectToLogin()");
  });

  it("S4-load 同步草稿时保留 receiptRecovery 与 highlights（不被 revision 空骨架清掉）", () => {
    expect(surveyLoadBody, "缺少 load 函数").toBeTruthy();
    expect(surveyLoadBody).toContain("rawLocal?.receiptRecovery");
    expect(surveyLoadBody).toContain("rawLocal?.highlights");
    expect(surveyLoadBody).toContain("saveDraft(nextMeta, nextDraft)");
  });
});

describe("DishesPage 上传锁/缓存/回跳/轮询（apps/web/src/pages/DishesPage.jsx）", () => {
  it("D1-换图上传锁交接：后台上传真正结束前 finally 不释放 receiptBusy", () => {
    expect(replaceBody, "缺少 onReplaceFileChosen").toBeTruthy();
    expect(replaceBody).toContain("let pending = null;");
    expect(replaceBody).toContain("if (!pending) applyReceiptBusy(false);");
    const releaseGuard = replaceBody.indexOf("if (!pending) applyReceiptBusy(false);");
    const uploadCall = replaceBody.indexOf("await uploadPending(pending.clientFileId);");
    expect(uploadCall, "缺少换图后的上传调用").toBeGreaterThanOrEqual(0);
    expect(uploadCall, "上传调用必须在 finally 释放判定之后（锁交给上传链）").toBeGreaterThan(releaseGuard);
  });

  it("D2-闪光点上传在 init 之前校验 File 存在", () => {
    expect(uploadHighlightBody, "缺少 uploadHighlightPhoto").toBeTruthy();
    const fileIndex = uploadHighlightBody.indexOf("highlightFileCache.get(clientFileId)");
    const initIndex = uploadHighlightBody.indexOf("initHighlightPhotoUpload(");
    expect(fileIndex, "init 前必须先取 File").toBeGreaterThanOrEqual(0);
    expect(initIndex, "缺少 initHighlightPhotoUpload 调用").toBeGreaterThan(fileIndex);
    expect(uploadHighlightBody).toContain("图片文件已失效");
    expect((uploadHighlightBody.match(/highlightFileCache\.get\(clientFileId\)/g) || []).length, "File 解析只保留一处（init 前）").toBe(1);
  });

  it("D3-移除待传照片遵循 highlightBusyRef 互斥", () => {
    expect(removeHighlightPendingBody, "缺少 removeHighlightPending").toBeTruthy();
    expect(removeHighlightPendingBody).toContain("if (highlightBusyRef.current) return;");
  });

  it("D4-Blob URL 模块级管理：卸载不误销毁，完成/移除/登出统一回收且清理 File 缓存", () => {
    const moduleStart = dishesSource.indexOf("export function DishesPage");
    expect(dishesSource).toContain("const trackedObjectUrls = new Map();");
    expect(dishesSource.indexOf("const trackedObjectUrls = new Map();"), "URL 登记表必须在模块级").toBeLessThan(moduleStart);
    expect(dishesSource.indexOf("function releaseObjectUrl("), "回收函数必须在模块级").toBeLessThan(moduleStart);
    expect(dishesSource.indexOf("function trackObjectUrl("), "登记函数必须在模块级").toBeLessThan(moduleStart);
    // 卸载不统一 revoke（SPA 重挂载恢复待传项需沿用同一 blob URL）。
    const mountEffect = useEffectBodies(dishesSource).find((body) => body.includes("unloadedRef.current = true"));
    expect(mountEffect, "缺少卸载防护 effect").toBeTruthy();
    expect(mountEffect, "卸载 cleanup 不得 revoke 仍在用的 blob URL").not.toContain("revokeObjectURL");
    expect(releaseAllBody, "缺少统一回收函数").toBeTruthy();
    expect(releaseAllBody).toContain("URL.revokeObjectURL");
    expect(releaseAllBody).toContain("receiptFileCache.clear()");
    expect(releaseAllBody).toContain("highlightFileCache.clear()");
  });

  it("D5-登出/401 经全局符号钩子回调页面清理（session.js 导出面不变）", () => {
    expect(dishesSource).toContain('Symbol.for("junde:session-cleanup-hooks")');
    expect(dishesSource).toContain("releaseAllObjectUrls");
    expect(sessionSource).toContain('Symbol.for("junde:session-cleanup-hooks")');
    expect(clearSessionBody, "缺少 clearSessionAndUserCache").toBeTruthy();
    expect(clearSessionBody).toContain("runSessionCleanupHooks(");
    expect(sessionSource).toContain("function runSessionCleanupHooks()");
  });

  it("D6-缺题回跳使用 missing.category（服务端分类，不硬编码 product）", () => {
    expect(dishesLoadBody, "缺少 load 函数").toBeTruthy();
    expect(dishesLoadBody).toContain("routeToSurvey(true, missing.category)");
    expect(routeToSurveyBody, "routeToSurvey 需支持目标分类").toBeTruthy();
    expect(routeToSurveyBody).toContain("targetCategory");
    expect(routeToSurveyBody).toContain("encodeURIComponent(targetCategory)");
    // 默认返回仍保留产品分类（导航来源契约既有断言依赖该字面量）。
    expect(dishesSource).toContain("&category=product&source=${sourceRef.current}");
  });

  it("D7-OCR 轮询有尝试上限（不再无限轮询）", () => {
    expect(dishesSource).toMatch(/const OCR_POLL_MAX_ATTEMPTS = \d+;/);
    expect(scheduleBody, "缺少 scheduleOcrPoll").toBeTruthy();
    const guardBody = braceBlock(scheduleBody, "attempt >= OCR_POLL_MAX_ATTEMPTS");
    expect(guardBody, "缺少轮询上限守卫块").toBeTruthy();
    expect(guardBody).toContain("return");
    expect(guardBody).toContain("setOcrError(");
  });

  it("D8-过期错误码注释更新（HIGHLIGHT_VERIFY_PENDING → HIGHLIGHT_PHOTO_UPLOAD_IN_PROGRESS）", () => {
    expect(dishesSource).not.toContain("HIGHLIGHT_VERIFY_PENDING");
    expect(dishesSource).toContain("HIGHLIGHT_PHOTO_UPLOAD_IN_PROGRESS");
  });
});
