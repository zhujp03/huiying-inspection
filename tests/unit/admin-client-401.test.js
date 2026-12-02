// Admin 401 身份核对的单测（Node + fetch/window 桩）：
// cookie 已换人时，旧请求的 401 必须走会话失效（调用方进入重登），不能吞成 stale；
// cookie 仍是发起者本人（旧凭证迟到）或确认匿名时，分别维持 stale 与过期恢复流。
import { beforeEach, describe, expect, it, vi } from "vitest";

function stubWindow() {
  const memory = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (key) => (memory.has(key) ? memory.get(key) : null),
      setItem: (key, value) => memory.set(key, String(value)),
      removeItem: (key) => memory.delete(key),
    },
    setTimeout: (...args) => setTimeout(...args),
    clearTimeout: (...args) => clearTimeout(...args),
  };
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const sessionBody = (id) => ({ user: { id, displayName: "测试", role: "operations_admin", scopeLabel: "华东一区" }, csrfToken: "t".repeat(32) });
const unauthorized = () => jsonResponse(401, { error: { code: "SESSION_EXPIRED" } });

async function loadClient() {
  const client = await import("../../apps/admin/src/api/client.js");
  client.setAuthenticatedUser("admin-ops");
  return client;
}

beforeEach(() => {
  vi.resetModules();
  stubWindow();
});

describe("admin client 401 identity probe", () => {
  it("turns a probe that resolves to another user into session expiry, never stale", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(jsonResponse(200, sessionBody("admin-store")));
    globalThis.fetch = fetchMock;
    const client = await loadClient();
    const error = await client.request("/api/admin/stores/store-one").catch((value) => value);
    expect(error.kind).toBe("session");
    expect(error.code).toBe("SESSION_OWNER_CHANGED");
    expect(error.stale).not.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps a same-owner probe result as a stale late response", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(jsonResponse(200, sessionBody("admin-ops")));
    globalThis.fetch = fetchMock;
    const client = await loadClient();
    const error = await client.request("/api/admin/stores/store-one").catch((value) => value);
    expect(error.kind).toBe("stale");
    expect(error.stale).toBe(true);
  });

  it("keeps a confirmed anonymous probe as the recoverable session-expiry flow", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(unauthorized());
    globalThis.fetch = fetchMock;
    const client = await loadClient();
    const error = await client.request("/api/admin/stores/store-one").catch((value) => value);
    expect(error.kind).toBe("session");
    expect(error.stale).not.toBe(true);
  });
});
