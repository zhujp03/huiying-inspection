// Admin 路由层同条目 popstate 回归（Node + window 桩）：
// 未保存修改存在时，同一条目的 popstate 绝不能走 history.go(0)（整页刷新会丢草稿），
// 只能用 replaceState 把 URL 规整回应用当前地址。
import { beforeEach, describe, expect, it, vi } from "vitest";

function stubWindow(href = "/admin/campaigns/campaign-one/edit?step=2", adminIdx = 5) {
  const listeners = new Map();
  const [pathname, search = ""] = href.split(/\?(.*)/s);
  const win = {
    location: { pathname, search: search ? `?${search}` : "" },
    history: {
      state: { adminIdx },
      pushState: vi.fn(),
      replaceState: vi.fn(),
      go: vi.fn(),
    },
    addEventListener: (type, handler) => { listeners.set(type, handler); },
    removeEventListener: vi.fn(),
  };
  win.dispatchPopState = (idx) => listeners.get("popstate")?.({ state: { adminIdx: idx } });
  return win;
}

beforeEach(() => {
  vi.resetModules();
});

describe("admin router guarded traversal", () => {
  it("never reloads the page for a same-entry popstate while a navigation guard is dirty", async () => {
    const win = stubWindow();
    globalThis.window = win;
    const router = await import("../../apps/admin/src/router.jsx");
    const unregister = router.registerNavigationGuard(() => true);
    win.dispatchPopState(5);
    expect(win.history.go).not.toHaveBeenCalled();
    expect(win.history.replaceState).toHaveBeenCalledTimes(1);
    const [state, , url] = win.history.replaceState.mock.calls[0];
    expect(state.adminIdx).toBe(5);
    expect(url).toBe("/admin/campaigns/campaign-one/edit?step=2");
    expect(win.location.pathname).toBe("/admin/campaigns/campaign-one/edit");
    unregister();
  });
});
