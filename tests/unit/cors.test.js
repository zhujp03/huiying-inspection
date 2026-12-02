// CORS Origin 策略：生产只精确允许 ADMIN_ORIGIN；开发/测试额外允许本机来源
// （localhost/127.0.0.1 任意端口），保证本机 Admin dev server 不受 .env 域名占位值影响。
import { describe, expect, it } from "vitest";
import { buildApp } from "../../apps/api/src/app.js";
import { loadConfig } from "../../apps/api/src/config.js";

const baseConfig = { API_REQUEST_TIMEOUT_MS: 12000, ADMIN_ORIGIN: "https://dev-admin.example.cn" };

async function allowOrigin(config, origin) {
  const app = buildApp({ config, pool: null, logger: false });
  await app.ready();
  const response = await app.inject({ method: "OPTIONS", url: "/health/live", headers: { origin, "access-control-request-method": "POST" } });
  await app.close();
  return response.headers["access-control-allow-origin"];
}

describe("CORS origin policy", () => {
  it("development allows the configured admin origin and localhost origins, rejects third parties", async () => {
    const config = { ...baseConfig, NODE_ENV: "development" };
    expect(await allowOrigin(config, "https://dev-admin.example.cn")).toBe("https://dev-admin.example.cn");
    expect(await allowOrigin(config, "http://127.0.0.1:5173")).toBe("http://127.0.0.1:5173");
    expect(await allowOrigin(config, "http://localhost:4173")).toBe("http://localhost:4173");
    expect(await allowOrigin(config, "https://evil.example.com")).toBeUndefined();
    expect(await allowOrigin(config, "")).toBeUndefined(); // 小程序 wx.request 不带 Origin
  });

  it("production allows only the configured admin origin", async () => {
    const config = { ...baseConfig, NODE_ENV: "production" };
    expect(await allowOrigin(config, "https://dev-admin.example.cn")).toBe("https://dev-admin.example.cn");
    expect(await allowOrigin(config, "http://127.0.0.1:5173")).toBeUndefined();
    expect(await allowOrigin(config, "https://evil.example.com")).toBeUndefined();
  });

  it("normalizes trailing slashes on public origins so exact CORS matching still holds", async () => {
    const config = loadConfig({
      NODE_ENV: "test",
      ADMIN_ORIGIN: "https://x.example.com/",
      PUBLIC_API_ORIGIN: "https://api.x.example.com///",
      MINIAPP_API_BASE_URL: "https://api.x.example.com/",
      WEB_ORIGIN: "https://web.x.example.com/",
    });
    expect(config.ADMIN_ORIGIN).toBe("https://x.example.com");
    expect(config.PUBLIC_API_ORIGIN).toBe("https://api.x.example.com");
    expect(config.MINIAPP_API_BASE_URL).toBe("https://api.x.example.com");
    expect(config.WEB_ORIGIN).toBe("https://web.x.example.com");
    expect(await allowOrigin(config, "https://x.example.com")).toBe("https://x.example.com");
    expect(await allowOrigin(config, "https://x.example.com/")).toBeUndefined();

    // RENDER_EXTERNAL_URL 派生值同样去尾斜杠（render 目标的四个公开 Origin 同源）。
    const derived = loadConfig({ NODE_ENV: "test", DEPLOYMENT_TARGET: "render", RENDER_EXTERNAL_URL: "https://junde.example.cn/" });
    for (const key of ["PUBLIC_API_ORIGIN", "MINIAPP_API_BASE_URL", "ADMIN_ORIGIN", "WEB_ORIGIN"]) expect(derived[key]).toBe("https://junde.example.cn");
  });
});
