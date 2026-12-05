// 管理后台向导 / 指派编辑器：非首屏错误路径遇会话过期必须唤起重登遮罩（用户验收项三.11）。
// 行为由 tests/e2e/admin-recovery.spec.js 覆盖；这里锁定 5 个 catch 的静态契约：
// 会话分支位于就地展示错误之前并提前 return，finally 中的 busy / loadingMore 复位保持执行。
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../..");
const read = (relative) => readFileSync(join(root, relative), "utf8");

const wizard = read("apps/admin/src/components/CampaignWizard.jsx");
const editor = read("apps/admin/src/components/AssignmentEditor.jsx");

// 截取 handler 函数体：从 const 声明到下一个顶层声明前的空行结束标记。
function handlerBody(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  expect(start).toBeGreaterThanOrEqual(0);
  const end = source.indexOf(endMarker, start + startMarker.length);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}

// catch 内必须先判定会话过期（expire + return），再走到就地展示错误的 setter。
function expectSessionBranchBefore(body, setter) {
  const catchIndex = body.indexOf("catch (");
  expect(catchIndex).toBeGreaterThan(-1);
  const sessionIndex = body.indexOf('kind === "session"');
  expect(sessionIndex).toBeGreaterThan(catchIndex);
  const expireIndex = body.indexOf("expire()", sessionIndex);
  expect(expireIndex).toBeGreaterThan(sessionIndex);
  const returnIndex = body.indexOf("return;", expireIndex);
  expect(returnIndex).toBeGreaterThan(expireIndex);
  const setterIndex = body.indexOf(`${setter}(`, catchIndex);
  expect(setterIndex).toBeGreaterThan(returnIndex);
}

describe("管理后台会话过期：向导与指派编辑器的非首屏错误路径", () => {
  const cases = [
    { label: "CampaignWizard.loadMore", source: wizard, start: "const loadMore = async (source) => {", end: "\n\n  // 编辑/复制回填", setter: "setToast", reset: "finally { setLoadingMore(" },
    { label: "CampaignWizard.saveCampaignInfo", source: wizard, start: "const saveCampaignInfo = async () => {", end: "\n\n  // —— 第 2 步", setter: "setError", reset: "finally { setBusy(false); }" },
    { label: "CampaignWizard.saveRows", source: wizard, start: "const saveRows = async () => {", end: "\n\n  // —— 第 3 步", setter: "setError", reset: "finally { setBusy(false); }" },
    { label: "CampaignWizard.publish", source: wizard, start: "const publish = async () => {", end: "\n  // 步骤切换", setter: "setError", reset: "finally { setBusy(false); }" },
    { label: "AssignmentEditor.loadMore", source: editor, start: "const loadMore = async (source) => {", end: "\n\n  // 已加载原始选项", setter: "setMessage", reset: "finally { setLoadingMore(" },
  ];

  for (const { label, source, start, end, setter, reset } of cases) {
    it(`${label}：catch 先唤醒 expire 再就地展示，finally 复位保留`, () => {
      const body = handlerBody(source, start, end);
      expectSessionBranchBefore(body, setter);
      expect(body).toContain(reset);
    });
  }
});
