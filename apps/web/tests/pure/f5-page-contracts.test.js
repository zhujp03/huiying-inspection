// 第 3 批 F5 页面契约（H5 移动 Web 端）：
// - IssuePage：离开会话取消带 JSON body 且绑定卸载瞬间的 editSessionId；失败证据重试保留元数据；
//   录音启动防重入 + 卸载后停轨；上传中证据禁删。
// - App：/task /survey /issue /dishes /other 纳入登录守卫，未登录当前帧不渲染业务页。
// - LoginPage：注册发码前校验用户名非空；resubmit 不渲染用户名输入框。
// - OtherPage：提交结果轮询有上限；fetchConfirmScore 的 401 走既有重登路径。
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import App from "../../src/App.jsx";
import { LoginPage } from "../../src/pages/LoginPage.jsx";
import { AppContext } from "../../src/pages/app-context.jsx";
import { clearSessionAndUserCache, saveSession } from "../../src/store/session.js";

const root = resolve(import.meta.dirname, "../../../..");
const read = (path) => readFileSync(join(root, "apps/web/src", path), "utf8");

// 提取 start 位置起第一个大括号块的完整源码（跳过字符串/注释，与既有静态契约同口径）。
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

// ---------- IssuePage ----------
const issueSource = read("pages/IssuePage.jsx");
const issueBeacon = braceBlock(issueSource, "function sendEditSessionCancel");
const issueMountEffect = useEffectBodies(issueSource)[0] || "";
const issueCleanup = braceBlockFrom(issueMountEffect, issueMountEffect.lastIndexOf("return () =>"));
const stageFileBody = braceBlock(issueSource, "const stageFile = async (fileMeta) =>");
const retryUploadBody = braceBlock(issueSource, "const retryUpload = (id) =>");
const toggleRecordBody = braceBlock(issueSource, "const toggleRecord = async () =>");
const deleteEvidenceBody = braceBlock(issueSource, "const deleteEvidence = async (id, type) =>");

describe("IssuePage 编辑会话取消（sendEditSessionCancel + 卸载 cleanup）", () => {
  it("POST cancel 必须携带 JSON body \"{}\"（否则 Fastify 对 application/json 空 body 返 400）", () => {
    expect(issueBeacon, "缺少 sendEditSessionCancel").toBeTruthy();
    expect(issueBeacon).toContain('"Content-Type": "application/json"');
    expect(issueBeacon).toContain('body: "{}"');
  });

  it("SPA 离开的延迟取消绑定卸载瞬间的 editSessionId 快照，不在定时器触发时再读 ref", () => {
    expect(issueCleanup, "缺少主 cleanup").toBeTruthy();
    expect(issueCleanup).toMatch(/const editSessionId = editSessionIdRef\.current;/);
    const timerBody = braceBlock(issueCleanup, "setTimeout(");
    expect(timerBody, "缺少延迟取消回调").toBeTruthy();
    expect(timerBody).toContain("sendEditSessionCancel(attemptId, questionId, editSessionId)");
    expect(timerBody, "定时器内不得回读 ref（可能已指向用户新开的会话）").not.toContain("editSessionIdRef.current");
    // pagehide 同步直发同样使用同一快照。
    expect((issueCleanup.match(/sendEditSessionCancel\(attemptId, questionId, editSessionId\)/g) || []).length).toBe(2);
  });
});

describe("IssuePage 跨实例延迟取消表", () => {
  it("模块级按 attempt:question 维护待取消定时器，新实例挂载/建会话后先清除旧任务", () => {
    expect(issueSource).toContain("const pendingLeaveCancels = new Map();");
    expect(issueSource).toContain("function clearPendingLeaveCancel(key)");
    const effectBody = issueMountEffect;
    expect(effectBody).toContain("const leaveKey = leaveCancelKey(attemptId, questionId);");
    const mountClearAt = effectBody.indexOf("clearPendingLeaveCancel(leaveKey)");
    expect(mountClearAt, "新实例挂载时未清除同键旧延迟取消").toBeGreaterThanOrEqual(0);
    expect(mountClearAt).toBeLessThan(effectBody.indexOf("load();"));
    const loadBody = braceBlock(effectBody, "const load = async () =>");
    expect(loadBody, "缺少 load").toBeTruthy();
    const createAt = loadBody.indexOf("createEditSession(");
    const sessionClearAt = loadBody.indexOf("clearPendingLeaveCancel(leaveKey)");
    expect(sessionClearAt, "恢复同一会话后未再次清除旧延迟取消").toBeGreaterThan(createAt);
    expect(issueCleanup).toContain("pendingLeaveCancels.set(leaveKey, timer);");
  });

  it("延迟回调仅在仍持有该键定时器时发送 cancel（被新实例清除后不发）", () => {
    const timerBody = braceBlock(issueCleanup, "setTimeout(");
    expect(timerBody, "缺少延迟取消回调").toBeTruthy();
    const ownerBlock = braceBlock(timerBody, "if (pendingLeaveCancels.get(leaveKey) === timer)");
    expect(ownerBlock, "定时器回调缺少待取消表归属判定").toBeTruthy();
    expect(ownerBlock).toContain("pendingLeaveCancels.delete(leaveKey)");
    expect(ownerBlock.indexOf("unloadedRef.current")).toBeLessThan(ownerBlock.indexOf("sendEditSessionCancel"));
    expect(ownerBlock).toContain("sendEditSessionCancel(attemptId, questionId, editSessionId)");
  });
});

describe("IssuePage 证据失败重试元数据", () => {
  it("失败项保留 name/mime/mimeType", () => {
    const failedBlock = braceBlock(stageFileBody, "catch (uploadError)");
    expect(failedBlock, "缺少上传失败 catch 块").toBeTruthy();
    expect(failedBlock).toContain("name: fileMeta.name");
    expect(failedBlock).toContain("mime: fileMeta.mime");
    expect(failedBlock).toContain("mimeType: fileMeta.mimeType");
  });

  it("重试时把失败项元数据原样透传给 stageFile", () => {
    expect(retryUploadBody, "缺少 retryUpload").toBeTruthy();
    const stageCall = braceBlock(retryUploadBody, "stageFile(");
    expect(stageCall, "缺少 retry 的 stageFile 调用").toBeTruthy();
    expect(stageCall).toContain("name: item.name");
    expect(stageCall).toContain("mime: item.mime");
    expect(stageCall).toContain("mimeType: item.mimeType");
  });
});

describe("IssuePage 录音启动与卸载", () => {
  it("toggleRecord 用 startingRecordRef 拦截 getRecorder 异步窗口内的重复启动", () => {
    expect(issueSource).toContain("startingRecordRef = useRef(false)");
    expect(toggleRecordBody, "缺少 toggleRecord").toBeTruthy();
    const guardAt = toggleRecordBody.indexOf("if (startingRecordRef.current) return;");
    const getRecorderAt = toggleRecordBody.indexOf("await getRecorder()");
    expect(guardAt, "缺少启动防重入守卫").toBeGreaterThanOrEqual(0);
    expect(guardAt).toBeLessThan(getRecorderAt);
    expect(toggleRecordBody.indexOf("startingRecordRef.current = true")).toBeLessThan(getRecorderAt);
  });

  it("getRecorder 返回后若已卸载，立即停轨释放麦克风且不 recorder.start()", () => {
    const getRecorderAt = toggleRecordBody.indexOf("await getRecorder()");
    const unloadedAt = toggleRecordBody.indexOf("if (unloadedRef.current)", getRecorderAt);
    const startAt = toggleRecordBody.indexOf("recorder.start()");
    expect(getRecorderAt).toBeGreaterThanOrEqual(0);
    expect(unloadedAt, "getRecorder 之后缺少卸载复查").toBeGreaterThan(getRecorderAt);
    expect(startAt, "卸载复查必须位于 recorder.start() 之前").toBeGreaterThan(unloadedAt);
    const unloadedBlock = braceBlockFrom(toggleRecordBody, unloadedAt);
    expect(unloadedBlock).toContain("getTracks().forEach");
    expect(unloadedBlock).toContain("track.stop()");
  });

  it("getRecorder 到 recorder.start 全程被 try/finally 覆盖：异常停轨并复位防重入", () => {
    const tryBlock = braceBlock(toggleRecordBody, "try {");
    expect(tryBlock, "缺少覆盖启动链的 try 块").toBeTruthy();
    expect(tryBlock).toContain("await getRecorder()");
    expect(tryBlock).toContain("recorder.start()");
    const catchBlock = braceBlock(toggleRecordBody, "catch");
    expect(catchBlock, "缺少启动链 catch").toBeTruthy();
    expect(catchBlock).toContain("getTracks().forEach");
    expect(catchBlock).toContain("track.stop()");
    expect(catchBlock).toContain("recorderRef.current = null");
    expect(catchBlock).toContain("streamRef.current = null");
    expect(catchBlock).toContain("未能启动录音");
    const finallyBlock = braceBlock(toggleRecordBody, "finally");
    expect(finallyBlock, "缺少 finally 复位防重入").toBeTruthy();
    expect(finallyBlock).toContain("startingRecordRef.current = false;");
  });
});

describe("IssuePage 上传中证据删除保护", () => {
  it("uploading 状态先拦截并提示，且不进入远端删除", () => {
    const guardAt = deleteEvidenceBody.indexOf('item.status === "uploading"');
    expect(guardAt, "缺少 uploading 删除守卫").toBeGreaterThanOrEqual(0);
    expect(guardAt).toBeLessThan(deleteEvidenceBody.indexOf("removeEvidence("));
    const guardBlock = braceBlockFrom(deleteEvidenceBody, guardAt);
    expect(guardBlock).toContain("toast(");
    expect(guardBlock).toContain("return");
  });
});

// ---------- App 路由守卫 ----------
const appSource = read("App.jsx");

describe("App 导航守卫", () => {
  it("五条业务路由全部纳入 GUARDED", () => {
    const setMatch = appSource.match(/const GUARDED = new Set\(\[([\s\S]*?)\]\);/);
    expect(setMatch, "缺少 GUARDED 声明").toBeTruthy();
    for (const path of ["/home", "/schedule", "/profile", "/location", "/task", "/survey", "/issue", "/dishes", "/other"]) {
      expect(setMatch[1], `GUARDED 缺少 ${path}`).toContain(`"${path}"`);
    }
  });

  it("渲染前判定守卫，未登录时路由键置空走登录页，effect 负责 replace 登录", () => {
    expect(appSource).toContain("const guardVerdict = GUARDED.has(path) ? requireApprovedSession(session) : { ok: true };");
    const routePathAt = appSource.indexOf('const routePath = guardVerdict.ok ? path : "";');
    expect(routePathAt, "缺少守卫后的路由键").toBeGreaterThanOrEqual(0);
    expect(routePathAt).toBeLessThan(appSource.indexOf("switch (routePath)"));
    // 守卫失败时 switch 不命中任何业务路由，落到 default 登录页。
    expect(braceBlock(appSource, "switch (routePath)")).toContain('<LoginPage initialMode="" />');
    expect(appSource).toContain("replace(guardVerdict.redirect)");
  });

  it("未登录访问五条业务路由时静态渲染不含业务页；已登录 /task 正常渲染", () => {
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    try {
      clearSessionAndUserCache();
      for (const path of ["/task", "/survey", "/issue", "/dishes", "/other"]) {
        globalThis.window = {
          location: { hash: `#${path}?assignmentId=a&attemptId=b&questionnaireVersionId=c&questionId=q` },
        };
        const html = renderToStaticMarkup(React.createElement(App));
        expect(html, `未登录访问 ${path} 不得渲染业务页`).not.toContain(`data-page="${path.slice(1)}"`);
      }
      saveSession({ accessToken: "sample-token", user: { id: "user-f5", status: "approved_active" } });
      globalThis.window = {
        location: { hash: "#/task?assignmentId=a&attemptId=b&questionnaireVersionId=c&source=home" },
      };
      expect(renderToStaticMarkup(React.createElement(App))).toContain('data-page="task"');
    } finally {
      clearSessionAndUserCache();
      if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
      else delete globalThis.window;
    }
  });
});

// ---------- LoginPage ----------
const loginSource = read("pages/LoginPage.jsx");
const sendRegisterCodeBody = braceBlock(loginSource, "const sendRegisterCode = () =>");

describe("LoginPage 注册发码与 resubmit 渲染", () => {
  it("注册发码前校验 username.trim() 非空，且校验在 sendCode 之前", () => {
    expect(sendRegisterCodeBody, "缺少 sendRegisterCode").toBeTruthy();
    const usernameAt = sendRegisterCodeBody.indexOf("!username.trim()");
    expect(usernameAt, "缺少用户名非空校验").toBeGreaterThanOrEqual(0);
    expect(usernameAt).toBeLessThan(sendRegisterCodeBody.indexOf('sendCode("register")'));
    expect(sendRegisterCodeBody).toContain("请输入用户名");
  });

  it("resubmit 模式不渲染用户名输入框，register 模式仍渲染", () => {
    expect(loginSource).not.toContain('{mode !== "forgot" ? (');
    const originalCaptcha = Object.getOwnPropertyDescriptor(globalThis, "TencentCaptcha");
    try {
      globalThis.TencentCaptcha = function TencentCaptcha() {};
      const context = {
        publicConfig: { captchaAppId: "sample-captcha-app-id", features: { authSelfService: true } },
        session: null,
        navigate() {},
        back() {},
        replace() {},
        toast() {},
        redirectToLogin() {},
      };
      const render = (mode) => renderToStaticMarkup(
        React.createElement(AppContext.Provider, { value: context }, React.createElement(LoginPage, { initialMode: mode })),
      );
      const resubmitHtml = render("resubmit");
      expect(resubmitHtml).not.toContain('placeholder="请输入用户名"');
      expect(resubmitHtml).toContain('placeholder="请输入手机号"');
      const registerHtml = render("register");
      expect(registerHtml).toContain('placeholder="请输入用户名"');
    } finally {
      if (originalCaptcha) Object.defineProperty(globalThis, "TencentCaptcha", originalCaptcha);
      else delete globalThis.TencentCaptcha;
    }
  });
});

// ---------- OtherPage ----------
const otherSource = read("pages/OtherPage.jsx");
const pollBody = braceBlock(otherSource, "const poll = () =>");
const otherSubmitBody = braceBlock(otherSource, "const submit = async () =>");
const completeBody = braceBlock(otherSource, "const complete = (result) =>");
const retrySubmitBody = braceBlock(otherSource, "const retrySubmit = () =>");
const startConfirmBody = braceBlock(otherSource, "const startConfirm = async () =>");
const fetchConfirmScoreBody = braceBlock(otherSource, "const fetchConfirmScore = async () =>");

describe("OtherPage 轮询上限与 401", () => {
  it("轮询次数有上限，达到上限停止 setTimeout 并转为可手动重试的失败态", () => {
    expect(otherSource).toMatch(/const POLL_MAX_ATTEMPTS = \d+;/);
    expect(pollBody, "缺少 poll").toBeTruthy();
    const capAt = pollBody.indexOf("pollAttemptsRef.current >= POLL_MAX_ATTEMPTS");
    expect(capAt, "缺少轮询上限判定").toBeGreaterThanOrEqual(0);
    expect(capAt).toBeLessThan(pollBody.indexOf("setTimeout("));
    expect(braceBlockFrom(pollBody, capAt)).toContain('setSubmitState("retryable_failed")');
    expect(pollBody).toContain("确认超时");
    expect(pollBody).toContain("pollAttemptsRef.current = 0");
  });

  it("新提交与提交成功都重置轮询计数", () => {
    expect(otherSubmitBody).toContain("pollAttemptsRef.current = 0");
    expect(completeBody).toContain("pollAttemptsRef.current = 0");
  });

  it("手动重试先清掉在途轮询定时器并复位次数，避免旧定时器与手动请求并发", () => {
    for (const [label, body] of [["retrySubmit", retrySubmitBody], ["startConfirm retry 分支", startConfirmBody]]) {
      expect(body, `缺少 ${label}`).toBeTruthy();
      expect(body, `${label} 未清轮询定时器`).toContain("clearTimeout(pollTimerRef.current)");
      expect(body, `${label} 未复位轮询计数`).toContain("pollAttemptsRef.current = 0");
    }
  });

  it("fetchConfirmScore 的 401（kind=session）走 handleSessionError 重登，不再只是静默降级", () => {
    expect(fetchConfirmScoreBody, "缺少 fetchConfirmScore").toBeTruthy();
    const sessionAt = fetchConfirmScoreBody.indexOf("handleSessionError(scoreError)");
    expect(sessionAt, "catch 必须处理 session 错误").toBeGreaterThanOrEqual(0);
    expect(sessionAt).toBeLessThan(fetchConfirmScoreBody.indexOf("setConfirmScore(null)"));
  });
});
