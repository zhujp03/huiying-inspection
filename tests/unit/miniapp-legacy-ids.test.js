// legacy 全零 ID 修复（任务 A1）：上一任务前 secureUuid 恒返回全零 UUID（ZERO），用户手机
// 本地旧草稿里仍存有 ZERO 闪光点 id / 待传小票 clientFileId / OCR 应用幂等键。本文件验证：
// 纯函数模块 legacy-ids.js 按「本地有、服务端这个 attempt 里没有才换」的规则修复；
// dishes 页 load() 恢复本地草稿时接入三个修复函数并把新 ID 落盘，二次 load 不再换新。
// 纯函数不触 wx、不读写存储，newId 由调用方注入（测试用递增假生成器便于断言）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LEGACY_ZERO_UUID, repairLegacyApplyKey, repairLegacyHighlights, repairLegacyPendingReceipts,
} from "../../apps/miniapp/miniprogram/utils/legacy-ids.js";

const ZERO = LEGACY_ZERO_UUID;
const RECEIPT_FAIL_TEXT = "暂时无法上传小票，请重试";
const PHOTO_FAIL_TEXT = "暂时无法上传照片，请重试";
const newIdGen = () => { let seq = 0; return () => `new-id-${++seq}`; };

const highlightFixture = (overrides = {}) => ({ id: "hl-1", text: "", persisted: false, photos: [], pending: [], ...overrides });
const pendingFixture = (overrides = {}) => ({
  clientFileId: "client-1", localPath: "wxfile://tmp/r.jpg", sizeBytes: 100, mimeType: "image/jpeg",
  fileName: "r.jpg", status: "local_selected", progressPercent: 0, message: "等待上传", ...overrides,
});

beforeEach(() => { vi.resetAllMocks(); });
afterEach(() => { vi.restoreAllMocks(); });

describe("repairLegacyHighlights：闪光点 ZERO/重复 id 换新", () => {
  it("两条 ZERO 闪光点、serverIds 空：都换新 id、互不相同、persisted=false、文字保留", () => {
    const input = [
      highlightFixture({ id: ZERO, text: "第一条", persisted: true, photos: [{ id: "photo-1" }] }),
      highlightFixture({ id: ZERO, text: "第二条", persisted: false }),
    ];
    const { highlights, changed } = repairLegacyHighlights(input, new Set(), newIdGen());
    expect(changed).toBe(true);
    expect(highlights).toHaveLength(2);
    expect(highlights[0].id).toBe("new-id-1");
    expect(highlights[1].id).toBe("new-id-2");
    expect(highlights[0].id).not.toBe(highlights[1].id);
    expect(highlights.every((entry) => entry.persisted === false)).toBe(true);
    expect(highlights.map((entry) => entry.text)).toEqual(["第一条", "第二条"]);
  });

  it("服务端已有一条 ZERO 闪光点：第一条保留 ZERO，列表里第二条 ZERO 换新", () => {
    const input = [
      highlightFixture({ id: ZERO, text: "服务端已有", persisted: true }),
      highlightFixture({ id: ZERO, text: "本地多出的", persisted: false }),
    ];
    const { highlights, changed } = repairLegacyHighlights(input, new Set([ZERO]), newIdGen());
    expect(changed).toBe(true);
    expect(highlights[0].id).toBe(ZERO);
    expect(highlights[1].id).toBe("new-id-1");
    expect(highlights[0].text).toBe("服务端已有");
  });

  it("正常 id、persisted:true、在 serverIds：完全不变，changed=false", () => {
    const input = [highlightFixture({ id: "hl-1", text: "正常条目", persisted: true, pending: [pendingFixture()] })];
    const { highlights, changed } = repairLegacyHighlights(input, new Set(["hl-1"]), newIdGen());
    expect(changed).toBe(false);
    expect(highlights[0]).toEqual(input[0]);
  });

  it("被换 id 闪光点：photos 清空、pending 重置（换 id、删服务端字段、failed、保留本地文件信息）", () => {
    const input = [highlightFixture({
      id: ZERO, text: "带照片", persisted: true,
      photos: [{ id: "photo-1", previewUrl: "https://cdn.test/p.jpg" }],
      pending: [pendingFixture({
        clientFileId: ZERO, status: "uploading", progressPercent: 55, message: "正在上传 55%",
        attachmentId: "att-9", uploadTarget: { url: "https://cos.test/x" }, initReadyPhoto: { id: "x" },
        sha256: "a".repeat(64), verifyPending: true,
      })],
    })];
    const { highlights, changed } = repairLegacyHighlights(input, new Set(), newIdGen());
    expect(changed).toBe(true);
    const entry = highlights[0];
    expect(entry.id).toBe("new-id-1");
    expect(entry.persisted).toBe(false);
    expect(entry.photos).toEqual([]);
    expect(entry.text).toBe("带照片");
    expect(entry.pending).toHaveLength(1);
    const item = entry.pending[0];
    expect(Object.keys(item).sort()).toEqual(["clientFileId", "fileName", "localPath", "message", "mimeType", "progressPercent", "sizeBytes", "status"]);
    expect(item.clientFileId).toBe("new-id-2");
    expect(item.status).toBe("failed");
    expect(item.progressPercent).toBe(0);
    expect(item.message).toBe(PHOTO_FAIL_TEXT);
    expect(item.localPath).toBe("wxfile://tmp/r.jpg");
    expect(item.sizeBytes).toBe(100);
    expect(item.mimeType).toBe("image/jpeg");
    expect(item.fileName).toBe("r.jpg");
    expect("attachmentId" in item).toBe(false);
    expect("uploadTarget" in item).toBe(false);
    expect("initReadyPhoto" in item).toBe(false);
    expect("sha256" in item).toBe(false);
  });

  it("未换 id 闪光点的 pending 按「待传小票」同一套规则在该条内部判重", () => {
    const input = [highlightFixture({
      id: "hl-1", text: "正常条目", persisted: true,
      pending: [
        pendingFixture({ clientFileId: ZERO, attachmentId: "att-5", localPath: "wxfile://tmp/1.jpg" }),
        pendingFixture({ clientFileId: ZERO, localPath: "wxfile://tmp/2.jpg" }),
      ],
    })];
    const { highlights, changed } = repairLegacyHighlights(input, new Set(["hl-1"]), newIdGen());
    expect(changed).toBe(true);
    expect(highlights[0].id).toBe("hl-1");
    expect(highlights[0].persisted).toBe(true);
    expect(highlights[0].pending[0]).toEqual(input[0].pending[0]);
    expect(highlights[0].pending[1].clientFileId).toBe("new-id-1");
    expect(highlights[0].pending[1].status).toBe("failed");
    expect(highlights[0].pending[1].message).toBe(PHOTO_FAIL_TEXT);
  });
});

describe("repairLegacyPendingReceipts：待传小票 ZERO/重复换新", () => {
  it("ZERO 有 attachmentId 原样保留，后面两个无 attachmentId 的 ZERO 换互不相同新 id 且置 failed", () => {
    const input = [
      pendingFixture({ clientFileId: ZERO, attachmentId: "att-5", sha256: "b".repeat(64), status: "uploading", progressPercent: 40, message: "正在上传 40%" }),
      pendingFixture({ clientFileId: ZERO, localPath: "wxfile://tmp/b.jpg", fileName: "b.jpg" }),
      pendingFixture({ clientFileId: ZERO, localPath: "wxfile://tmp/c.jpg", fileName: "c.jpg" }),
    ];
    const { items, changed } = repairLegacyPendingReceipts(input, newIdGen());
    expect(changed).toBe(true);
    expect(items).toHaveLength(3);
    expect(items[0]).toEqual(input[0]);
    expect(items[1].clientFileId).toBe("new-id-1");
    expect(items[2].clientFileId).toBe("new-id-2");
    expect(items[1].clientFileId).not.toBe(items[2].clientFileId);
    expect(items[1].status).toBe("failed");
    expect(items[1].progressPercent).toBe(0);
    expect(items[1].message).toBe(RECEIPT_FAIL_TEXT);
    expect(items[1].localPath).toBe("wxfile://tmp/b.jpg");
    expect(items[1].sha256).toBeUndefined();
    expect(items[2].status).toBe("failed");
  });

  it("无 attachmentId 项换 id 时其他字段保留（sha256/verifyPending 等）", () => {
    const input = [pendingFixture({ clientFileId: ZERO, sha256: "c".repeat(64), verifyPending: true, origin: "local", statusLabel: "等待上传", progressText: "0%" })];
    const { items } = repairLegacyPendingReceipts(input, newIdGen());
    expect(items[0].clientFileId).toBe("new-id-1");
    expect(items[0].sha256).toBe("c".repeat(64));
    expect(items[0].verifyPending).toBe(true);
    expect(items[0].origin).toBe("local");
  });

  it("clientFileId 与 attachmentId 都相同的重复项只留第一项", () => {
    const input = [
      pendingFixture({ clientFileId: "client-1", attachmentId: "att-1" }),
      pendingFixture({ clientFileId: "client-1", attachmentId: "att-1" }),
    ];
    const { items, changed } = repairLegacyPendingReceipts(input, newIdGen());
    expect(changed).toBe(true);
    expect(items).toHaveLength(1);
    expect(items[0]).toEqual(input[0]);
  });

  it("无 attachmentId 且 clientFileId 重复：后面的项换新 id", () => {
    const input = [
      pendingFixture({ clientFileId: "client-1" }),
      pendingFixture({ clientFileId: "client-1", localPath: "wxfile://tmp/dup.jpg" }),
    ];
    const { items, changed } = repairLegacyPendingReceipts(input, newIdGen());
    expect(changed).toBe(true);
    expect(items[0].clientFileId).toBe("client-1");
    expect(items[1].clientFileId).toBe("new-id-1");
    expect(items[1].status).toBe("failed");
  });
});

describe("repairLegacyApplyKey：OCR 应用幂等键 ZERO 换新", () => {
  it("applyKey=ZERO 且 appliedJobId 为空：换新 id", () => {
    const { recovery, changed } = repairLegacyApplyKey({ jobId: "job-1", applyKey: ZERO, appliedJobId: null }, newIdGen());
    expect(changed).toBe(true);
    expect(recovery.applyKey).toBe("new-id-1");
    expect(recovery.jobId).toBe("job-1");
    expect(recovery.appliedJobId).toBe(null);
  });

  it("applyKey=ZERO 但 appliedJobId 有值：原样返回不换", () => {
    const recovery = { jobId: "job-1", applyKey: ZERO, appliedJobId: "job-1" };
    const { recovery: next, changed } = repairLegacyApplyKey(recovery, newIdGen());
    expect(changed).toBe(false);
    expect(next).toEqual(recovery);
  });

  it("applyKey 正常：原样返回不换", () => {
    const recovery = { jobId: "job-1", applyKey: "key-1", appliedJobId: null };
    const { recovery: next, changed } = repairLegacyApplyKey(recovery, newIdGen());
    expect(changed).toBe(false);
    expect(next).toEqual(recovery);
  });
});

describe("纯函数不改入参", () => {
  it("三个函数运行后入参深对比前后一致", () => {
    const highlightsInput = [
      highlightFixture({ id: ZERO, text: "带照片", persisted: true, photos: [{ id: "photo-1" }], pending: [pendingFixture({ clientFileId: ZERO, attachmentId: "att-9" })] }),
      highlightFixture({ id: ZERO, text: "第二条", pending: [pendingFixture({ clientFileId: ZERO })] }),
    ];
    const receiptsInput = [
      pendingFixture({ clientFileId: ZERO, attachmentId: "att-5" }),
      pendingFixture({ clientFileId: ZERO, localPath: "wxfile://tmp/b.jpg" }),
      pendingFixture({ clientFileId: "client-1", attachmentId: "att-1" }),
      pendingFixture({ clientFileId: "client-1", attachmentId: "att-1" }),
    ];
    const recoveryInput = { jobId: "job-1", applyKey: ZERO, appliedJobId: null };
    const beforeHighlights = JSON.parse(JSON.stringify(highlightsInput));
    const beforeReceipts = JSON.parse(JSON.stringify(receiptsInput));
    const beforeRecovery = JSON.parse(JSON.stringify(recoveryInput));
    const newId = newIdGen();
    repairLegacyHighlights(highlightsInput, new Set(), newId);
    repairLegacyPendingReceipts(receiptsInput, newId);
    repairLegacyApplyKey(recoveryInput, newId);
    expect(highlightsInput).toEqual(beforeHighlights);
    expect(receiptsInput).toEqual(beforeReceipts);
    expect(recoveryInput).toEqual(beforeRecovery);
  });
});

describe("缺字段与空输入不抛异常", () => {
  it("空数组/undefined：返回空结果且 changed=false", () => {
    expect(repairLegacyHighlights([], new Set(), newIdGen())).toEqual({ highlights: [], changed: false });
    expect(repairLegacyHighlights(undefined, undefined, newIdGen())).toEqual({ highlights: [], changed: false });
    expect(repairLegacyPendingReceipts([], newIdGen())).toEqual({ items: [], changed: false });
    expect(repairLegacyPendingReceipts(undefined, newIdGen())).toEqual({ items: [], changed: false });
    expect(repairLegacyApplyKey(undefined, newIdGen()).changed).toBe(false);
  });

  it("条目缺字段：不抛异常，无可修内容时 changed=false", () => {
    const { highlights, changed } = repairLegacyHighlights([{ id: "hl-x" }], new Set(), newIdGen());
    expect(changed).toBe(false);
    expect(highlights[0]).toEqual({ id: "hl-x" });
    const receipts = repairLegacyPendingReceipts([{ localPath: "wxfile://tmp/x.jpg" }], newIdGen());
    expect(receipts.changed).toBe(false);
    expect(receipts.items[0]).toEqual({ localPath: "wxfile://tmp/x.jpg" });
    const applied = repairLegacyApplyKey({ jobId: "job-1" }, newIdGen());
    expect(applied.changed).toBe(false);
    expect(applied.recovery).toEqual({ jobId: "job-1" });
  });
});

// ---------- 页面级：dishes 页 load() 接入修复（参照 miniapp-parity-dishes.test.js 的 installWx 写法） ----------

const apiMocks = vi.hoisted(() => ({
  getAssignment: vi.fn(), getDraft: vi.fn(), initializeReceiptUpload: vi.fn(), completeReceiptUpload: vi.fn(),
  deleteReceiptAttachment: vi.fn(), listReceiptAttachments: vi.fn(), uploadToSignedTarget: vi.fn(),
  saveDishes: vi.fn(), saveOtherRecords: vi.fn(), createReceiptOcrJob: vi.fn(), getReceiptOcrJob: vi.fn(),
  applyReceiptOcrJob: vi.fn(), initHighlightPhotoUpload: vi.fn(), completeHighlightPhotoUpload: vi.fn(),
  deleteHighlightPhoto: vi.fn(),
}));
vi.mock("../../apps/miniapp/miniprogram/services/api.js", () => apiMocks);

const SESSION = { accessToken: "token", user: { id: "user-1" } };
const DRAFT_KEY = "junde:survey:user-1:assignment-1:attempt-1:qv-1";
const metaFixture = (overrides = {}) => ({ assignmentId: "assignment-1", attemptId: "attempt-1", questionnaireVersionId: "qv-1", revision: 7, ...overrides });

function installWx({ storage = {} } = {}) {
  const storeMap = new Map(Object.entries({ "junde:session": SESSION, ...storage }));
  let randomSeq = 0;
  globalThis.wx = {
    getStorageSync: (key) => (storeMap.has(key) ? storeMap.get(key) : ""),
    setStorageSync: (key, value) => { storeMap.set(key, value); },
    removeStorageSync: (key) => { storeMap.delete(key); },
    getFileSystemManager: () => ({ readFile(options) { options.fail({ errMsg: "readFile:fail no such file or directory" }); } }),
    getImageInfo: (options) => options.success({ type: "jpeg" }),
    chooseMedia: vi.fn(),
    // 微信真实签名：异步经 success(res).randomValues 返回；secureUuid 随机池由它补池。
    getRandomValues(options) {
      if (!options || typeof options.length !== "number" || typeof options.success !== "function") return;
      const bytes = new Uint8Array(options.length);
      for (let i = 0; i < bytes.length; i += 1) bytes[i] = ((randomSeq + i) * 7 + 3) & 0xff;
      randomSeq += options.length;
      setTimeout(() => options.success({ randomValues: bytes.buffer }), 0);
    },
    showToast: vi.fn(), showModal: vi.fn(), showActionSheet: vi.fn(), pageScrollTo: vi.fn(),
    previewImage: vi.fn(), navigateTo: vi.fn(), navigateBack: vi.fn(), redirectTo: vi.fn(), reLaunch: vi.fn(),
  };
}

function installApp() {
  globalThis.getApp = () => ({ globalData: { apiBase: "https://api.test", publicConfig: { features: {} } } });
}

let pageConfig;
async function loadPage() {
  globalThis.Page = (config) => { pageConfig = config; };
  await import("../../apps/miniapp/miniprogram/pages/dishes/index.js?legacy-ids-page");
  return pageConfig;
}

function makeContext(overrides = {}, extras = {}) {
  const data = { ...JSON.parse(JSON.stringify(pageConfig.data)), ...overrides };
  return { ...pageConfig, data, setData(patch) { Object.assign(this.data, patch); }, ...extras };
}

describe("dishes 页 load() 修复本地旧草稿的全零 ID", () => {
  it("ZERO 闪光点/待传小票/applyKey 换新并落盘；二次 load ID 与第一次一致", async () => {
    pageConfig = await loadPage();
    const legacyDraft = () => ({
      revision: 7,
      synced: false,
      savedAt: "2026-01-01T00:00:00.000Z",
      dishes: [{ id: "dish-1", requirementId: null, plannedName: "", actualName: "", quantity: 1, unitPriceCents: null, lineTotalCents: null, fulfillmentStatus: "extra", substitutionReason: "", unavailableReason: "", evaluation: "", fullySatisfied: false, required: false, allowSubstitution: false, source: "manual", manuallyModified: false, priceDerived: false, reviewFields: [] }],
      highlights: [
        { id: ZERO, text: "第一条旧闪光点", persisted: true, photos: [], pending: [] },
        { id: ZERO, text: "第二条旧闪光点", persisted: false, photos: [], pending: [] },
      ],
      receiptRecovery: {
        jobId: null,
        applyKey: ZERO,
        appliedJobId: null,
        pendingReceipts: [
          { clientFileId: ZERO, localPath: "wxfile://tmp/a.jpg", sizeBytes: 10, mimeType: "image/jpeg", fileName: "a.jpg", status: "local_selected", progressPercent: 0, message: "等待上传" },
          { clientFileId: ZERO, localPath: "wxfile://tmp/b.jpg", sizeBytes: 11, mimeType: "image/jpeg", fileName: "b.jpg", status: "local_selected", progressPercent: 0, message: "等待上传" },
        ],
      },
    });
    installWx({ storage: { [DRAFT_KEY]: legacyDraft() } });
    installApp();
    apiMocks.getAssignment.mockResolvedValue({ status: "draft", receiptRequired: false });
    apiMocks.getDraft.mockResolvedValue({
      attempt: { id: "attempt-1", status: "draft", revision: 7 },
      questionnaireVersion: { id: "qv-1" },
      questions: [], answers: {}, dishes: [], dishRequirements: [],
      otherRecords: { highlights: [] },
    });
    apiMocks.listReceiptAttachments.mockResolvedValue({ revision: 7, items: [] });
    const context = makeContext({}, { routeMeta: metaFixture({ revision: 7 }) });
    await pageConfig.load.call(context);
    expect(context.data.loading).toBe(false);
    expect(context.data.error).toBe("");

    const hlIds = context.data.highlights.map((entry) => entry.id);
    expect(hlIds).toHaveLength(2);
    expect(hlIds).not.toContain(ZERO);
    expect(new Set(hlIds).size).toBe(2);
    expect(context.data.highlights.map((entry) => entry.text)).toEqual(["第一条旧闪光点", "第二条旧闪光点"]);
    expect(context.data.highlights.every((entry) => entry.persisted === false)).toBe(true);

    const receiptIds = context.data.pendingReceipts.map((item) => item.clientFileId);
    expect(receiptIds).toHaveLength(2);
    expect(receiptIds).not.toContain(ZERO);
    expect(new Set(receiptIds).size).toBe(2);
    expect(context.data.pendingReceipts.every((item) => item.status === "failed")).toBe(true);
    expect(context.data.pendingReceipts.every((item) => item.progressPercent === 0)).toBe(true);
    expect(context.data.pendingReceipts.every((item) => item.message === RECEIPT_FAIL_TEXT)).toBe(true);
    expect(context.data.pendingReceipts.map((item) => item.localPath)).toEqual(["wxfile://tmp/a.jpg", "wxfile://tmp/b.jpg"]);

    const stored = globalThis.wx.getStorageSync(DRAFT_KEY);
    expect(stored.synced).toBe(false);
    expect(stored.highlights.map((entry) => entry.id)).toEqual(hlIds);
    expect(stored.highlights.map((entry) => entry.text)).toEqual(["第一条旧闪光点", "第二条旧闪光点"]);
    expect(stored.receiptRecovery.pendingReceipts.map((item) => item.clientFileId)).toEqual(receiptIds);
    expect(stored.receiptRecovery.applyKey).not.toBe(ZERO);
    expect(stored.receiptRecovery.jobId).toBe(null);
    const firstPass = { hlIds, receiptIds, applyKey: stored.receiptRecovery.applyKey };

    // 二次 load：修复已幂等，ID 与第一次一致（不每次换新）。
    await pageConfig.load.call(context);
    expect(context.data.highlights.map((entry) => entry.id)).toEqual(firstPass.hlIds);
    expect(context.data.pendingReceipts.map((item) => item.clientFileId)).toEqual(firstPass.receiptIds);
    const stored2 = globalThis.wx.getStorageSync(DRAFT_KEY);
    expect(stored2.highlights.map((entry) => entry.id)).toEqual(firstPass.hlIds);
    expect(stored2.receiptRecovery.pendingReceipts.map((item) => item.clientFileId)).toEqual(firstPass.receiptIds);
    expect(stored2.receiptRecovery.applyKey).toBe(firstPass.applyKey);
  });
});
