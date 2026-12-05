// adapters/storage.js 容灾契约：localStorage 抛错（隐私模式/配额）或内容损坏时必须降级到
// memoryStorage，读写不得把异常抛到页面层（否则整站白屏）。
import { afterEach, describe, expect, it } from "vitest";
import { readStorage, removeStorage, writeStorage } from "../../src/adapters/storage.js";

const KEY = "junde:test:storage-resilience";
const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

const useLocalStorage = (impl) => {
  Object.defineProperty(globalThis, "localStorage", {
    value: impl,
    configurable: true,
    writable: true,
  });
};

afterEach(() => {
  if (originalDescriptor) Object.defineProperty(globalThis, "localStorage", originalDescriptor);
  else delete globalThis.localStorage;
  removeStorage(KEY);
});

describe("adapters/storage.js 读写降级", () => {
  it("localStorage 内容损坏（JSON.parse 抛错）时读取降级到 memoryStorage 副本", () => {
    const backing = new Map();
    useLocalStorage({
      getItem: (key) => (backing.has(key) ? backing.get(key) : null),
      setItem: (key, value) => backing.set(key, value),
      removeItem: (key) => backing.delete(key),
    });
    writeStorage(KEY, { survived: true });
    backing.set(KEY, "{broken-json");
    expect(readStorage(KEY)).toEqual({ survived: true });
  });

  it("损坏 JSON 且无内存副本时返回 null，不抛错", () => {
    useLocalStorage({
      getItem: () => "{broken-json",
      setItem: () => {},
      removeItem: () => {},
    });
    expect(() => readStorage(KEY)).not.toThrow();
    expect(readStorage(KEY)).toBeNull();
  });

  it("setItem 抛错（隐私模式/配额拒绝）时写入降级内存，随后仍可读回", () => {
    useLocalStorage({
      getItem: () => null,
      setItem: () => { throw new Error("QuotaExceededError"); },
      removeItem: () => {},
    });
    expect(() => writeStorage(KEY, { quota: "fallback" })).not.toThrow();
    expect(readStorage(KEY)).toEqual({ quota: "fallback" });
  });

  it("getItem/setItem/removeItem 全部抛错时读写删均不抛错，读取降级内存", () => {
    useLocalStorage({
      getItem: () => { throw new Error("SecurityError"); },
      setItem: () => { throw new Error("SecurityError"); },
      removeItem: () => { throw new Error("SecurityError"); },
    });
    expect(() => writeStorage(KEY, { private: "mode" })).not.toThrow();
    expect(readStorage(KEY)).toEqual({ private: "mode" });
    expect(() => removeStorage(KEY)).not.toThrow();
    expect(readStorage(KEY)).toBeNull();
  });

  it("访问 localStorage getter 即抛 SecurityError（禁止站点数据/沙盒 iframe）时读写删均降级内存", () => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() { throw new Error("SecurityError"); },
    });
    expect(() => writeStorage(KEY, { getter: "blocked" })).not.toThrow();
    expect(readStorage(KEY)).toEqual({ getter: "blocked" });
    expect(() => removeStorage(KEY)).not.toThrow();
    expect(readStorage(KEY)).toBeNull();
  });

  it("localStorage 已有旧值且配额满覆盖写失败时，读取返回内存新值而非旧值", () => {
    const backing = new Map();
    let rejectWrites = false;
    useLocalStorage({
      getItem: (key) => (backing.has(key) ? backing.get(key) : null),
      setItem: (key, value) => {
        if (rejectWrites) throw new Error("QuotaExceededError");
        backing.set(key, value);
      },
      removeItem: (key) => backing.delete(key),
    });
    writeStorage(KEY, { token: "OLD" });
    rejectWrites = true;
    writeStorage(KEY, { token: "NEW" });
    expect(readStorage(KEY)).toEqual({ token: "NEW" });
  });

  it("localStorage 已有旧值且 removeItem 抛错时，删除后读取返回 null 而非旧值", () => {
    const backing = new Map();
    let rejectRemovals = false;
    useLocalStorage({
      getItem: (key) => (backing.has(key) ? backing.get(key) : null),
      setItem: (key, value) => backing.set(key, value),
      removeItem: (key) => {
        if (rejectRemovals) throw new Error("SecurityError");
        backing.delete(key);
      },
    });
    writeStorage(KEY, { token: "OLD" });
    rejectRemovals = true;
    expect(() => removeStorage(KEY)).not.toThrow();
    expect(readStorage(KEY)).toBeNull();
  });

  it("其他标签页直接删除 localStorage 键（登出/401）后读取返回 null，不复活本标签页内存镜像", () => {
    const backing = new Map();
    useLocalStorage({
      getItem: (key) => (backing.has(key) ? backing.get(key) : null),
      setItem: (key, value) => backing.set(key, value),
      removeItem: (key) => backing.delete(key),
    });
    writeStorage(KEY, { token: "STALE" });
    // 绕过 removeStorage：模拟另一个标签页登出/401 删掉了会话键，本标签页内存镜像仍在。
    globalThis.localStorage.removeItem(KEY);
    expect(readStorage(KEY), "localStorage 可读时它是唯一事实源，null 意味着别处已登出").toBeNull();
    // 内存副本也必须同步失效：localStorage 随后不可用也不能读回旧会话。
    delete globalThis.localStorage;
    expect(readStorage(KEY)).toBeNull();
  });

  it("localStorage 不存在时读取降级到 memoryStorage 副本", () => {
    delete globalThis.localStorage;
    writeStorage(KEY, { memory: "only" });
    expect(readStorage(KEY)).toEqual({ memory: "only" });
  });

  it("JSON.stringify 得到 undefined 时按删除处理，不写入 \"undefined\"", () => {
    const backing = new Map();
    let setCalls = 0;
    useLocalStorage({
      getItem: (key) => (backing.has(key) ? backing.get(key) : null),
      setItem: (key, value) => { setCalls += 1; backing.set(key, value); },
      removeItem: (key) => backing.delete(key),
    });
    writeStorage(KEY, { keep: true });
    const callsAfterValue = setCalls;
    writeStorage(KEY, undefined);
    expect(setCalls, "undefined 值不得调用 setItem").toBe(callsAfterValue);
    expect(readStorage(KEY)).toBeNull();
  });
});
