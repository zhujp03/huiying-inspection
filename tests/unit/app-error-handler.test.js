// 全局错误处理器安全边界：
//   1. isBusinessError 业务错误原样透传（code/message/retryable/requiresNewToken/Retry-After）；
//   2. 第三方/内部错误的 message 与内部 code 绝不出现在响应里，但必须记录 error 日志；
//   3. Fastify 框架自身 4xx（FST_*）保持状态码与 code（如超大请求体 413）。
import { describe, expect, it, vi } from "vitest";
import { buildApp } from "../../apps/api/src/app.js";

const config = { API_REQUEST_TIMEOUT_MS: 12000, ADMIN_ORIGIN: undefined };

const appWithRoutes = (register) => {
  const app = buildApp({ config, pool: null, logger: false });
  register(app);
  return app;
};

describe("global error handler", () => {
  it("passes marked business errors through unchanged, including Retry-After", async () => {
    const app = appWithRoutes((instance) => {
      instance.get("/__test/business", () => {
        throw Object.assign(new Error("预算金额必须精确到分"), { code: "BUDGET_INVALID", statusCode: 422, isBusinessError: true, retryable: false, requiresNewToken: false });
      });
      instance.get("/__test/business-retry", () => {
        throw Object.assign(new Error("登录已失效，请重新登录"), { code: "SESSION_EXPIRED", statusCode: 401, isBusinessError: true, retryable: true, requiresNewToken: true });
      });
      instance.get("/__test/business-500", () => {
        throw Object.assign(new Error("本地存储写入失败"), { code: "STORAGE_WRITE_FAILED", statusCode: 500, isBusinessError: true, retryable: false });
      });
    });

    const plain = await app.inject({ method: "GET", url: "/__test/business" });
    expect(plain.statusCode).toBe(422);
    expect(plain.json().error).toMatchObject({ code: "BUDGET_INVALID", message: "预算金额必须精确到分", retryable: false, requiresNewToken: false });
    expect(plain.json().error.requestId).toBeTruthy();

    const retry = await app.inject({ method: "GET", url: "/__test/business-retry" });
    expect(retry.statusCode).toBe(401);
    expect(retry.headers["retry-after"]).toBe("1");
    expect(retry.json().error).toMatchObject({ code: "SESSION_EXPIRED", message: "登录已失效，请重新登录", retryable: true, requiresNewToken: true });

    const serverError = await app.inject({ method: "GET", url: "/__test/business-500" });
    expect(serverError.statusCode).toBe(500);
    expect(serverError.json().error).toMatchObject({ code: "STORAGE_WRITE_FAILED", message: "本地存储写入失败", retryable: false });
    await app.close();
  });

  it("sanitizes third-party 5xx errors, hides internals, and logs the original error", async () => {
    const app = appWithRoutes((instance) => {
      instance.get("/__test/upstream", () => {
        throw Object.assign(new Error("COS internal detail: bucket=junde-secret accessKey=AKIDxxx"), { code: "InternalError", statusCode: 503 });
      });
      instance.get("/__test/crash", () => {
        throw new Error("sql detail: relation internal_table does not exist");
      });
    });
    const errorSpy = vi.spyOn(app.log, "error");

    const upstream = await app.inject({ method: "GET", url: "/__test/upstream" });
    expect(upstream.statusCode).toBe(503);
    expect(upstream.json().error).toMatchObject({ code: "UPSTREAM_ERROR", message: "服务暂时不可用，请稍后重试", retryable: true });
    expect(JSON.stringify(upstream.json())).not.toContain("junde-secret");
    expect(JSON.stringify(upstream.json())).not.toContain("InternalError");

    // 无 statusCode 的未预期异常保持基线 500 INTERNAL_ERROR（仅脱敏，语义不变）。
    const crash = await app.inject({ method: "GET", url: "/__test/crash" });
    expect(crash.statusCode).toBe(500);
    expect(crash.json().error).toMatchObject({ code: "INTERNAL_ERROR", message: "服务暂时不可用，请稍后重试", retryable: true });
    expect(JSON.stringify(crash.json())).not.toContain("internal_table");

    expect(errorSpy.mock.calls.some(([fields, message]) => message === "request failed" && fields?.err?.message?.includes("junde-secret"))).toBe(true);
    expect(errorSpy.mock.calls.some(([fields, message]) => message === "request failed" && fields?.err?.message?.includes("internal_table"))).toBe(true);
    await app.close();
  });

  it("keeps Fastify framework 4xx errors (payload too large) intact", async () => {
    const app = appWithRoutes((instance) => {
      instance.post("/__test/echo", async (request) => ({ received: JSON.stringify(request.body).length }));
    });
    const response = await app.inject({ method: "POST", url: "/__test/echo", payload: { data: "x".repeat(1024 * 1024 + 1024) } });
    expect(response.statusCode).toBe(413);
    expect(response.json().error.code).toBe("FST_ERR_CTP_BODY_TOO_LARGE");
    await app.close();
  });
});
