// store/survey.js 草稿同步时序契约（T3：补发成功前不得标记已同步）。
// 惯例对齐 rules/r34-r66.test.js 的 store 用例：一律经 loadSrc() 加载 src 模块、
// 复用 adapters/storage.js 的内存兜底（node 环境无 localStorage）、会话种子 + 用例后清理草稿键。
import { describe, it, afterEach } from "vitest";
import assert from "node:assert/strict";
import { loadSrc } from "../helpers/contract-paths.js";

const SAMPLE_SESSION = { accessToken: "sample-token", user: { id: "user-sync", status: "approved_active" } };
const META = { assignmentId: "as-sync", attemptId: "at-sync", questionnaireVersionId: "qv-sync", revision: 5 };
const DRAFT_KEY = `junde:survey:${encodeURIComponent("user-sync")}:as-sync:at-sync:qv-sync`;
const scored = { answer: "scored", remark: "", attachments: [] };

afterEach(async () => {
  const session = await loadSrc("store/session.js");
  const storage = await loadSrc("adapters/storage.js");
  storage.removeStorage(DRAFT_KEY);
  storage.removeStorage("junde:draft-index");
  session.clearSessionAndUserCache();
});

describe("store/survey.js 草稿同步时序（补发成功前不得标记已同步）", () => {
  it("A1-saveDraft 落盘 synced=false（乐观先行的时序前提）", async () => {
    const surveyStore = await loadSrc("store/survey.js");
    (await loadSrc("store/session.js")).saveSession(SAMPLE_SESSION);
    surveyStore.saveDraft(META, { answers: { q1: scored, q2: scored } });
    const raw = surveyStore.peekDraft(META);
    assert.equal(raw.synced, false, "保存即未同步");
    assert.equal(raw.revision, 5);
    assert.deepEqual(raw.answers, { q1: scored, q2: scored });
  });

  it("A2-advanceDraftRevision 仅推进 revision：synced 保持 false、内容与索引不动", async () => {
    const surveyStore = await loadSrc("store/survey.js");
    const storage = await loadSrc("adapters/storage.js");
    (await loadSrc("store/session.js")).saveSession(SAMPLE_SESSION);
    surveyStore.saveDraft(META, { answers: { q1: scored, q2: scored } });
    // 单题 q1 补发成功：已知服务端 revision 推进到 6，但 q2 尚未补发 → 整体仍 synced:false。
    surveyStore.advanceDraftRevision({ ...META, revision: 6 }, 6);
    const raw = surveyStore.peekDraft({ ...META, revision: 6 });
    assert.equal(raw.revision, 6, "草稿已知的服务端 revision 推进");
    assert.equal(raw.synced, false, "补发未全部完成不得标记已同步（否则刷新丢 q2）");
    assert.deepEqual(raw.answers, { q1: scored, q2: scored }, "内容字段不得被改动");
    const index = storage.readStorage("junde:draft-index");
    assert.deepEqual(index["user-sync"], [DRAFT_KEY], "registerDraftKey 照旧登记且去重");
  });

  it("A3-markDraftSynced 仍以 synced=true 收口（全部补发完成的既有语义）", async () => {
    const surveyStore = await loadSrc("store/survey.js");
    (await loadSrc("store/session.js")).saveSession(SAMPLE_SESSION);
    surveyStore.saveDraft(META, { answers: { q1: scored } });
    surveyStore.advanceDraftRevision({ ...META, revision: 6 }, 6);
    surveyStore.markDraftSynced({ ...META, revision: 6 }, 6);
    const raw = surveyStore.peekDraft({ ...META, revision: 6 });
    assert.equal(raw.synced, true, "全部补发完成后才允许整体置已同步");
    assert.equal(raw.revision, 6);
    assert.deepEqual(raw.answers, { q1: scored }, "同步不清内容");
  });

  it("A4-无草稿时 advanceDraftRevision 不抛错（实现定义：仅落 revision 骨架）", async () => {
    const surveyStore = await loadSrc("store/survey.js");
    (await loadSrc("store/session.js")).saveSession(SAMPLE_SESSION);
    assert.doesNotThrow(() => surveyStore.advanceDraftRevision({ ...META, revision: 7 }, 7));
    assert.equal(surveyStore.peekDraft(META)?.revision, 7, "落盘仅含推进后的 revision");
  });
});

// 小票页（receiptRecovery）/菜品页（highlights）与问卷页共用同一草稿键；问卷页保存答案时
// revision 可能已前进（getDraft 回落空骨架），这些字段不得被清掉（重进两页仍要能恢复/上传）。
const RECEIPT_RECOVERY = { pendingReceipts: [{ name: "r1.jpg" }], jobId: "job-1", applyKey: "apply-1", appliedJobId: null };
const DRAFT_AFTER_REVISION = { ...META, revision: 6 };

describe("store/survey.js saveDraft 保留 receiptRecovery 与 highlights", () => {
  it("C1-revision 前进时保存答案带走原 receiptRecovery/highlights", async () => {
    const surveyStore = await loadSrc("store/survey.js");
    (await loadSrc("store/session.js")).saveSession(SAMPLE_SESSION);
    surveyStore.saveDraft(META, { highlights: ["h1"], receiptRecovery: RECEIPT_RECOVERY, answers: { q1: scored } });
    surveyStore.saveDraft(DRAFT_AFTER_REVISION, { answers: { q2: scored } });
    const raw = surveyStore.peekDraft(DRAFT_AFTER_REVISION);
    assert.equal(raw.revision, 6);
    assert.deepEqual(raw.answers, { q2: scored });
    assert.deepEqual(raw.highlights, ["h1"], "菜品页维护的 highlights 不得被问卷页保存清掉");
    assert.deepEqual(raw.receiptRecovery, RECEIPT_RECOVERY, "小票页维护的 receiptRecovery 不得被问卷页保存清掉");
  });

  it("C2-patch 显式传入 highlights/receiptRecovery 时以调用方为准", async () => {
    const surveyStore = await loadSrc("store/survey.js");
    (await loadSrc("store/session.js")).saveSession(SAMPLE_SESSION);
    surveyStore.saveDraft(META, { highlights: ["old"], receiptRecovery: RECEIPT_RECOVERY });
    const nextRecovery = { pendingReceipts: [], jobId: null, applyKey: "apply-2", appliedJobId: null };
    surveyStore.saveDraft(DRAFT_AFTER_REVISION, { highlights: ["new"], receiptRecovery: nextRecovery });
    const raw = surveyStore.peekDraft(DRAFT_AFTER_REVISION);
    assert.deepEqual(raw.highlights, ["new"]);
    assert.deepEqual(raw.receiptRecovery, nextRecovery);
  });

  it("C3-存值里坏字段不携带：highlights 非数组 / receiptRecovery 为数组或 null 回落骨架默认", async () => {
    const surveyStore = await loadSrc("store/survey.js");
    const storage = await loadSrc("adapters/storage.js");
    (await loadSrc("store/session.js")).saveSession(SAMPLE_SESSION);
    storage.writeStorage(DRAFT_KEY, { revision: 5, highlights: "not-array", receiptRecovery: ["bad"] });
    surveyStore.saveDraft(DRAFT_AFTER_REVISION, { answers: { q1: scored } });
    const raw = surveyStore.peekDraft(DRAFT_AFTER_REVISION);
    assert.deepEqual(raw.highlights, [], "非数组 highlights 不得携带");
    assert.deepEqual(raw.receiptRecovery, { pendingReceipts: [], jobId: null, applyKey: null, appliedJobId: null }, "数组形态的 receiptRecovery 不得携带");
    storage.writeStorage(DRAFT_KEY, { revision: 5, highlights: [], receiptRecovery: null });
    surveyStore.saveDraft(DRAFT_AFTER_REVISION, { answers: {} });
    assert.deepEqual(surveyStore.peekDraft(DRAFT_AFTER_REVISION).receiptRecovery, { pendingReceipts: [], jobId: null, applyKey: null, appliedJobId: null }, "null receiptRecovery 不得携带");
  });
});
