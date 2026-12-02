// 问题证据多图并发上传：init 必须按 clientFileId 去重，而非 request() 默认的 method:url。
// 背景：默认键会把同一 editSession 下不同文件的 init 合并成一个授权，第 2~4 张照片拿到
// 同一 attachmentId/uploadTarget，直传 413 或互相覆盖丢失证据（与 H5 services/drafts.js 对齐）。
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initEvidenceUpload } from "../../apps/miniapp/miniprogram/services/api.js";

const SESSION = { accessToken: "token", user: { id: "user-1" } };
const INIT_BODY = {
  attachmentId: "att-1",
  uploadTarget: { url: "https://cos.test/u", method: "POST", fileFieldName: "file", formData: { key: "x" }, expiresAt: "2030-01-01T00:00:00Z" },
};
const payload = (clientFileId) => ({ clientFileId, type: "image", mimeType: "image/jpeg", sizeBytes: 10, durationSeconds: null });

// wx.request 只记录不自动应答：用例显式放行以模拟并发在途。
function installWx() {
  const requests = [];
  globalThis.wx = {
    getStorageSync: (key) => (key === "junde:session" ? SESSION : ""),
    setStorageSync: vi.fn(),
    removeStorageSync: vi.fn(),
    request: (options) => { requests.push(options); return {}; },
  };
  globalThis.getApp = () => ({ globalData: { apiBase: "https://api.test" } });
  return requests;
}

afterEach(() => { delete globalThis.wx; delete globalThis.getApp; });

describe("initEvidenceUpload：并发多图 init 不被默认 URL 去重合并", () => {
  it("同会话不同 clientFileId 的两个在途 init 各自发出请求", async () => {
    const requests = installWx();
    const first = initEvidenceUpload("attempt-1", "q-1", "edit-1", payload("client-a"));
    const second = initEvidenceUpload("attempt-1", "q-1", "edit-1", payload("client-b"));
    expect(requests).toHaveLength(2);
    expect(requests[0].data.clientFileId).toBe("client-a");
    expect(requests[1].data.clientFileId).toBe("client-b");
    requests.forEach((request) => request.success({ statusCode: 200, data: INIT_BODY }));
    await expect(first).resolves.toEqual(INIT_BODY);
    await expect(second).resolves.toEqual(INIT_BODY);
  });

  it("同 clientFileId 的重复 init 仍合并为一次请求（防抖语义保留）", async () => {
    const requests = installWx();
    const first = initEvidenceUpload("attempt-2", "q-1", "edit-1", payload("client-c"));
    const second = initEvidenceUpload("attempt-2", "q-1", "edit-1", payload("client-c"));
    expect(requests).toHaveLength(1);
    requests[0].success({ statusCode: 200, data: INIT_BODY });
    await expect(first).resolves.toEqual(INIT_BODY);
    await expect(second).resolves.toEqual(INIT_BODY);
  });

  it("源码 dedupeKey 模板含 attempt/question/editSession/clientFileId（与 H5 对齐）", () => {
    const source = readFileSync(resolve(import.meta.dirname, "../../apps/miniapp/miniprogram/services/api.js"), "utf8");
    expect(source).toContain("evidence-init:${attemptId}:${questionId}:${editSessionId}:${payload.clientFileId}");
  });
});
