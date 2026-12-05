// COS Provider 单元契约（mock cos-nodejs-sdk-v5，不触网）：
// 大小归一、归档恢复 expiry-date 解析、版本化预览 URL + 安全响应头、
// 客户端单实例缓存、导出下载临期 503、业务错误 isBusinessError 标记。
import { beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({ instances: [], calls: [], responses: {} }));

vi.mock("cos-nodejs-sdk-v5", () => {
  const method = (name) => function (params, callback) {
    sdk.calls.push({ method: name, params, options: this.options });
    const queue = sdk.responses[name];
    const next = Array.isArray(queue) && queue.length ? queue.shift() : undefined;
    if (next instanceof Error) callback(next);
    else callback(null, next ?? {});
  };
  return { default: class COS { constructor(options) { this.options = options; sdk.instances.push(this); } headObject = method("headObject"); getObject = method("getObject"); getObjectUrl = method("getObjectUrl"); deleteObject = method("deleteObject"); } };
});

const { createCosProvider } = await import("../../apps/api/src/storage/cos.js");

const now = new Date("2026-07-24T00:00:00.000Z");
const JPEG_BYTES = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 0x11)]);
const baseConfig = {
  COS_REGION: "ap-shanghai", COS_EVIDENCE_BUCKET: "evidence-1250000000", COS_EXPORT_BUCKET: "export-1250000000",
  COS_STS_SECRET_ID: "AKID_TEST", COS_STS_SECRET_KEY: "test-secret", COS_STS_TOKEN: "temporary-token",
  COS_STS_EXPIRES_AT: "2026-07-24T01:00:00.000Z", COS_PREVIEW_TTL_SECONDS: 120,
};
const key = "attempts/attempt-one/question-evidence/attachment-one/random";
const lastCall = (name) => [...sdk.calls].reverse().find((call) => call.method === name);

beforeEach(() => {
  sdk.instances.length = 0;
  sdk.calls.length = 0;
  sdk.responses = {};
});

describe("COS verifyObject size coercion", () => {
  it("treats string expectedSizeBytes as the same byte count as a number", async () => {
    const provider = createCosProvider(baseConfig, () => now);
    sdk.responses.headObject = [{ headers: { "content-length": "12345", "x-cos-meta-upload-nonce": "nonce-1", "x-cos-version-id": "v-1" } }];
    sdk.responses.getObject = [{ Body: JPEG_BYTES }];
    await expect(provider.verifyObject({ key, uploadNonce: "nonce-1", expectedSizeBytes: "12345", type: "image", declaredContentType: "image/jpeg" }))
      .resolves.toMatchObject({ sizeBytes: 12345, storageVersionId: "v-1" });
    sdk.responses.headObject = [{ headers: { "content-length": 12345, "x-cos-meta-upload-nonce": "nonce-1" } }];
    sdk.responses.getObject = [{ Body: JPEG_BYTES }];
    await expect(provider.verifyObject({ key, uploadNonce: "nonce-1", expectedSizeBytes: 12345, type: "image", declaredContentType: "image/jpeg" }))
      .resolves.toMatchObject({ sizeBytes: 12345 });
  });

  it("rejects unsafe or mismatched sizes with business errors", async () => {
    const provider = createCosProvider(baseConfig, () => now);
    sdk.responses.headObject = [{ headers: { "content-length": "not-a-number", "x-cos-meta-upload-nonce": "nonce-1" } }];
    await expect(provider.verifyObject({ key, uploadNonce: "nonce-1", expectedSizeBytes: 10, type: "image", declaredContentType: "image/jpeg" }))
      .rejects.toMatchObject({ code: "EVIDENCE_FILE_INVALID", statusCode: 422, isBusinessError: true });
    sdk.responses.headObject = [{ headers: { "content-length": "10", "x-cos-meta-upload-nonce": "nonce-1" } }];
    await expect(provider.verifyObject({ key, uploadNonce: "nonce-1", expectedSizeBytes: "10.5", type: "image", declaredContentType: "image/jpeg" }))
      .rejects.toMatchObject({ code: "EVIDENCE_FILE_INVALID", statusCode: 422 });
    sdk.responses.headObject = [{ headers: { "content-length": "10", "x-cos-meta-upload-nonce": "nonce-1" } }];
    await expect(provider.verifyObject({ key, uploadNonce: "nonce-1", expectedSizeBytes: "11", type: "image", declaredContentType: "image/jpeg" }))
      .rejects.toMatchObject({ code: "EVIDENCE_FILE_INVALID", statusCode: 422 });
  });

  it("enforces the declared container match passed through to content-type", async () => {
    const provider = createCosProvider(baseConfig, () => now);
    sdk.responses.headObject = [{ headers: { "content-length": String(JPEG_BYTES.length), "x-cos-meta-upload-nonce": "nonce-1" } }];
    sdk.responses.getObject = [{ Body: JPEG_BYTES }];
    await expect(provider.verifyObject({ key, uploadNonce: "nonce-1", expectedSizeBytes: JPEG_BYTES.length, type: "image", declaredContentType: "image/png" }))
      .rejects.toMatchObject({ code: "EVIDENCE_FILE_INVALID", statusCode: 422 });
    sdk.responses.headObject = [{ headers: { "content-length": String(JPEG_BYTES.length), "x-cos-meta-upload-nonce": "nonce-1" } }];
    sdk.responses.getObject = [{ Body: JPEG_BYTES }];
    await expect(provider.verifyObject({ key, uploadNonce: "nonce-1", expectedSizeBytes: JPEG_BYTES.length, type: "image", declaredContentType: "image/jpeg" }))
      .resolves.toMatchObject({ sizeBytes: JPEG_BYTES.length });
  });
});

describe("COS archiveRestoreStatus expiry-date parsing", () => {
  it("parses the full quoted HTTP date instead of truncating at the comma", async () => {
    const provider = createCosProvider(baseConfig, () => now);
    sdk.responses.headObject = [{ headers: { "x-cos-restore": 'ongoing-request="false", expiry-date="Fri, 23 Dec 2026 00:00:00 GMT"' } }];
    await expect(provider.archiveRestoreStatus({ key })).resolves.toEqual({ status: "ready", expiresAt: "2026-12-23T00:00:00.000Z" });
  });

  it("returns a safe null expiry for invalid dates and reports ongoing restores", async () => {
    const provider = createCosProvider(baseConfig, () => now);
    sdk.responses.headObject = [{ headers: { "x-cos-restore": 'ongoing-request="false", expiry-date="not-a-date"' } }];
    await expect(provider.archiveRestoreStatus({ key })).resolves.toEqual({ status: "ready", expiresAt: null });
    sdk.responses.headObject = [{ headers: { "x-cos-restore": 'ongoing-request="true"' } }];
    await expect(provider.archiveRestoreStatus({ key })).resolves.toEqual({ status: "restoring", expiresAt: null });
  });
});

describe("COS createPreviewUrl versioning and response headers", () => {
  it("binds the verified version and whitelisted response content type", async () => {
    const provider = createCosProvider(baseConfig, () => now);
    sdk.responses.getObjectUrl = [{ Url: "https://evidence-1250000000.cos.ap-shanghai.myqcloud.com/signed" }];
    await expect(provider.createPreviewUrl(key, { versionId: "ver-42", contentType: "image/png" })).resolves.toMatchObject({ url: "https://evidence-1250000000.cos.ap-shanghai.myqcloud.com/signed" });
    const params = lastCall("getObjectUrl").params;
    expect(params.VersionId).toBe("ver-42");
    expect(params.Query).toMatchObject({ "response-content-type": "image/png", "response-content-disposition": "inline" });
  });

  it("falls back to application/octet-stream attachment only for explicitly non-whitelisted types", async () => {
    const provider = createCosProvider(baseConfig, () => now);
    sdk.responses.getObjectUrl = [{ Url: "https://example.test/one" }];
    await provider.createPreviewUrl(key, { contentType: "text/html" });
    expect(lastCall("getObjectUrl").params.Query).toMatchObject({ "response-content-type": "application/octet-stream", "response-content-disposition": "attachment" });
  });

  it("keeps the baseline signed URL (inline disposition, no content-type override) when contentType is absent", async () => {
    const provider = createCosProvider(baseConfig, () => now);
    for (const options of [undefined, { versionId: "ver-baseline" }, { contentType: null }, { contentType: "" }, { contentType: "   " }]) {
      await provider.createPreviewUrl(key, options);
      const params = lastCall("getObjectUrl").params;
      expect(params.Query, JSON.stringify(options)).toEqual({ "response-content-disposition": "inline" });
      expect(params.Query, JSON.stringify(options)).not.toHaveProperty("response-content-type");
    }
    await provider.createPreviewUrl(key);
    const params = lastCall("getObjectUrl").params;
    expect(params.Query).toEqual({ "response-content-disposition": "inline" });
    expect(params).not.toHaveProperty("VersionId");
  });

  it("normalizes codec-suffixed content types before whitelisting", async () => {
    const provider = createCosProvider(baseConfig, () => now);
    sdk.responses.getObjectUrl = [{ Url: "https://example.test/audio" }];
    await provider.createPreviewUrl(key, { contentType: "audio/webm;codecs=opus" });
    expect(lastCall("getObjectUrl").params.Query).toMatchObject({ "response-content-type": "audio/webm", "response-content-disposition": "inline" });
  });
});

describe("COS SDK client cache", () => {
  it("keeps a single client instance and replaces it when credentials rotate", async () => {
    const clock = { now: new Date("2026-07-24T00:00:00.000Z"), advance: (ms) => { clock.now = new Date(clock.now.getTime() + ms); } };
    let issued = 0;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      Response: { Credentials: { TmpSecretId: `AKID_TMP_${issued + 1}`, TmpSecretKey: "tmp-secret", Token: `token-${++issued}` }, ExpiredTime: Math.floor(clock.now.getTime() / 1000) + 3600 },
    }), { status: 200 })));
    const provider = createCosProvider({
      COS_REGION: "ap-shanghai", COS_EVIDENCE_BUCKET: "evidence-1250000000",
      COS_ROLE_ARN: "qcs::cam::uin/10001:roleName/junde-cos", COS_ASSUME_ROLE_SECRET_ID: "AKID_BASE", COS_ASSUME_ROLE_SECRET_KEY: "base-secret",
      COS_STS_DURATION_SECONDS: 3600, COS_STS_REFRESH_BEFORE_SECONDS: 300, COS_PREVIEW_TTL_SECONDS: 120,
    }, () => clock.now, { info() {}, warn() {} });
    sdk.responses.getObjectUrl = [{ Url: "https://example.test/1" }, { Url: "https://example.test/2" }, { Url: "https://example.test/3" }];

    await provider.createPreviewUrl(key);
    expect(sdk.instances).toHaveLength(1);
    expect(provider.clientCacheSize).toBe(1);
    clock.advance(3540_000); // 低于 300 秒续期阈值 → 强制换取新凭证
    await provider.createPreviewUrl(key);
    expect(sdk.instances).toHaveLength(2);
    expect(sdk.instances[1].options).toMatchObject({ SecretId: "AKID_TMP_2", SecurityToken: "token-2" });
    expect(provider.clientCacheSize).toBe(1);
    await provider.createPreviewUrl(key); // 同一凭证复用最新实例，不再新建
    expect(sdk.instances).toHaveLength(2);
    clock.advance(3540_000);
    await provider.createPreviewUrl(key);
    expect(sdk.instances).toHaveLength(3);
    expect(provider.clientCacheSize).toBe(1);
    vi.unstubAllGlobals();
  });
});

describe("COS preview URL expiry", () => {
  it("refuses to sign a preview with less than one second of credential lifetime", async () => {
    // 凭证 01:00:00 过期，当前 00:59:59.500：按秒取整后 Expires=0，链接一生成即失效
    const provider = createCosProvider(baseConfig, () => new Date("2026-07-24T00:59:59.500Z"));
    await expect(provider.createPreviewUrl(key)).rejects.toMatchObject({ code: "COS_CREDENTIALS_EXPIRED", statusCode: 503, isBusinessError: true });
    expect(lastCall("getObjectUrl")).toBeUndefined();
  });

  it("signs a positive integer Expires in seconds and keeps the preview disposition", async () => {
    const provider = createCosProvider(baseConfig, () => now);
    sdk.responses.getObjectUrl = [{ Url: "https://example.test/preview" }];
    await provider.createPreviewUrl(key);
    const params = lastCall("getObjectUrl").params;
    expect(params.Expires).toBe(120);
    expect(params.Query).toEqual({ "response-content-disposition": "inline" });
  });
});

describe("COS export download URL expiry", () => {
  it("refuses to sign a link with less than one second of credential lifetime", async () => {
    const provider = createCosProvider(baseConfig, () => new Date("2026-07-24T00:59:59.500Z"));
    await expect(provider.createExportDownloadUrl("exports/job-1/worker-1.csv")).rejects.toMatchObject({ code: "COS_CREDENTIALS_EXPIRED", statusCode: 503, isBusinessError: true });
  });

  it("signs at least one second and keeps the attachment disposition", async () => {
    const provider = createCosProvider(baseConfig, () => now);
    sdk.responses.getObjectUrl = [{ Url: "https://export-1250000000.cos.ap-shanghai.myqcloud.com/signed" }];
    await provider.createExportDownloadUrl("exports/job-1/worker-1.csv");
    const params = lastCall("getObjectUrl").params;
    expect(params.Expires).toBeGreaterThanOrEqual(1);
    expect(params.Query).toMatchObject({ "response-content-disposition": "attachment" });
  });
});

describe("COS business error marking", () => {
  it("marks configuration and credential errors with isBusinessError", async () => {
    const provider = createCosProvider({ COS_UPLOAD_TTL_SECONDS: 300 }, () => now);
    let configureError = null;
    try { provider.createPostTarget({ key, sizeBytes: 1, uploadNonce: "n", contentType: "image/jpeg" }); } catch (error) { configureError = error; }
    expect(configureError).toMatchObject({ code: "COS_NOT_CONFIGURED", isBusinessError: true });
    const expired = createCosProvider({ ...baseConfig, COS_STS_EXPIRES_AT: "2026-07-23T23:00:00.000Z" }, () => now);
    await expect(expired.assertReady()).rejects.toMatchObject({ code: "COS_CREDENTIALS_EXPIRED", isBusinessError: true });
  });
});
