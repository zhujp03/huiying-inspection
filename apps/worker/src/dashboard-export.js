// 数据看板导出：把 fetchDashboardStats 的结果写成 xlsx 工作簿（4 个工作表）。
// 纯函数、不触 COS，便于单测。
import ExcelJS from "exceljs";

export const XLSX_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

// XML 1.0 非法控制字符：写进 XLSX 会产出非法 XML（Excel/WPS 打开报错），自由文本统一清洗。
export const XML_ILLEGAL_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;
// 公式注入前缀（与 CSV csvCell 同规则）：= + - @ 开头（含前置空白/Tab/CR）的单元格会被 Excel 当公式执行，
// 前置单引号使其按文本展示；数字不处理（保持数值语义）。submission-export/dashboard-export 共用此实现。
export const FORMULA_INJECTION_PREFIX = /^[\s\t\r]*[=+\-@]/;
export const workbookCellText = (value) => (typeof value === "string" ? value.replace(XML_ILLEGAL_CHARS, "").replace(FORMULA_INJECTION_PREFIX, "'$&") : value);

const addSheet = (workbook, name, headers, rows) => {
  const sheet = workbook.addWorksheet(name);
  sheet.addRow(headers.map(workbookCellText)).font = { bold: true };
  sheet.getRow(1).eachCell((cell) => { cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEFF1F3" } }; cell.border = { bottom: { style: "thin" } }; });
  for (const row of rows) sheet.addRow(row.map(workbookCellText));
  headers.forEach((header, index) => {
    let width = String(header).length * 2 + 4;
    for (let rowIndex = 2; rowIndex <= sheet.rowCount; rowIndex += 1) {
      const value = sheet.getRow(rowIndex).getCell(index + 1).value;
      if (value !== null && value !== undefined) width = Math.max(width, String(value).length * 1.8 + 4);
    }
    sheet.getColumn(index + 1).width = Math.min(46, Math.max(10, width));
  });
  return sheet;
};

export async function buildDashboardWorkbook(stats) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "汇盈探店管理台";

  addSheet(workbook, "得分趋势", ["月份", "提交数", "得分（百分制）"], stats.trend.map((point) => [point.month, point.submissions, point.score]));

  addSheet(workbook, "门店月度得分", ["序号", "门店名称", "品牌", "城市", "提交数", "平均得分", ...stats.months.map((month) => `${month}月`)],
    stats.stores.map((row, index) => {
      const byMonth = new Map(row.monthly.map((point) => [point.month, point.score]));
      return [index + 1, row.storeName, row.brandName || "—", row.cityName || "—", row.submissions, row.overall, ...stats.months.map((month) => byMonth.get(month) ?? "—")];
    }));

  addSheet(workbook, "门店大项得分率", ["序号", "门店名称", "平均得分率(%)", ...stats.categories.map((category) => `${category.name}(%)`)],
    stats.storeCategories.map((row, index) => {
      const byCategory = new Map(row.rates.map((cell) => [cell.category, cell.rate]));
      return [index + 1, row.storeName, row.overallRate, ...stats.categories.map((category) => byCategory.get(category.code) ?? "—")];
    }));

  addSheet(workbook, "考核点得分率", ["序号", "考核点", "考核点序号", "平均得分率(%)", ...stats.months.map((month) => `${month}月(%)`), "与前一月差值(百分点)"],
    stats.questions.map((row, index) => {
      const byMonth = new Map(row.monthly.map((point) => [point.month, point.rate]));
      return [index + 1, row.text, row.key, row.overallRate, ...stats.months.map((month) => byMonth.get(month) ?? "—"), row.delta ?? "—"];
    }));

  return workbook.xlsx.writeBuffer();
}
