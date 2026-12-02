// store/session.js 页面级运行时缓存清理钩子（F6）。
//
// 背景：clearSessionAndUserCache（登出/401）必须同时回收页面模块持有的 Blob URL/File 缓存
// （DishesPage 的 receiptFileCache/highlightFileCache 与待传预览）。store/session.js 的
// 导出面被 manifest 契约钉死（不得新增导出函数），因此经全局符号注册表挂接，页面模块在
// 加载时自注册。本文件钉定注册表语义（顺序回调、异常隔离、其余会话清理照旧）。
import { afterEach, describe, expect, it } from "vitest";
import { loadSrc } from "../helpers/contract-paths.js";

const HOOKS_KEY = Symbol.for("junde:session-cleanup-hooks");
const resetHooks = () => { delete globalThis[HOOKS_KEY]; };

describe("store/session.js 页面级清理钩子（登出/401 回收 Blob URL/File 缓存）", () => {
  afterEach(() => {
    resetHooks();
  });

  it("B1-clearSessionAndUserCache 按注册顺序回调全部钩子，并照旧清会话/草稿", async () => {
    const session = await loadSrc("store/session.js");
    const storage = await loadSrc("adapters/storage.js");
    const calls = [];
    globalThis[HOOKS_KEY] = [() => calls.push("first"), () => calls.push("second")];
    session.saveSession({ accessToken: "sample-token", user: { id: "user-hook" } });
    session.registerDraftKey("user-hook", "junde:survey:hook-test");
    storage.writeStorage("junde:survey:hook-test", { answers: {} });

    session.clearSessionAndUserCache();

    expect(calls).toEqual(["first", "second"]);
    expect(session.getSession()).toBe(null);
    expect(storage.readStorage("junde:survey:hook-test")).toBe(null);
    storage.removeStorage("junde:draft-index");
  });

  it("B2-单个钩子抛错不阻断其余钩子，也不阻断会话清理", async () => {
    const session = await loadSrc("store/session.js");
    const calls = [];
    globalThis[HOOKS_KEY] = [() => { throw new Error("cleanup boom"); }, () => calls.push("second")];
    session.saveSession({ accessToken: "sample-token", user: { id: "user-hook-2" } });

    expect(() => session.clearSessionAndUserCache()).not.toThrow();
    expect(calls).toEqual(["second"]);
    expect(session.getSession()).toBe(null);
  });
});
