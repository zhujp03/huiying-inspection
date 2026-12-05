// adapters/storage.js（module-contracts §2.2）
// 平台数据面：存储层。等价 wx.setStorageSync/getStorageSync/removeStorageSync 的全部使用点
// （store/session.js:4-5,9-12,16-20；store/survey.js:11,20,27,36,40）。
//
// 语义：globalThis.localStorage 存在时持久化（JSON 序列化读写），否则以模块内内存 Map 兜底
// （保证 node 测试环境可用）；读不到返回 null。
// 事实源（多标签页）：localStorage 可读且 getItem 成功时它是唯一事实源——getItem 返回 null
// 即"键确实不存在"（例如另一个标签页登出/401 已删），必须返回 null 并丢弃内存镜像，绝不复活旧会话。
// 内存副本只在这三种降级场景参与读取：本标签页写/删失败后的 memoryOverrideKeys 覆盖标记、
// localStorageOf() 不可用（node/隐私模式 getter 抛错）、getItem 抛错或 JSON 损坏。
// 容灾（T4）：localStorage 在隐私模式/Safari 配额满时 setItem/getItem 会抛错，历史数据也可能
// 是损坏 JSON；读写删一律 try/catch 并降级 memoryStorage，绝不把存储异常抛到页面导致白屏。
// 写入同时镜像内存副本，localStorage 失败时本会话仍可读回。
// 存储键沿用小程序命名：junde:session、junde:draft-index、
// junde:survey:{userId}:{assignmentId}:{attemptId}:{questionnaireVersionId}。

const memoryStorage = new Map();
// localStorage 写/删失败的键：旧值可能仍残留在底层（配额满覆盖写、removeItem 被拒），
// 读取必须先走内存副本，否则会读回过期会话（重登后仍是旧 token、登出/401 清不掉）。
const memoryOverrideKeys = new Set();

function localStorageOf() {
  // 隐私模式/禁止站点数据/沙盒 iframe 下，访问 globalThis.localStorage 的 getter 本身就会抛 SecurityError。
  try {
    return typeof globalThis.localStorage === "undefined" ? null : globalThis.localStorage;
  } catch {
    return null;
  }
}

function readMemory(key) {
  const serialized = memoryStorage.get(key);
  if (serialized === undefined) return null;
  try {
    return JSON.parse(serialized);
  } catch {
    return null;
  }
}

export function readStorage(key) {
  if (memoryOverrideKeys.has(key)) return readMemory(key);
  const localStorage = localStorageOf();
  if (localStorage) {
    try {
      const raw = localStorage.getItem(key);
      if (raw === null) {
        // localStorage 可读且键不存在：其他标签页已登出/401 删除，本标签页内存镜像必然过期，
        // 一并丢弃后返回 null（不能回退内存副本，否则会复活旧会话）。
        memoryStorage.delete(key);
        return null;
      }
      return JSON.parse(raw);
    } catch {
      // 读取被拒（隐私模式）或 JSON 损坏：降级内存副本（可能为 null）。
    }
  }
  return readMemory(key);
}

export function writeStorage(key, value) {
  let serialized;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return; // 不可序列化值（循环引用等）不写入，也不抛给调用方。
  }
  if (serialized === undefined) {
    removeStorage(key); // undefined/函数等 JSON 无表示：等价删除，绝不落 "undefined" 字符串。
    return;
  }
  memoryStorage.set(key, serialized);
  const localStorage = localStorageOf();
  if (localStorage) {
    try {
      localStorage.setItem(key, serialized);
      memoryOverrideKeys.delete(key);
    } catch {
      memoryOverrideKeys.add(key);
      // 尽力清掉底层可能残留的旧值；失败也无妨，读取已被 override 屏蔽。
      try {
        localStorage.removeItem(key);
      } catch {
        // 配额满/隐私模式：旧值仍可能残留，readStorage 走内存副本。
      }
    }
  } else {
    memoryOverrideKeys.delete(key);
  }
}

export function removeStorage(key) {
  memoryStorage.delete(key);
  const localStorage = localStorageOf();
  if (localStorage) {
    try {
      localStorage.removeItem(key);
      memoryOverrideKeys.delete(key);
    } catch {
      // 删除被拒：底层旧值可能仍在，标记 override 后 readStorage 返回内存（已删 → null）。
      memoryOverrideKeys.add(key);
    }
  } else {
    memoryOverrideKeys.delete(key);
  }
}
