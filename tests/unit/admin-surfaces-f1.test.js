// 管理后台核心工作台/数据看板的静态修复契约（第 3 批 F1）：
// 主流程由 Playwright e2e 覆盖；这里锁定本轮修复点的关键接线，
// 防止后续重构把 URL 过滤、会话过期唤起、查询竞态保护与表单重置逻辑静默移除。
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../..");
const read = (relative) => readFileSync(join(root, relative), "utf8");
const dashboard = read("apps/admin/src/surfaces/Dashboard.jsx");
const workbench = read("apps/admin/src/surfaces/AdminWorkbench.jsx");

describe("数据看板（Dashboard）修复契约", () => {
  it("门店图 X 轴使用映射后的 name 字段", () => {
    expect(dashboard).toContain("storeSort.sorted.map((row) => ({ name: row.name,");
    expect(dashboard).not.toMatch(/storeSort\.sorted\.map\(\(row\) => \(\{ name: row\.storeName/);
  });

  it("查询/导出具备请求序号与 AbortController，会话过期唤起重登遮罩", () => {
    expect(dashboard).toContain("querySeqRef");
    expect(dashboard).toContain("exportSeqRef");
    expect(dashboard).toContain("AbortController");
    expect(dashboard).toContain('queryError.kind === "session"');
    expect(dashboard).toContain("expire()");
  });

  it("下载地址经 safeHttpUrl 过滤，不安全时不打开也不渲染链接", () => {
    expect(dashboard).toContain('import { safeHttpUrl } from "../utils/safeUrl.js";');
    expect(dashboard).toContain("const safeDownloadUrl = safeHttpUrl(exportState.downloadUrl)");
    expect(dashboard).toContain('window.open(downloadUrl, "_blank", "noopener,noreferrer")');
    expect(dashboard).toContain("导出已完成，但下载链接不可用，请稍后重试");
    expect(dashboard).toContain("href={safeDownloadUrl}");
  });
});

describe("工作台（AdminWorkbench）修复契约", () => {
  it("usePagedRemote 对 expire 做防御调用，Stores 列表传入 expire", () => {
    expect(workbench).toContain('import { safeHttpUrl } from "../utils/safeUrl.js";');
    expect((workbench.match(/expire\?\.\(\)/g) || []).length).toBeGreaterThanOrEqual(2);
    expect(workbench).toContain("usePagedRemote({ path: storesPath, schema: PAGED_LIST_SCHEMAS.stores, refreshKey: retryKey, expire })");
  });

  it("概览与审计遇到会话过期唤起重登遮罩，审计首屏可中止", () => {
    expect(workbench).toContain("result.reason?.kind === \"session\"");
    expect(workbench).toContain('fetchPage(applied, "replace", null, controller.signal)');
  });

  it("审计筛选切换中止在途加载更多并复位 loadingMore，loadMore 用同步 ref 守卫", () => {
    expect(workbench).toContain("moreAbortRef.current?.abort();");
    expect(workbench).toContain("moreAbortRef.current = null;");
    expect(workbench).toContain("setLoadingMore(false);");
    expect(workbench).toContain("if (loadingMore || moreAbortRef.current) return;");
    expect(workbench).toContain("if (moreAbortRef.current === controller) moreAbortRef.current = null;");
  });

  it("StoreEditorRoute 在新建时重置空白表单、按 storeId 重挂并保留列表筛选", () => {
    expect(workbench).toContain('setState({ error: "", store: BLANK_STORE, loadedId: null })');
    expect(workbench).toContain("loadedId === storeId");
    expect(workbench).toContain('key={storeId || "new"}');
    expect(workbench).toContain('adminPaths.storeEdit(createdId, query.get("list") || "")');
  });

  it("添加题目默认选中首个分类", () => {
    expect(workbench).toContain('category: questionFilter || choices[0]?.value || ""');
  });

  it("问卷草稿按有效题连续重排题号，创建并发布带检查点与可重试", () => {
    expect(workbench).toContain("const base = { number: index + 1, category: question.category");
    expect(workbench).toContain("createdVersionRef");
    expect(workbench).toContain("fingerprint");
    expect(workbench).toContain("retryableExecute: true");
  });

  it("任务详情豁免操作刷新详情，行菜单换成 Portal 版 MoreMenu", () => {
    expect(workbench).toContain("askExemption(ask, row, reload)");
    expect(workbench).toContain("askRevokeExemption(ask, row, reload)");
    expect(workbench).not.toContain("function RowMenu(");
    expect(workbench).not.toContain("<RowMenu ");
  });

  it("用户编辑路由保留审计员角色，返回列表归入管理员 tab", () => {
    expect(workbench).toContain('state.row.roleCode === "auditor" ? "auditor" : "admin"');
    expect(workbench).toContain('onBack={() => onBackForKind(kind === "inspector" ? "inspector" : "admin")}');
  });

  it("提交记录浏览器后退同步已应用筛选并展开高级筛选；导出确认时先应用筛选、按 applied 构造导出体", () => {
    expect(workbench).toContain("setFilters(applied);");
    expect(workbench).toContain("hasAdvancedSubmissionFilters(applied)");
    expect(workbench).toContain("setShowAdvanced((current) => current || hasAdvancedSubmissionFilters(applied));");
    // applied 由 URL 查询串经唯一解析函数派生；确认导出时复用同一函数得到「应用后的 applied」。
    expect(workbench).toContain("const applied = useMemo(() => appliedSubmissionFilters(appliedQuery), [appliedQuery]);");
    expect(workbench).toContain("const appliedSubmissionFiltersOf = (filters) => {");
    // 旧接线（直接用草稿 filters 构造导出体）必须移除：导出体只能来自应用后的 applied。
    expect(workbench).not.toContain("body: { filters: exportFiltersOf(filters) }");
    // 确认时先走「应用筛选」同一路径（onApply），再以应用后的 applied 求值导出体。
    expect(workbench).toContain("beforeSend: () => onApply(filters)");
    expect(workbench).toContain("body: () => ({ filters: exportFiltersOf(appliedSubmissionFiltersOf(filters)) })");
  });

  it("确认弹窗取消零副作用，确认时先预处理再发请求并求值 body", () => {
    // 取消只清弹窗状态，不触发 action：beforeSend（应用筛选）与请求都不会执行。
    expect(workbench).toContain("onCancel={() => !confirm?.pending && setConfirm(null)}");
    const actionAt = workbench.indexOf("const action = async () => {");
    const beforeSendAt = workbench.indexOf("beforeSend?.();");
    const bodyAt = workbench.indexOf('typeof body === "function" ? body() : body');
    expect(actionAt).toBeGreaterThan(-1);
    expect(beforeSendAt).toBeGreaterThan(actionAt);
    expect(bodyAt).toBeGreaterThan(beforeSendAt);
  });

  it("导出失败提示补齐数据范围/下载不可用两类业务码", () => {
    expect((workbench.match(/SCOPE_FORBIDDEN/g) || []).length).toBeGreaterThanOrEqual(2);
    expect((workbench.match(/EXPORT_DOWNLOAD_UNAVAILABLE/g) || []).length).toBeGreaterThanOrEqual(2);
  });

  it("证据/照片预览对 null 的 previewUrl 做空值守卫，不安全地址不渲染为链接", () => {
    expect(workbench).not.toContain("href={attachment.previewUrl}");
    expect(workbench).not.toContain("href={photo.previewUrl}");
    expect(workbench).toContain("safeHttpUrl(attachment.previewUrl)");
    expect(workbench).toContain("safeHttpUrl(photo.previewUrl)");
    expect(workbench).toContain("证据暂不可预览");
    expect(workbench).toContain("照片暂不可预览");
    expect((workbench.match(/rel="noopener noreferrer"/g) || []).length).toBeGreaterThanOrEqual(3);
  });
});
