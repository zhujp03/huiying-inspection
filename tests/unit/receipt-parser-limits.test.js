import { describe, expect, it } from "vitest";
import { parseReceiptLines } from "../../apps/worker/src/receipt-parser.js";

const line = (text, confidence = 0.9) => ({ text, confidence, boundingBox: [[0, 0], [10, 10]] });

describe("receipt parser limits", () => {
  it("drops rows whose parsed quantity is outside 1-999", () => {
    expect(parseReceiptLines([line("米饭 x0 4.00")])).toHaveLength(0);
    expect(parseReceiptLines([line("米饭 x1000 4.00 4.00")])).toHaveLength(0);
    expect(parseReceiptLines([line("米饭 1000x 4.00 4.00")])).toHaveLength(0);
    expect(parseReceiptLines([line("米饭 x-1 4.00")])).toHaveLength(0);
    expect(parseReceiptLines([line("米饭 x999 4.00 4.00")])[0]).toMatchObject({ normalizedName: "米饭", quantity: 999 });
    expect(parseReceiptLines([line("米饭 x1 4.00 4.00")])[0]).toMatchObject({ quantity: 1 });
  });

  it("drops rows whose single-line amounts exceed the int4-safe ceiling", () => {
    expect(parseReceiptLines([line("招牌菜 12345678.90")])).toHaveLength(0);
    expect(parseReceiptLines([line("招牌菜 x1 10000000.00 10000000.00")])).toHaveLength(0);
    expect(parseReceiptLines([line("招牌菜 9999999.99")])[0]).toMatchObject({ unitPriceCents: 999_999_999, lineTotalCents: 999_999_999 });
  });

  it("keeps receipt header/footer metadata rows out of dish candidates", () => {
    const metadata = ["电话 13800138000", "手机号 13900139000", "订单号 1234567890", "流水号 20231234567",
      "桌号 8 8.00", "人数 2 2.00", "总计 150.00", "收银员 100.00", "营业员 88.00"];
    expect(parseReceiptLines(metadata.map((text) => line(text)))).toHaveLength(0);

    const mixed = parseReceiptLines([line("电话 13800138000"), line("宫保鸡丁 x1 38.00"), line("总计 38.00"), line("米饭 2.00")]);
    expect(mixed.map((candidate) => candidate.normalizedName)).toEqual(["宫保鸡丁", "米饭"]);
  });

  it("keeps dish names that contain a decimal size token", () => {
    const candidates = parseReceiptLines([line("可乐 1.25L x2 14.00"), line("酸奶 1.5kg x1 9.90"), line("9.9 特惠套餐 12.90")]);
    expect(candidates).toHaveLength(3);
    expect(candidates[0]).toMatchObject({ rawName: "可乐 1.25L", quantity: 2, unitPriceCents: 700, lineTotalCents: 1400 });
    expect(candidates[1]).toMatchObject({ rawName: "酸奶 1.5kg", quantity: 1, lineTotalCents: 990 });
    expect(candidates[2]).toMatchObject({ rawName: "9.9 特惠套餐", quantity: 1, lineTotalCents: 1290 });
  });

  it("parses quantity glued to a dish name without whitespace", () => {
    const candidates = parseReceiptLines([line("鱼香肉丝x2 88.00"), line("羊肉串x10 30.00"), line("红烧肉x1 38.00")]);
    expect(candidates.map((candidate) => [candidate.rawName, candidate.quantity, candidate.lineTotalCents])).toEqual([
      ["鱼香肉丝", 2, 8800], ["羊肉串", 10, 3000], ["红烧肉", 1, 3800],
    ]);
  });

  it("keeps dish names that only contain metadata-like substrings", () => {
    const candidates = parseReceiptLines([line("流水鱼 1 58.00"), line("流水虾 x1 78.00"), line("会员专享烤鸭 1 128.00"), line("会员牛肉饭 1 32.00")]);
    expect(candidates.map((candidate) => candidate.lineTotalCents)).toEqual([5800, 7800, 12800, 3200]);
    // 真正的流水号整行仍被过滤（关键词「流水号」），不会变成菜品。
    expect(parseReceiptLines([line("流水号 20231234567")])).toHaveLength(0);
  });

  it("marks merged continuation lines as consumed so nothing is concatenated twice", () => {
    const candidates = parseReceiptLines([line("米饭"), line("x2 4.00"), line("x2 4.00")]);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({ rawName: "米饭", quantity: 2, unitPriceCents: 200, lineTotalCents: 400 });

    const nextDish = parseReceiptLines([line("米饭"), line("x2 4.00"), line("餐巾纸 1.00")]);
    expect(nextDish.map((candidate) => candidate.normalizedName)).toEqual(["米饭", "餐巾纸"]);
  });
});
