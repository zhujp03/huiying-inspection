import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A 组：小程序 secureUuid() 恒返回全零的 P0 修复。
// wx.getRandomValues 真实签名是 ({ length, success, fail })，随机字节异步经
// res.randomValues 返回；本文件所有 mock 均按真实签名构造。
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ALL_ZERO_UUID = "00000000-0000-4000-8000-000000000000";
const BUSINESS_PATH = "../../apps/miniapp/miniprogram/utils/business.js";

let originalWx;
let originalCrypto;

beforeEach(() => {
  originalWx = globalThis.wx;
  originalCrypto = globalThis.crypto;
});

afterEach(() => {
  globalThis.wx = originalWx;
  if (originalCrypto !== undefined) {
    Object.defineProperty(globalThis, "crypto", { value: originalCrypto, configurable: true, writable: true });
  } else {
    delete globalThis.crypto;
  }
  vi.restoreAllMocks();
});

async function loadBusiness() {
  vi.resetModules();
  return import(BUSINESS_PATH);
}

// 真实签名 mock：随机数在 0ms 后经 success(res.randomValues) 异步返回。
function installRealSignatureWx({ fill = (i) => i & 0xff, record } = {}) {
  const calls = record || [];
  globalThis.wx = {
    getRandomValues({ length, success }) {
      calls.push(length);
      setTimeout(() => {
        const randomValues = new ArrayBuffer(length);
        const view = new Uint8Array(randomValues);
        for (let i = 0; i < length; i += 1) view[i] = fill(i);
        success({ randomValues });
      }, 0);
    },
  };
  return calls;
}

function uuidFromBytes(source) {
  const bytes = Uint8Array.from(source);
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const flushTimers = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("miniapp secureUuid 修复（wx.getRandomValues 异步语义）", () => {
  it("T1 刚启动池未就绪且无 globalThis.crypto：连续 1000 个 id 互不相同、无全零、全部符合 UUID v4", async () => {
    installRealSignatureWx(); // 不 prime，池保持未就绪
    delete globalThis.crypto;
    const { secureUuid } = await loadBusiness();
    const seen = new Set();
    for (let i = 0; i < 1000; i += 1) {
      const id = secureUuid();
      expect(id).toMatch(UUID_V4_RE);
      expect(id).not.toBe(ALL_ZERO_UUID);
      seen.add(id);
    }
    expect(seen.size).toBe(1000);
    await flushTimers();
  });

  it("T2 primeSecureRandom 后 id 按序来自池中字节，同一段字节不会用第二次", async () => {
    // 每个窗口首字节编码窗口序号 → 256 个窗口内容互异，可证无字节段复用
    const windowTaggedFill = (i) => (i % 16 === 0 ? ((i / 16) & 0xff) : (i & 0xff));
    installRealSignatureWx({ fill: windowTaggedFill });
    const { primeSecureRandom, secureUuid } = await loadBusiness();
    await primeSecureRandom();
    const ids = [];
    for (let k = 0; k < 256; k += 1) {
      const window = Array.from({ length: 16 }, (_, i) => windowTaggedFill(16 * k + i));
      const id = secureUuid();
      expect(id).toBe(uuidFromBytes(window));
      ids.push(id);
    }
    expect(new Set(ids).size).toBe(256);
    await flushTimers();
  });

  it("T3 并发 primeSecureRandom 三次只发出一次请求", async () => {
    const calls = [];
    installRealSignatureWx({ record: calls });
    const { primeSecureRandom, secureUuid } = await loadBusiness();
    await Promise.all([primeSecureRandom(), primeSecureRandom(), primeSecureRandom()]);
    expect(calls.length).toBe(1);
    expect(secureUuid()).toMatch(UUID_V4_RE);
    await flushTimers();
  });

  it("T4 fail 回调 / 同步抛异常 / 接口不存在 / wx 不存在：prime 均 resolve 且 secureUuid 可用", async () => {
    const variants = [
      () => { globalThis.wx = { getRandomValues: ({ fail }) => setTimeout(() => fail(new Error("entropy denied")), 0) }; },
      () => { globalThis.wx = { getRandomValues: () => { throw new Error("boom"); } }; },
      () => { globalThis.wx = {}; },
      () => { delete globalThis.wx; },
    ];
    for (const install of variants) {
      install();
      const { primeSecureRandom, secureUuid } = await loadBusiness();
      await expect(primeSecureRandom()).resolves.toBeUndefined();
      const id = secureUuid();
      expect(id).toMatch(UUID_V4_RE);
      expect(id).not.toBe(ALL_ZERO_UUID);
    }
    await flushTimers();
  });

  it("T5 池剩余低于 1024 字节时自动再补一次", async () => {
    const calls = [];
    installRealSignatureWx({ record: calls });
    const { primeSecureRandom, secureUuid } = await loadBusiness();
    await primeSecureRandom();
    expect(calls.length).toBe(1);
    for (let i = 0; i < 200; i += 1) secureUuid(); // 消耗 3200 字节，剩余 896 < 1024
    await flushTimers();
    expect(calls.length).toBe(2);
    await flushTimers();
  });

  it("T6 回归：wx.getRandomValues 只接受旧写法数组参数（真实微信行为，不填充）时结果也绝不全零", async () => {
    globalThis.wx = {
      getRandomValues(argument) {
        if (argument instanceof Uint8Array) return argument; // 旧写法：不填充，直接忽略
        const { length, success } = argument;
        setTimeout(() => {
          const randomValues = new ArrayBuffer(length);
          const view = new Uint8Array(randomValues);
          for (let i = 0; i < length; i += 1) view[i] = (i * 31 + 7) & 0xff;
          success({ randomValues });
        }, 0);
      },
    };
    const { primeSecureRandom, secureUuid } = await loadBusiness();
    const ids = [];
    for (let i = 0; i < 50; i += 1) {
      const id = secureUuid();
      expect(id).toMatch(UUID_V4_RE);
      expect(id).not.toBe(ALL_ZERO_UUID);
      ids.push(id);
    }
    expect(new Set(ids).size).toBeGreaterThan(1);
    await primeSecureRandom();
    const id = secureUuid();
    expect(id).toMatch(UUID_V4_RE);
    expect(id).not.toBe(ALL_ZERO_UUID);
    await flushTimers();
  });

  it("T7 模拟老内核无 globalThis（crypto 读取即抛异常）：池为空时连续 100 个 id 不抛异常、不重复、无全零", async () => {
    delete globalThis.wx; // 不补池，随机池保持空 → 走 crypto/兜底分支
    // 真实故障点：老内核上表达式 globalThis.crypto 本身抛 ReferenceError。
    // Node 里 globalThis 不可删除（规范规定不可配置），故等价模拟为：读取 globalThis.crypto 即抛。
    Object.defineProperty(globalThis, "crypto", {
      get() { throw new Error("boom"); },
      configurable: true,
    });
    const { secureUuid } = await loadBusiness();
    const seen = new Set();
    for (let i = 0; i < 100; i += 1) {
      const id = secureUuid();
      expect(id).toMatch(UUID_V4_RE);
      expect(id).not.toBe(ALL_ZERO_UUID);
      seen.add(id);
    }
    expect(seen.size).toBe(100);
    await flushTimers();
  });
});
