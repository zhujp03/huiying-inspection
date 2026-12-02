// 其他记录/提交页卸载泄漏与轮询上限（F4）：
// 1) onUnload 置 unloaded 并清 pollTimer；在途回调不再 setData/跳转；
// 2) processing 轮询有最大次数上限，达到上限进入可重试失败态且停止轮询；
// 3) 成功页展示格式化后的业务时间（formatSubmittedAt），不直接展示原始 ISO。
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatSubmittedAt } from "../../apps/miniapp/miniprogram/utils/presentation.js";

const repoRoot = resolve(import.meta.dirname, "../..");
const mini = join(repoRoot, "apps/miniapp/miniprogram");

const SESSION_KEY = "junde:session";
const ASSIGNMENT_URL = "https://api.test/api/assignments/assignment-1";
const DRAFT_URL = "https://api.test/api/questionnaires/secret/drafts/attempt-1";
const SUBMIT_URL = "https://api.test/api/questionnaires/secret/attempt-1/submit";
const ISO_SUBMITTED_AT = "2026-11-10T10:00:00+08:00";
const onLoadOptions = { assignmentId: "assignment-1", attemptId: "attempt-1", questionnaireVersionId: "qv-1", revision: "5" };
const flush = () => new Promise((resolveTimeout) => setTimeout(resolveTimeout, 0));
const until = async (condition, timeoutMs = 1000) => {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error("until: condition not met within timeout");
    await flush();
  }
};

function memoryWx(overrides = {}) {
  const storage = new Map();
  const wx = {
    getStorageSync: (key) => (storage.has(key) ? storage.get(key) : ""),
    setStorageSync: (key, value) => { storage.set(key, value); },
    removeStorageSync: (key) => { storage.delete(key); },
    getRandomValues: (bytes) => { for (let i = 0; i < bytes.length; i += 1) bytes[i] = (i * 7 + 3) % 256; },
    request: () => ({}),
    showToast: vi.fn(), redirectTo: vi.fn(), switchTab: vi.fn(),
    ...overrides,
  };
  storage.set(SESSION_KEY, { accessToken: "token", user: { id: "user-1" } });
  return { wx, storage };
}

function ok(options, data) { options.success({ statusCode: 200, data }); }

function defaultRoute(options) {
  if (options.url === ASSIGNMENT_URL) ok(options, { id: "assignment-1", status: "in_progress", revision: 9 });
  else if (options.url === DRAFT_URL) ok(options, { attempt: { id: "attempt-1", status: "in_progress", revision: 5 }, questionnaireVersion: { id: "qv-1" }, questions: [], answers: {}, otherRecords: {} });
  else if (options.url === SUBMIT_URL) ok(options, { status: "submitted", submittedAt: ISO_SUBMITTED_AT });
}

const PAGE_PATH = "../../apps/miniapp/miniprogram/pages/other/index.js";

async function loadOtherPage(tag) {
  let pageConfig;
  globalThis.Page = (config) => { pageConfig = config; };
  await import(`${PAGE_PATH}?${tag}`);
  return pageConfig;
}

function makeContext(pageConfig) {
  const data = JSON.parse(JSON.stringify(pageConfig.data));
  return { ...pageConfig, data, setData(patch) { Object.assign(this.data, patch); } };
}

async function setup(tag, route = defaultRoute) {
  const requests = [];
  const { wx, storage } = memoryWx({ request: (options) => { requests.push(options); route(options); return {}; } });
  globalThis.wx = wx;
  globalThis.getApp = () => ({ globalData: { apiBase: "https://api.test" } });
  const pageConfig = await loadOtherPage(tag);
  const context = makeContext(pageConfig);
  return { pageConfig, context, wx, storage, requests };
}

const submitRequests = (requests) => requests.filter((options) => options.url === SUBMIT_URL);

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); delete globalThis.wx; delete globalThis.getApp; delete globalThis.Page; });

describe("其他页 onUnload 在途回调防护（F4）", () => {
  it("加载中途卸载：不再继续请求、不再 setData", async () => {
    let releaseAssignment;
    const requests = [];
    const { wx } = memoryWx({
      request: (options) => {
        requests.push(options);
        if (options.url === ASSIGNMENT_URL) releaseAssignment = () => ok(options, { id: "assignment-1", status: "in_progress", revision: 9 });
        else defaultRoute(options);
        return {};
      },
    });
    globalThis.wx = wx;
    globalThis.getApp = () => ({ globalData: { apiBase: "https://api.test" } });
    const pageConfig = await loadOtherPage("f4-lifecycle-load");
    const context = makeContext(pageConfig);
    let setDataAfterUnload = 0;
    const baseSetData = context.setData;
    context.setData = function (patch) { if (this.unloaded) setDataAfterUnload += 1; baseSetData.call(this, patch); };
    const loading = pageConfig.onLoad.call(context, onLoadOptions);
    await until(() => typeof releaseAssignment === "function");
    pageConfig.onUnload.call(context);
    expect(context.unloaded).toBe(true);
    releaseAssignment();
    await loading;
    expect(setDataAfterUnload).toBe(0);
    // 卸载后不得继续拉草稿。
    expect(requests.map((options) => options.url)).toEqual([ASSIGNMENT_URL]);
  });

  it("提交途中卸载：回包后不更新提交态、不跳转", async () => {
    const requests = [];
    let releaseSubmit;
    const { wx } = memoryWx({
      request: (options) => {
        requests.push(options);
        if (options.url === SUBMIT_URL) releaseSubmit = () => ok(options, { status: "submitted", submittedAt: ISO_SUBMITTED_AT });
        else defaultRoute(options);
        return {};
      },
    });
    globalThis.wx = wx;
    globalThis.getApp = () => ({ globalData: { apiBase: "https://api.test" } });
    const pageConfig = await loadOtherPage("f4-lifecycle-submit");
    const context = makeContext(pageConfig);
    await pageConfig.onLoad.call(context, onLoadOptions);
    const submitting = pageConfig.submit.call(context);
    await until(() => typeof releaseSubmit === "function");
    pageConfig.onUnload.call(context);
    releaseSubmit();
    await submitting;
    expect(context.data.submitState).toBe("submitting");
    expect(context.data.submittedAt).toBe("");
    expect(wx.redirectTo).not.toHaveBeenCalled();
    expect(wx.switchTab).not.toHaveBeenCalled();
  });

  it("onUnload 清除 processing 轮询定时器", async () => {
    vi.useFakeTimers();
    const { pageConfig, context } = await setup("f4-lifecycle-timer", (options) => {
      if (options.url === SUBMIT_URL) ok(options, { status: "processing" });
      else defaultRoute(options);
    });
    await pageConfig.onLoad.call(context, onLoadOptions);
    await pageConfig.submit.call(context);
    expect(context.data.submitState).toBe("processing");
    expect(vi.getTimerCount()).toBe(1);
    pageConfig.onUnload.call(context);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("其他页 processing 轮询上限（F4）", () => {
  it("达到上限停止轮询并给出可重试失败态；token 保留可重试", async () => {
    vi.useFakeTimers();
    let processing = true;
    const requests = [];
    const { pageConfig, context } = await setup("f4-poll-cap", (options) => {
      requests.push(options);
      if (options.url === SUBMIT_URL) ok(options, processing ? { status: "processing" } : { status: "submitted", submittedAt: ISO_SUBMITTED_AT });
      else defaultRoute(options);
    });
    await pageConfig.onLoad.call(context, onLoadOptions);
    await pageConfig.submit.call(context);
    expect(context.data.submitState).toBe("processing");
    for (let i = 0; i < 100 && context.data.submitState === "processing"; i += 1) {
      await vi.advanceTimersByTimeAsync(2500);
    }
    expect(context.data.submitState).toBe("retryable_failed");
    expect(context.data.message).toBeTruthy();
    expect(context.submitToken).toBeTruthy();
    expect(vi.getTimerCount()).toBe(0); // 不再安排下一轮
    const settled = submitRequests(requests).length;
    expect(settled).toBeGreaterThan(1);
    expect(settled).toBeLessThanOrEqual(50); // 有界，不是无限轮询
    await vi.advanceTimersByTimeAsync(2500 * 10);
    expect(submitRequests(requests).length).toBe(settled);
    // 手动重试回到正常链路：不再受已用尽的自动轮询次数影响。
    processing = false;
    await pageConfig.retrySubmit.call(context);
    expect(context.data.submitState).toBe("submitted");
  });
});

describe("其他页成功页时间展示（F4）", () => {
  it("展示格式化后的业务时间而非原始 ISO", async () => {
    const { pageConfig, context } = await setup("f4-submitted-at-format");
    await pageConfig.onLoad.call(context, onLoadOptions);
    await pageConfig.submit.call(context);
    expect(context.data.submitState).toBe("submitted");
    expect(context.data.submittedAt).toBe(formatSubmittedAt(ISO_SUBMITTED_AT));
    expect(context.data.submittedAt).not.toBe(ISO_SUBMITTED_AT);
    expect(context.data.submittedAt).toMatch(/^\d{1,2}月\d{1,2}日 周[日一二三四五六] \d{2}:\d{2}$/);
  });

  it("源码含卸载守卫与格式化工具标记；WXML 绑定名不变", () => {
    const pageJs = readFileSync(join(mini, "pages/other/index.js"), "utf8");
    const pageWxml = readFileSync(join(mini, "pages/other/index.wxml"), "utf8");
    expect(pageJs).toContain("this.unloaded = true");
    expect(pageJs).toContain("if (this.unloaded) return;");
    expect(pageJs).toContain("formatSubmittedAt");
    expect(pageWxml).toContain("{{submittedAt}}");
  });
});
