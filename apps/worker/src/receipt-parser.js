// 确定性小票解析器：只按规则提取候选，绝不猜测。
// 支持：
//   A. name <数量>x <单价> <行总价>   （两金额行；x1 与 1x 两种写法）
//   B. name <数量>x <行总价>          （单金额行：以行总价为准，单价可整除时推算）
//   C. name <行总价>                 （无数量行：数量视为 1，单价=行总价）
//   D. 跨行合并：name / xN amount     （OCR 把菜名与数量金额拆成相邻两行时合并）
// 汇总词（小计/合计/折扣/优惠/服务费/实付/支付/抹零）绝不产生菜品候选。
const cents = (value) => {
  const normalized = value.replace(/[￥¥,\s]/g, "");
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) return null;
  const [whole, fraction = ""] = normalized.split(".");
  return Number(whole) * 100 + Number((fraction + "00").slice(0, 2));
};

const AMOUNT = "[￥¥]?\\d+(?:\\.\\d{1,2})?";
// 数量写法：x1 / 1x / x 1 / 1 x（与菜名之间可无空格，中文 POS 常见 “鱼香肉丝x2 88.00”）。
// 前后加边界，避免 "x1000"/"9999x" 被截断成合法数量。
const quantityGroup = "(?:(?<!\\d)(\\d{1,3})(?!\\d)\\s*[x×]|[x×]\\s*(\\d{1,3})(?!\\d))";
const twoAmount = new RegExp(`^(.+?)\\s*${quantityGroup}\\s*(${AMOUNT})\\s+(${AMOUNT})$`, "i");
const oneAmount = new RegExp(`^(.+?)\\s*${quantityGroup}\\s*(${AMOUNT})$`, "i");
const plainAmount = new RegExp(`^(.+?)\\s+(${AMOUNT})$`);
const quantityOnly = /^[x×]?\s*\d{1,3}$/;
// 汇总/支付词与小票头尾元数据（电话、订单号、桌号、人数、收银…）绝不产生菜品候选：
// 这些行常带金额，只靠“无金额”规则挡不住。
const metadataWords = /(?:合计|小计|折扣|优惠|服务费|实付|实收|应收|应付|找零|抹零|支付|微信|支付宝|现金|银行卡|会员卡|电话|手机|订单|单号|流水号|桌号|台号|人数|总计|收银|营业员|服务员|操作员|开台|退单|赠送|备注|发票|税率|税额|日期|时间|地址|门店)/;
// 名称里残留数量列痕迹（如 “米饭 x1000 4.00”）：说明数量列被正则截断，整行不可信。
// 只认 x-数字，不认小数：菜名里的 “1.25L”/“1.5kg” 是规格，不是价格泄漏。
const columnLeak = /[x×]\s*-?\d|\d\s*[x×]/;
const MAX_QUANTITY = 999;
// 单行金额合理上限（低于 int4 上限 2147483647）：超过该值的只可能是手机号/订单号被当成金额。
const MAX_LINE_AMOUNT_CENTS = 999_999_999;

const resolveQuantity = (match) => Number(match[2] !== undefined ? match[2] : match[3]);

const safeAmount = (value) => value === null || (Number.isInteger(value) && value >= 0 && value <= MAX_LINE_AMOUNT_CENTS);

const pushCandidate = (candidates, { name, quantity, unitPriceCents, lineTotalCents, sourceText, confidence, boundingBox }) => {
  const rawName = name.trim();
  if (!rawName || quantityOnly.test(rawName) || metadataWords.test(rawName) || columnLeak.test(rawName)) return;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) return;
  // 金额越界（含 Infinity/non-integer）整行丢弃，避免落库时 int4 溢出变成终态失败。
  if (!safeAmount(unitPriceCents) || !safeAmount(lineTotalCents)) return;
  candidates.push({
    rawName, normalizedName: rawName.normalize("NFC"), quantity,
    unitPriceCents, lineTotalCents, sourceText,
    confidence: Number(confidence || 0), boundingBox: boundingBox || [],
  });
};

export function parseReceiptLines(lines) {
  const candidates = [];
  const rows = lines.map((line) => ({ text: String(line.text || "").trim(), confidence: line.confidence, boundingBox: line.boundingBox }));
  // 已被跨行合并消费的行不能再被后续行当菜名拼接，否则会拼出 “x2 4.00” 这类重复垃圾候选。
  const consumed = new Set();
  for (let index = 0; index < rows.length; index += 1) {
    if (consumed.has(index)) continue;
    const row = rows[index];
    const text = row.text;
    if (!text) continue;

    // D. 跨行合并：上一行是“只有文字没有金额”的菜名，本行以数量/金额开头。
    if (index > 0 && !consumed.has(index - 1)) {
      const previous = rows[index - 1];
      const mergedName = /^(?:\d{1,3}\s*[x×]|[x×]\s*\d{1,3})/.test(text) && previous.text && !metadataWords.test(previous.text)
        ? previous.text
        : null;
      if (mergedName) {
        const combined = `${mergedName} ${text}`;
        const mergedTwo = combined.match(twoAmount);
        const mergedOne = mergedTwo ? null : combined.match(oneAmount);
        if (mergedTwo) {
          pushCandidate(candidates, { name: mergedTwo[1], quantity: resolveQuantity(mergedTwo), unitPriceCents: cents(mergedTwo[4]), lineTotalCents: cents(mergedTwo[5]), sourceText: combined, ...row });
          consumed.add(index);
          continue;
        }
        if (mergedOne) {
          const lineTotalCents = cents(mergedOne[4]);
          const quantity = resolveQuantity(mergedOne);
          pushCandidate(candidates, { name: mergedOne[1], quantity, unitPriceCents: quantity > 0 && lineTotalCents % quantity === 0 ? lineTotalCents / quantity : null, lineTotalCents, sourceText: combined, ...row });
          consumed.add(index);
          continue;
        }
      }
    }

    // A. 两金额行：name <数量>x <单价> <行总价>
    const two = text.match(twoAmount);
    if (two) {
      pushCandidate(candidates, { name: two[1], quantity: resolveQuantity(two), unitPriceCents: cents(two[4]), lineTotalCents: cents(two[5]), sourceText: text, ...row });
      // 单行已完整成菜也要标记 consumed：否则下一行以数量开头时，D 分支会把本行残留文本再次拼进候选（重复/污染名称）。
      consumed.add(index);
      continue;
    }
    // B. 单金额行：name <数量>x <行总价>（单价=行总价/数量，仅当整除为整数分时推算）
    const one = text.match(oneAmount);
    if (one) {
      const lineTotalCents = cents(one[4]);
      const quantity = resolveQuantity(one);
      pushCandidate(candidates, { name: one[1], quantity, unitPriceCents: quantity > 0 && lineTotalCents % quantity === 0 ? lineTotalCents / quantity : null, lineTotalCents, sourceText: text, ...row });
      consumed.add(index);
      continue;
    }
    // C. 无数量行：name lineTotal（数量视为 1，单价=行总价）
    const plain = text.match(plainAmount);
    if (plain) {
      const lineTotalCents = cents(plain[2]);
      pushCandidate(candidates, { name: plain[1], quantity: 1, unitPriceCents: lineTotalCents, lineTotalCents, sourceText: text, ...row });
      consumed.add(index);
      continue;
    }
  }
  return candidates;
}
