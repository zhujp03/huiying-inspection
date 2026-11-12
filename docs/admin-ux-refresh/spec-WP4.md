# Spec-WP4：无障碍（A 级，WP3-G 完成后执行）

两部分：**WP4-a** 页面 a11y 修复（AdminWorkbench.jsx + styles.css + Dashboard.jsx + CampaignWizard.jsx + 新 css，按需）+ **WP4-b** BusinessUI Modal/FormDialog 焦点管理（**独立串行活，独占 BusinessUI.jsx，只此一活可碰它**）。

依据：附录 A.4（WCAG 2.1 AA）+ ui-ux-pro-max 优先级 1/2 规则（`python3 ~/.zcode/skills/ui-ux-pro-max/scripts/search.py "<关键词>" --domain ux [--stack react]`）+ remove-animations 动效审计。

## WP4-a 页面修复（只修以下几类，其余只记录）

先产出 `docs/admin-ux-refresh/a11y.md`（问题表：页面/组件 | 问题 | 规则 | 修/不修）与 `docs/admin-ux-refresh/motion-audit.md`（动效审计表：位置 | 动效 | 频率档 | 判定 | reduced-motion 覆盖）。然后只修：

1. **焦点框**：全局 :focus-visible 检查（WP1 已定义 ring 样式；逐页核对没有被 outline:none 覆盖裸奔的交互元素；表格行点击区 row-link 需要 tabindex + role="button"？——**不加**：行为变化，只记录）。
2. **图标按钮 aria-label**：退出登录已有；排查其余 icon-only 按钮（如 qw-remove 已有 aria-label、RowMenu/MoreMenu 触发器带文字、地图控件等）。缺的补 aria-label（纯属性添加，零行为变化）。
3. **对比度 <4.5:1**：用 visual-direction 的 token 语义层修（改 token 或该处改引语义 token）；`text-link`、muted 小字、侧栏次要文字重点核对。修改要复跑 `validate-tokens.cjs` 保持零散色为零。
4. **键盘操作**：MoreMenu/SearchSelect（WP1 已保证）在真实页面的落点复核（WP3-B/D/F 用到的地方）；只修阻断性缺失，不加新键盘快捷键。

## WP4-b BusinessUI 焦点管理（串行独占 BusinessUI.jsx）

- Modal / FormDialog（BusinessUI.jsx）打开时：焦点移入弹窗（第一个可聚焦元素：确认按钮或第一个输入框）；Esc 关闭；关闭后焦点回到触发按钮。
- 实现约束：
  - **确认/取消的回调（onConfirm/onCancel 的调用时机与参数）一律不动**；只加焦点管理（useEffect + ref + focus()）。
  - 对话框容器加 role="dialog" aria-modal="true"（如已有则不重复）；焦点陷阱：Tab 循环限制在弹窗内（简单实现：keydown 拦截 Tab 在容器内首尾环绕即可，不引库）。
  - 不改 BusinessUI 的任何 className、DOM 结构顺序、表单渲染逻辑。
- 该组件被全站弹窗使用（36 个确认弹窗）：改完必须全量 e2e（admin* 123 用例）全绿——这是该活的硬门禁。

## 红线

- 不新增依赖；不动请求；不动冻结文件（BusinessUI 在本活是唯一授权例外，范围如上）；不动 e2e 断言（如 e2e 因焦点移动导致 click 前多了 focus 步骤而挂——Playwright click 自动处理焦点，理论上无影响；真挂了先分析根因，属焦点管理 bug 就修实现而不是改测试）。

## 验收

1. a11y.md / motion-audit.md 产出完整（含「不修清单+理由」）。
2. diff 范围 = AdminWorkbench.jsx / Dashboard.jsx / CampaignWizard.jsx / styles.css / dashboard.css / wizard.css / BusinessUI.jsx（WP4-b 部分）+ 两个 md。
3. `git diff | grep -E "request\(|API\.admin|method:|body:"` 零增删。
4. build:admin + `npx playwright test` 123 全绿（BusinessUI 改动的硬门禁）。
5. 键盘实测（Reviewer 手测脚本化）：打开任一确认弹窗（如删除任务）→ 焦点在弹窗内 → Esc 关闭 → 焦点回触发按钮；Tab 在弹窗内环绕。
6. 所有动效在 prefers-reduced-motion 下无位移类动画（motion-audit 逐条核对）。
