// secureUuid 随机源说明（P0 修复，勿改回同步调用）：
// 微信 wx.getRandomValues 的真实签名是 wx.getRandomValues({ length, success, fail })，
// 随机字节只在 success(res) 回调里经 res.randomValues（ArrayBuffer）异步返回，
// 不会填充调用方传入的数组——浏览器风格的同步 crypto.getRandomValues(bytes)
// 在小程序里不存在。旧实现把它当同步接口调用，secureUuid() 因此恒返回
// 00000000-0000-4000-8000-000000000000。
// 现改为模块级随机字节池：primeSecureRandom() 异步补池（app.onLaunch 预热），
// secureUuid() 保持同步签名，从池消费；池未就绪时依次回退 globalThis.crypto、
// Math.random+时间戳+递增计数器。老内核无 globalThis（或 crypto 读取抛错）时跳过
// crypto 直接落兜底。兜底只保证 id 不重复（clientFileId 等标识用途），
// 不具备密码学强度，不得用于生成任何秘密。
// 旧错误字符串 SECURE_RANDOM_UNAVAILABLE 保留仅为兼容调用方 try/catch，现不会抛出。
const SECURE_RANDOM_UNAVAILABLE = "SECURE_RANDOM_UNAVAILABLE";
const RANDOM_POOL_SIZE = 4096;
const RANDOM_REFILL_THRESHOLD = 1024;
const UUID_BYTE_COUNT = 16;

const randomPool = new Uint8Array(RANDOM_POOL_SIZE);
let randomPoolOffset = RANDOM_POOL_SIZE;
let randomPoolLimit = 0;
let primePromise = null;
let fallbackCounter = 0;

export function primeSecureRandom() {
  if (primePromise) return primePromise;
  primePromise = new Promise((resolve) => {
    const finish = () => { primePromise = null; resolve(); };
    try {
      if (typeof wx === "undefined" || typeof wx.getRandomValues !== "function") { finish(); return; }
      wx.getRandomValues({
        length: RANDOM_POOL_SIZE,
        success: (res) => {
          try {
            const incoming = new Uint8Array(res.randomValues);
            const usable = Math.min(incoming.length, RANDOM_POOL_SIZE);
            if (usable < UUID_BYTE_COUNT) throw new Error("insufficient random bytes");
            // 整池替换 + 偏移归零、有效长度截到本次到货字节：池内字节只向前消费，
            // 同一段字节绝不用第二次（旧池残留字节落在 limit 之外，永不再读）。
            randomPool.set(incoming.subarray(0, usable), 0);
            randomPoolOffset = 0;
            randomPoolLimit = usable;
          } catch { randomPoolOffset = RANDOM_POOL_SIZE; randomPoolLimit = 0; }
          finish();
        },
        fail: () => finish(),
      });
    } catch { finish(); }
  });
  return primePromise;
}

function fillUuidBytesWithFallback(bytes) {
  fallbackCounter = (fallbackCounter + 1) >>> 0;
  const now = Date.now();
  for (let i = 0; i < UUID_BYTE_COUNT; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  for (let i = 0; i < 6; i += 1) bytes[10 + i] ^= Math.floor(now / 256 ** (5 - i)) & 255;
  for (let i = 0; i < 4; i += 1) bytes[12 + i] ^= (fallbackCounter >>> (8 * (3 - i))) & 255;
}

export function secureUuid() {
  const bytes = new Uint8Array(UUID_BYTE_COUNT);
  let fromPool = false;
  if (randomPoolLimit - randomPoolOffset >= UUID_BYTE_COUNT) {
    bytes.set(randomPool.subarray(randomPoolOffset, randomPoolOffset + UUID_BYTE_COUNT));
    randomPoolOffset += UUID_BYTE_COUNT;
    fromPool = true;
  } else {
    let cryptoApi = null;
    if (typeof globalThis !== "undefined") {
      try { cryptoApi = globalThis.crypto; } catch { cryptoApi = null; }
    }
    if (cryptoApi?.getRandomValues) {
      cryptoApi.getRandomValues(bytes);
    } else {
      fillUuidBytesWithFallback(bytes);
    }
  }
  if (!fromPool || randomPoolLimit - randomPoolOffset < RANDOM_REFILL_THRESHOLD) primeSecureRandom();
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function validateDish(dish) {
  const status = dish.fulfillmentStatus;
  if (dish.required && status === "skipped") return "必点菜品不能选择未点";
  if (status === "ordered" && (dish.substitutionReason?.trim() || dish.unavailableReason?.trim())) return "已点菜品不能保留替代或售罄原因";
  if (status === "substituted" && !dish.allowSubstitution) return "该菜品不允许替代";
  if (status === "substituted" && (!dish.actualName?.trim() || !dish.substitutionReason?.trim())) return "请填写替代菜名和替代原因";
  if (status === "unavailable" && (dish.actualName?.trim() || dish.evaluation?.trim() || dish.fullySatisfied || !dish.unavailableReason?.trim())) return "售罄时请清空实际菜名和评价，并填写售罄原因";
  if (status === "skipped" && (dish.actualName?.trim() || dish.evaluation?.trim() || dish.fullySatisfied)) return "未点菜品不填写实际菜名和评价";
  if (status === "extra" && dish.requirementId) return "额外菜品状态不正确";
  if (["ordered", "substituted", "extra"].includes(status) && !dish.actualName?.trim()) return "请填写实际菜名";
  if (["ordered", "substituted", "extra"].includes(status) && !dish.fullySatisfied && !dish.evaluation?.trim()) return "请填写评价或选择全部满意";
  return "";
}

export function firstIncompleteQuestion(questions, answers) {
  const numbers = new Set(questions.map((question) => question.number));
  // 缺号兜底：题量不设上限，遍历范围按实际题目的最大题号推导
  const maxNumber = questions.reduce((max, question) => Math.max(max, question.number), 0);
  for (let number = 1; number <= maxNumber; number += 1) {
    // 缺号兜底：分类动态化后不再按题号猜分类，落在第一道题的分类上
    if (!numbers.has(number)) return { number, category: questions[0]?.category || "environment" };
  }
  return questions.find((question) => {
    const answer = answers?.[question.id];
    if (!answer || !["scored", "unscored"].includes(answer.answer)) return true;
    if (answer.answer !== "unscored") return false;
    if (!answer.remark?.trim()) return true;
    // 问题照片已全面选填（2026-10）：缺照片不再视为未完成；音频要求保持既有口径。
    const attachments = (answer.attachments || []).filter((item) => item.status === "active" && !item.pendingRemoval);
    if (question.evidence?.audioRequired && !attachments.some((item) => item.type === "audio")) return true;
    return false;
  });
}

export function isBlankExtraDish(dish) {
  return dish.fulfillmentStatus === "extra"
    && !dish.actualName?.trim()
    && !dish.evaluation?.trim()
    && !dish.substitutionReason?.trim()
    && !dish.unavailableReason?.trim()
    && !dish.fullySatisfied;
}
