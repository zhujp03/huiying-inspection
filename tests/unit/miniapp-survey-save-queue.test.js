// 问卷页连点保存队列与草稿字段保留（F4）：
// 1) 快速连点多题：保存串行，后一题必须携带前一题返回的最新 revision；
// 2) 单题保存失败只回滚该题，不得用点击时的旧快照抹掉其他题刚选的答案；
// 3) 加载/合并已保存草稿时保留其他照片页维护的 receiptRecovery 与 highlights。
import { afterEach, describe, expect, it, vi } from "vitest";

const SESSION_KEY = "junde:session";
const draftKey = "junde:survey:user-1:assignment-1:attempt-1:qv-1";
const QUESTIONNAIRE_URL = "https://api.test/api/assignments/assignment-1/questionnaire";
const answerUrl = (questionId) => `https://api.test/api/questionnaires/secret/drafts/attempt-1/answers/${questionId}`;
const scoredLocal = { answer: "scored", remark: "", attachments: [] };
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
    request: () => ({}),
    showToast: vi.fn(), redirectTo: vi.fn(), navigateTo: vi.fn(), showModal: vi.fn(),
    onNetworkStatusChange: vi.fn(), offNetworkStatusChange: vi.fn(),
    ...overrides,
  };
  storage.set(SESSION_KEY, { accessToken: "token", user: { id: "user-1" } });
  return { wx, storage };
}

function questionnairePayload(revision, { answers = {}, questions = [] } = {}) {
  return {
    attempt: { id: "attempt-1", status: "in_progress", revision },
    questionnaireVersion: { id: "qv-1" },
    questions,
    answers,
    otherRecords: {},
  };
}

function ok(options, data) { options.success({ statusCode: 200, data }); }
function failWith(options, statusCode, data) { options.success({ statusCode, data }); }

async function loadSurveyPage(tag) {
  let pageConfig;
  globalThis.Page = (config) => { pageConfig = config; };
  const path = "../../apps/miniapp/miniprogram/pages/survey/index.js";
  await import(`${path}?${tag}`);
  return pageConfig;
}

function makeContext(pageConfig, extras = {}) {
  const data = JSON.parse(JSON.stringify(pageConfig.data));
  return { ...pageConfig, data, setData(patch) { Object.assign(this.data, patch); }, ...extras };
}

const twoQuestions = [
  { id: "q1", category: "environment", number: 1 },
  { id: "q2", category: "environment", number: 2 },
];

afterEach(() => { vi.restoreAllMocks(); delete globalThis.wx; delete globalThis.getApp; delete globalThis.Page; });

describe("问卷页连点保存队列（F4）", () => {
  it("连点两题：第一题未返回前不发第二题；第二题携带第一题返回的 revision", async () => {
    const { wx } = memoryWx();
    const puts = [];
    let releaseFirst;
    globalThis.wx = {
      ...wx,
      request: (options) => {
        if (options.method === "PUT") {
          puts.push(options);
          if (options.url === answerUrl("q1")) releaseFirst = () => ok(options, { revision: 6 });
          else ok(options, { revision: 7 });
          return {};
        }
        ok(options, questionnairePayload(5, { questions: twoQuestions }));
        return {};
      },
    };
    globalThis.getApp = () => ({ globalData: { apiBase: "https://api.test" } });
    const pageConfig = await loadSurveyPage("f4-save-queue");
    const context = makeContext(pageConfig);
    await pageConfig.onLoad.call(context, onLoadOptions);

    const first = pageConfig.score.call(context, { currentTarget: { dataset: { id: "q1" } } });
    const second = pageConfig.score.call(context, { currentTarget: { dataset: { id: "q2" } } });
    // 两题都先乐观展示。
    expect(context.data.answers.q1).toEqual(scoredLocal);
    expect(context.data.answers.q2).toEqual(scoredLocal);
    await until(() => puts.length === 1);
    await flush();
    expect(puts).toHaveLength(1); // 串行：第一题保存未返回，第二题不得并发发出
    releaseFirst();
    await until(() => puts.length === 2);
    expect(puts[1].data.revision).toBe(6); // 用上一题返回的最新 revision
    await Promise.all([first, second]);
    expect(context.routeMeta.revision).toBe(7);
    expect(context.data.answers.q1).toEqual(scoredLocal);
    expect(context.data.answers.q2).toEqual(scoredLocal);
  });

  it("单题失败只回滚该题：其他题刚选的答案保留", async () => {
    const { wx } = memoryWx();
    // 独立题号：api.js 的 dedupeKey 按题号缓存，避免复用上一用例未完成的在途请求。
    const questions = [
      { id: "q3", category: "environment", number: 3 },
      { id: "q4", category: "environment", number: 4 },
    ];    globalThis.wx = {
      ...wx,
      request: (options) => {
        if (options.method === "PUT") {
          if (options.url === answerUrl("q3")) failWith(options, 500, {});
          else ok(options, { revision: 6 });
          return {};
        }
        ok(options, questionnairePayload(5, { questions }));
        return {};
      },
    };
    globalThis.getApp = () => ({ globalData: { apiBase: "https://api.test" } });
    const pageConfig = await loadSurveyPage("f4-save-rollback");
    const context = makeContext(pageConfig);
    await pageConfig.onLoad.call(context, onLoadOptions);

    const first = pageConfig.score.call(context, { currentTarget: { dataset: { id: "q3" } } });
    const second = pageConfig.score.call(context, { currentTarget: { dataset: { id: "q4" } } });
    await Promise.all([first, second]);
    expect(context.data.answers.q3).toBeUndefined(); // 失败题回滚
    expect(context.data.answers.q4).toEqual(scoredLocal); // 旧快照不得抹掉其他题
    expect(context.pendingResync.has("q3")).toBe(true);
    expect(context.pendingResync.has("q4")).toBe(false);
  });

  it("入队两题后立即卸载：不再发第二题、不 setData/不 toast；已回包题仍推进草稿 revision", async () => {
    const { wx, storage } = memoryWx();
    const questions = [
      { id: "q5", category: "environment", number: 5 },
      { id: "q6", category: "environment", number: 6 },
    ];
    const puts = [];
    let releaseFirst;
    globalThis.wx = {
      ...wx,
      request: (options) => {
        if (options.method === "PUT") {
          puts.push(options);
          if (options.url === answerUrl("q5")) releaseFirst = () => ok(options, { revision: 6 });
          else ok(options, { revision: 7 });
          return {};
        }
        ok(options, questionnairePayload(5, { questions }));
        return {};
      },
    };
    globalThis.getApp = () => ({ globalData: { apiBase: "https://api.test" } });
    const pageConfig = await loadSurveyPage("f4-save-unload");
    const context = makeContext(pageConfig);
    await pageConfig.onLoad.call(context, onLoadOptions);

    const first = pageConfig.score.call(context, { currentTarget: { dataset: { id: "q5" } } });
    const second = pageConfig.score.call(context, { currentTarget: { dataset: { id: "q6" } } });
    await until(() => typeof releaseFirst === "function");
    let setDataAfterUnload = 0;
    const baseSetData = context.setData;
    context.setData = function (patch) { if (this.unloaded) setDataAfterUnload += 1; baseSetData.call(this, patch); };
    pageConfig.onUnload.call(context);
    expect(context.unloaded).toBe(true);
    releaseFirst();
    await Promise.all([first, second]);
    expect(puts).toHaveLength(1); // 排队中的第二题不再发出
    expect(setDataAfterUnload).toBe(0);
    expect(wx.showToast).not.toHaveBeenCalled();
    // 已回包的第一题仍应推进草稿 revision（synced:false 留待重进补发）。
    const draft = storage.get(draftKey);
    expect(draft.revision).toBe(6);
    expect(draft.synced).toBe(false);
  });
});

describe("问卷页加载草稿保留其他记录字段（F4）", () => {
  it("加载/合并已保存草稿时保留 receiptRecovery 与 highlights", async () => {
    const receiptRecovery = { pendingReceipts: [{ id: "receipt-1", clientFileId: "client-1", status: "ready" }], jobId: null, applyKey: null, appliedJobId: null };
    const highlights = [{ id: "highlight-1", text: "服务热情", photos: [] }];
    const { wx, storage } = memoryWx();
    // revision 已前进的已同步草稿：getDraft 会返回空默认值，保存答案时不得清掉其他字段。
    storage.set(draftKey, { revision: 4, synced: true, answers: { q9: scoredLocal }, receiptRecovery, highlights, suggestion: "旧建议" });
    globalThis.wx = {
      ...wx,
      request: (options) => {
        ok(options, questionnairePayload(5, { questions: [] }));
        return {};
      },
    };
    globalThis.getApp = () => ({ globalData: { apiBase: "https://api.test" } });
    const pageConfig = await loadSurveyPage("f4-draft-fields");
    const context = makeContext(pageConfig);
    await pageConfig.onLoad.call(context, onLoadOptions);
    const draft = storage.get(draftKey);
    expect(draft.revision).toBe(5);
    expect(draft.receiptRecovery).toEqual(receiptRecovery);
    expect(draft.highlights).toEqual(highlights);
  });
});
