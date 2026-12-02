import { describe, expect, it } from "vitest";
import { csvCell } from "../../apps/worker/src/export-jobs.js";

// 红绿灯：CSV 公式注入中和。Excel 会执行以 = + - @ 开头的单元格（含前置空白/Tab/CR 的变体），
// 导出时必须前置单引号使其按文本展示；数字与普通文本保持原样（负数金额由调用方保证为 number 类型）。
describe("CSV formula injection neutralization", () => {
  it("prefixes a single quote for every formula trigger char", () => {
    expect(csvCell("=1+1")).toBe('"\'=1+1"');
    expect(csvCell("+SUM(A1)")).toBe('"\'+SUM(A1)"');
    expect(csvCell("-2+3")).toBe('"\'-2+3"');
    expect(csvCell("@cmd")).toBe('"\'@cmd"');
  });

  it("neutralizes variants with leading whitespace, tab and carriage return", () => {
    expect(csvCell(" =1+1")).toBe('"\' =1+1"');
    expect(csvCell("\t=1+1")).toBe('"\'\t=1+1"');
    expect(csvCell("\r=1+1")).toBe('"\'\r=1+1"');
    expect(csvCell("  \t\r@SUM(A1)")).toBe('"\'  \t\r@SUM(A1)"');
  });

  it("keeps ordinary text, numbers and empty values unchanged", () => {
    expect(csvCell("普通门店")).toBe('"普通门店"');
    expect(csvCell("80")).toBe('"80"');
    expect(csvCell(80)).toBe('"80"');
    expect(csvCell(-2)).toBe('"-2"'); // number 负数不转义，保持数值语义
    expect(csvCell(null)).toBe('""');
    expect(csvCell(undefined)).toBe('""');
  });

  it("still escapes embedded double quotes and keeps the neutralized text intact", () => {
    expect(csvCell('=cmd" & "calc')).toBe('"\'=cmd"" & ""calc"');
  });
});
