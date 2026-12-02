import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { buildDashboardWorkbook, FORMULA_INJECTION_PREFIX, workbookCellText, XML_ILLEGAL_CHARS } from "../../apps/worker/src/dashboard-export.js";

const stats = {
  range: { from: "2026-07-01", to: "2026-08-31" },
  months: ["2026-07", "2026-08"],
  categories: [{ code: "environment", name: "环境卫生" }, { code: "service", name: "为客服务" }],
  trend: [{ month: "2026-07", submissions: 2, score: 90 }, { month: "2026-08", submissions: 1, score: 75.5 }],
  stores: [{ storeId: "11111111-1111-4111-8111-111111111111", storeName: "门店甲", brandName: "品牌", cityName: "昆明", overall: 82.75, submissions: 3, monthly: [{ month: "2026-07", score: 90 }, { month: "2026-08", score: 75.5 }] }],
  storeCategories: [{ storeId: "11111111-1111-4111-8111-111111111111", storeName: "门店甲", overallRate: 82.75, rates: [{ category: "environment", rate: 100 }, { category: "service", rate: 65.5 }] }],
  questions: [{ key: "k2", number: 2, text: "迎宾是否主动", overallRate: 65.5, monthly: [{ month: "2026-07", rate: 70 }, { month: "2026-08", rate: 61 }], delta: -9 }],
};

describe("dashboard xlsx export", () => {
  it("builds a workbook with four report sheets", async () => {
    const buffer = await buildDashboardWorkbook(stats);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(["得分趋势", "门店月度得分", "门店大项得分率", "考核点得分率"]);
    const trend = workbook.getWorksheet("得分趋势");
    expect(trend.getRow(1).getCell(1).value).toBe("月份");
    expect(trend.getRow(2).getCell(3).value).toBe(90);
    const storeSheet = workbook.getWorksheet("门店月度得分");
    expect(storeSheet.getRow(1).getCell(7).value).toBe("2026-07月");
    expect(storeSheet.getRow(2).getCell(6).value).toBe(82.75);
    const categorySheet = workbook.getWorksheet("门店大项得分率");
    expect(categorySheet.getRow(1).getCell(4).value).toBe("环境卫生(%)");
    expect(categorySheet.getRow(2).getCell(5).value).toBe(65.5);
    const questionSheet = workbook.getWorksheet("考核点得分率");
    expect(questionSheet.getRow(2).getCell(2).value).toBe("迎宾是否主动");
    expect(questionSheet.getRow(2).getCell(7).value).toBe(-9);
  });

  it("sanitizes workbook free text: strips XML-illegal chars and neutralizes formula prefixes", () => {
    const control = "\x00\x01\x02\x08\x0B\x0C\x0E\x1F\x7F";
    expect(XML_ILLEGAL_CHARS.test(control)).toBe(true);
    XML_ILLEGAL_CHARS.lastIndex = 0; // 全局正则带 lastIndex，断言后复位
    expect(workbookCellText(`前${control}后`)).toBe("前后");
    for (const value of ["=1+1", "+SUM(A1)", "-2+3", "@cmd", " =1+1", "\t=1+1", "\r=1+1"]) {
      expect(FORMULA_INJECTION_PREFIX.test(value)).toBe(true);
      expect(workbookCellText(value)).toBe(`'${value}`);
    }
    expect(workbookCellText("普通文本")).toBe("普通文本");
    expect(workbookCellText(80)).toBe(80);
    expect(workbookCellText(null)).toBe(null);
  });

  it("strips XML-illegal control characters and neutralizes formula prefixes in free text", async () => {
    // 自由文本来自管理员配置（门店/品牌/分类/考核点）：控制字符会让 XLSX 成为非法 XML，
    // 公式前缀会被 Excel 当公式执行；两者都必须在中和后才能被工作簿重新解析。
    const hostileQuestion = "=cmd|' /C calc'!A0\x01与\x1F控制\x7F字符";
    const hostileStore = "+HYPERLINK(\"http://evil.test\")";
    const buffer = await buildDashboardWorkbook({
      ...stats,
      categories: [{ code: "environment", name: "=SUM(A1)环境" }, { code: "service", name: "为客服务\x02" }],
      stores: [{ ...stats.stores[0], storeName: hostileStore, brandName: "品牌\x08甲" }],
      storeCategories: [{ ...stats.storeCategories[0], storeName: hostileStore }],
      questions: [{ ...stats.questions[0], text: hostileQuestion }],
    });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const values = [];
    for (const sheet of workbook.worksheets) {
      for (let row = 1; row <= sheet.rowCount; row += 1) for (let column = 1; column <= sheet.columnCount; column += 1) {
        const value = sheet.getRow(row).getCell(column).value;
        if (value !== null && value !== undefined) values.push(String(value));
      }
    }
    const text = values.join("\n");
    expect(text).not.toMatch(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/);
    expect(text).toContain("'=cmd|' /C calc'!A0与控制字符");
    expect(text).toContain("'+HYPERLINK(\"http://evil.test\")"); // 前置单引号，原文保留
    expect(text).toContain("'=SUM(A1)环境(%)"); // 表头里的分类名同样中和
    expect(text).toContain("品牌甲");
  });
});
